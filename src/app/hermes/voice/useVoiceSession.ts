'use client';

// The conversation loop of Mode Suara. Owns: mic (level monitor, echo-cancelled), speech recognition,
// speech synthesis queue, the run that answers (POST /api/hermes/voice/runs + the existing run SSE),
// barge-in, filler speech while tools run. Everything stops when `open` turns false; the server-side
// run itself is NOT stopped (it keeps going and stays in the chat).
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunEvent } from '@/lib/hermes-run-types';
import { parseSse } from '../sse';
import { pickStt, pickTts, type SttEngine, type SttError, type TtsEngine } from './engines';
import { hermesAvailableNow, hermesEngineAvailability } from './hermes-engines';
import { initialState, levelBargeActive, recognizerShouldRun, reduce, sendModeFor, type VoiceEvent, type VoiceState } from './machine';
import type { VoiceSettings } from './settings';
import { SentenceChunker, cleanForSpeech, remainderToSpeak, wantsLook } from './text';
import { fillerPhrase, toolHint } from './tool-hint';
import { Endpointer, bargeThreshold, isRealSpeech, rmsFromBytes, silenceTimeoutFor } from './vad';

export interface VoiceCaptions {
  /** What the owner said / is saying. */
  user: string;
  userInterim: boolean;
  /** What Hermes is saying (cleaned, last part). */
  assistant: string;
}

export interface VoiceSession {
  state: VoiceState;
  captions: VoiceCaptions;
  /** Tool-activity hint, e.g. "membuka browser". Empty when none. */
  hint: string;
  /** Persistent problem (permissions, unsupported browser). */
  problem: string;
  /** Transient notice (send failed, camera frame missing). */
  notice: string;
  sttAvailable: boolean;
  micOk: boolean;
  /** 0..1, polled by the orb every animation frame (cheap, no React renders). */
  level(): number;
  setMuted(on: boolean): void;
  /** Push-to-talk: down = listen even if muted, up = send now. */
  pttDown(): void;
  pttUp(): void;
  /** Send what has been heard so far right now. */
  sendNow(): void;
  sendText(text: string): void;
  /** Cut Hermes' speech (tap on the orb). */
  interrupt(): void;
  retry(): void;
}

interface Opts {
  open: boolean;
  sessionId: string | null;
  settings: VoiceSettings;
  /** Returns a camera frame data URL when the camera is on (or null). */
  grabFrame: () => Promise<string | null>;
  cameraOn: boolean;
}

const EMPTY: VoiceCaptions = { user: '', userInterim: false, assistant: '' };

const MIC_ERR: Record<string, string> = {
  NotAllowedError: 'Izin mikrofon ditolak. Klik ikon gembok di address bar, izinkan Mikrofon untuk situs ini, lalu tekan "Coba lagi".',
  SecurityError: 'Izin mikrofon ditolak. Klik ikon gembok di address bar, izinkan Mikrofon untuk situs ini, lalu tekan "Coba lagi".',
  NotFoundError: 'Mikrofon tidak ditemukan. Sambungkan mikrofon atau headset, lalu tekan "Coba lagi".',
  NotReadableError: 'Mikrofon sedang dipakai aplikasi lain. Tutup aplikasi itu lalu tekan "Coba lagi".',
};

const STT_ERR: Record<SttError, string> = {
  denied: 'Pengenalan suara diblokir. Izinkan Mikrofon untuk situs ini di pengaturan browser, lalu tekan "Coba lagi". Anda tetap bisa mengetik.',
  'no-mic': 'Mikrofon tidak ditemukan atau tidak bisa dibaca. Periksa mikrofon lalu tekan "Coba lagi".',
  network: 'Layanan pengenalan suara browser tidak terjangkau (butuh internet). Anda tetap bisa mengetik.',
  unsupported: 'Bahasa ini tidak didukung pengenal suara browser. Pilih bahasa lain di Pengaturan.',
  other: 'Pengenalan suara bermasalah. Tekan "Coba lagi".',
};

export function useVoiceSession(o: Opts): VoiceSession {
  const { open } = o;
  const [state, setState] = useState<VoiceState>(initialState);
  const [captions, setCaptions] = useState<VoiceCaptions>(EMPTY);
  const [hint, setHint] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [micOk, setMicOk] = useState(false);
  const [sttAvailable, setSttAvailable] = useState(true);
  const [epoch, setEpoch] = useState(0); // bumps on retry()

  const optsRef = useRef(o);
  optsRef.current = o;
  const st = useRef<VoiceState>(initialState);
  const micLevel = useRef(0);
  const ttsRef = useRef<TtsEngine | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const chunker = useRef(new SentenceChunker());
  const spoken = useRef('');
  const finalBuf = useRef('');
  const interim = useRef('');
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fillerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fillerN = useRef(0);
  const realSpoke = useRef(false);
  const runId = useRef<string | null>(null);
  const follow = useRef<AbortController | null>(null);
  const suppress = useRef(false); // owner barged in: don't speak the rest of the current run
  const interruptPending = useRef(false);
  const pendingClarify = useRef<{ runId: string; requestId: string } | null>(null);
  const ptt = useRef(false);
  const hintRef = useRef('');
  const sttOn = useRef(false);
  const sttDead = useRef(false);
  const disposed = useRef(true);

  const dispatch = useCallback((e: VoiceEvent) => {
    const next = reduce(st.current, e);
    if (next === st.current) return;
    st.current = next;
    setState(next);
    scheduleSync(e.type === 'SPEAK_IDLE' ? 450 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 6000);
  }, []);

  // ---------------------------------------------------------------- recognizer gating
  function syncRecognizer() {
    const stt = sttRef.current;
    if (!stt || disposed.current) return;
    const s = st.current;
    const want = !sttDead.current && ptt.current ? s.phase !== 'idle' && s.phase !== 'error' : recognizerShouldRun(s, optsRef.current.settings.bargeMode);
    if (want && !sttOn.current) {
      sttOn.current = true;
      stt.start(optsRef.current.settings.lang, {
        onInterim: (t) => heard(t, false),
        onFinal: (t) => heard(t, true),
        onError: (k) => {
          sttOn.current = false;
          sttDead.current = true;
          setProblem(STT_ERR[k]);
        },
      });
    } else if (!want && sttOn.current) {
      sttOn.current = false;
      stt.stop();
      interim.current = '';
    }
  }
  function scheduleSync(delay: number) {
    if (syncTimer.current) clearTimeout(syncTimer.current);
    if (delay <= 0) return syncRecognizer();
    syncTimer.current = setTimeout(syncRecognizer, delay);
  }

  // ---------------------------------------------------------------- hearing -> committing a turn
  function heard(text: string, final: boolean) {
    if (disposed.current) return;
    const s = st.current;
    // headphones mode: speech while Hermes talks = barge-in
    if (s.phase === 'speaking') {
      if (optsRef.current.settings.bargeMode === 'headphones' && isRealSpeech(text)) bargeIn();
      else return;
    }
    if (final) {
      finalBuf.current = `${finalBuf.current} ${text}`.trim();
      interim.current = '';
    } else interim.current = text;
    const shown = `${finalBuf.current} ${interim.current}`.trim();
    setCaptions((c) => ({ ...c, user: shown, userInterim: !final }));
    if (!st.current.hearing) dispatch({ type: 'HEARING', on: true });
    if (commitTimer.current) clearTimeout(commitTimer.current);
    if (!ptt.current) commitTimer.current = setTimeout(commit, silenceTimeoutFor(shown, optsRef.current.settings.silenceMs));
  }

  function commit() {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = null;
    const text = `${finalBuf.current} ${interim.current}`.trim();
    finalBuf.current = '';
    interim.current = '';
    if (!text) {
      dispatch({ type: 'HEARING', on: false });
      return;
    }
    void sendTurn(text);
  }

  // ---------------------------------------------------------------- speaking
  function speak(text: string, real: boolean) {
    if (!text.trim() || disposed.current) return;
    if (real) {
      realSpoke.current = true;
      if (fillerTimer.current) clearTimeout(fillerTimer.current);
      fillerTimer.current = null;
    }
    ttsRef.current?.enqueue(text);
  }

  function feed(raw: string) {
    if (suppress.current || !raw) return;
    for (const s of chunker.current.push(raw)) speak(s, true);
  }

  function stopSpeaking() {
    ttsRef.current?.cancel();
    chunker.current.reset();
  }

  function bargeIn() {
    if (st.current.phase !== 'speaking') return;
    stopSpeaking();
    suppress.current = true;
    interruptPending.current = st.current.runActive;
    dispatch({ type: 'BARGE_IN' });
  }

  function armFiller(delay: number) {
    if (fillerTimer.current) clearTimeout(fillerTimer.current);
    fillerTimer.current = setTimeout(() => {
      fillerTimer.current = null;
      const s = st.current;
      if (disposed.current || !s.runActive || realSpoke.current || suppress.current) return;
      if (optsRef.current.settings.speakTools && !s.muted) speak(fillerPhrase(hintRef.current, fillerN.current), false);
      fillerN.current++;
      if (fillerN.current < 3) armFiller(18000);
    }, delay);
  }

  // ---------------------------------------------------------------- sending
  async function sendTurn(text: string) {
    const { sessionId, settings, grabFrame, cameraOn } = optsRef.current;
    setCaptions({ user: text, userInterim: false, assistant: '' });
    if (!sessionId) {
      flash('Belum ada sesi chat yang aktif.');
      return;
    }
    // answer to a spoken clarification question
    const pc = pendingClarify.current;
    if (pc && st.current.runActive) {
      pendingClarify.current = null;
      try {
        const r = await fetch(`/api/hermes/runs/${encodeURIComponent(pc.runId)}/clarify`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer: text, requestId: pc.requestId }),
        });
        if (!r.ok) flash('Jawaban tidak terkirim. Jawab lewat chat.');
      } catch {
        flash('Jawaban tidak terkirim. Jawab lewat chat.');
      }
      dispatch({ type: 'UTTERANCE_SENT' });
      return;
    }

    let mode = sendModeFor(st.current);
    if (interruptPending.current && st.current.runActive) mode = 'interrupt';
    interruptPending.current = false;
    if (mode === 'interrupt' || mode === 'auto') stopSpeaking();

    let frame: string | null = null;
    if (cameraOn && mode !== 'steer' && (settings.frameMode === 'every' || wantsLook(text))) {
      frame = await grabFrame();
      if (!frame) flash('Gambar kamera tidak bisa diambil untuk ucapan ini.');
    }
    if (disposed.current) return;

    try {
      const res = await fetch('/api/hermes/voice/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, message: text, mode, lang: settings.lang, ...(frame ? { frame } : {}) }),
      });
      const d = (await res.json().catch(() => ({}))) as { runId?: string; error?: string; mode?: string };
      if (!res.ok || !d.runId) {
        flash(res.status === 429 ? 'Hermes sedang penuh. Coba lagi sebentar.' : res.status === 401 || res.status === 403 ? 'Sesi login berakhir. Muat ulang halaman.' : d.error || 'Pesan suara gagal dikirim.');
        dispatch({ type: 'HEARING', on: false });
        return;
      }
      suppress.current = false;
      if (d.runId !== runId.current) {
        // new run (start / queue / interrupt): reset speech state and follow it
        chunker.current.reset();
        spoken.current = '';
        realSpoke.current = false;
        fillerN.current = 0;
        pendingClarify.current = null;
        setHint('');
        hintRef.current = '';
        runId.current = d.runId;
        followRun(d.runId);
      }
      dispatch({ type: 'UTTERANCE_SENT' });
      armFiller(4500);
    } catch {
      flash('Tidak dapat menghubungi portal.');
      dispatch({ type: 'HEARING', on: false });
    }
  }

  // ---------------------------------------------------------------- following the run
  function followRun(id: string) {
    follow.current?.abort();
    const ac = new AbortController();
    follow.current = ac;
    void (async () => {
      let after = 0;
      let fails = 0;
      while (!ac.signal.aborted && runId.current === id) {
        try {
          const res = await fetch(`/api/hermes/runs/${encodeURIComponent(id)}/events?after=${after}`, { signal: ac.signal, cache: 'no-store', headers: { accept: 'text/event-stream' } });
          if (res.status === 404 || res.status === 401 || res.status === 403) return runEnded(id, 'failed');
          if (!res.ok || !res.body) throw new Error('http');
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const p = parseSse(buf);
            buf = p.rest;
            for (const f of p.frames) {
              let ev: RunEvent;
              try {
                ev = JSON.parse(f.data) as RunEvent;
              } catch {
                continue;
              }
              if (typeof ev?.seq === 'number') after = Math.max(after, ev.seq);
              fails = 0;
              if (handle(id, ev)) return;
            }
          }
        } catch {
          if (ac.signal.aborted) return;
          if (++fails > 20) return runEnded(id, 'failed');
        }
        await new Promise((r) => setTimeout(r, Math.min(8000, 700 * 2 ** Math.min(fails, 3))));
      }
    })();
  }

  /** Returns true when the run is over. */
  function handle(id: string, ev: RunEvent): boolean {
    if (disposed.current || runId.current !== id) return true;
    switch (ev.type) {
      case 'message.delta':
        spoken.current += ev.text;
        setCaptions((c) => ({ ...c, assistant: tail(`${c.assistant}${ev.text}`) }));
        feed(ev.text);
        return false;
      case 'message.interim': {
        const t = (ev.text || '').trim();
        if (!t || spoken.current.trim().endsWith(t)) return false;
        spoken.current += `${t}\n`;
        setCaptions((c) => ({ ...c, assistant: tail(`${c.assistant}\n${t}`) }));
        feed(`${t}\n`);
        return false;
      }
      case 'tool.started': {
        const h = toolHint(ev.tool);
        hintRef.current = h;
        setHint(h);
        if (!realSpoke.current && !fillerTimer.current && fillerN.current === 0) armFiller(3500);
        return false;
      }
      case 'tool.completed':
        return false;
      case 'approval.request':
        hintRef.current = 'menunggu persetujuan';
        setHint('menunggu persetujuan di chat');
        if (!suppress.current) speak('Saya butuh persetujuan Anda. Silakan lihat layar chat.', false);
        return false;
      case 'clarify.request':
        pendingClarify.current = { runId: id, requestId: ev.requestId };
        setCaptions((c) => ({ ...c, assistant: ev.question }));
        if (!suppress.current) speak(cleanForSpeech(ev.question), true);
        return false;
      case 'run.completed': {
        const rest = remainderToSpeak(spoken.current, ev.output || '');
        if (rest) {
          setCaptions((c) => ({ ...c, assistant: c.assistant ? c.assistant : tail(cleanForSpeech(ev.output || '')) }));
          feed(rest);
        }
        if (!suppress.current) for (const s of chunker.current.flush()) speak(s, true);
        chunker.current.reset();
        runEnded(id, 'completed');
        return true;
      }
      case 'run.failed':
        if (!suppress.current) speak('Maaf, ada kesalahan saat mengerjakannya. Lihat detailnya di chat.', false);
        flash(ev.error ? `Gagal: ${String(ev.error).slice(0, 140)}` : 'Tugas gagal.');
        runEnded(id, 'failed');
        return true;
      case 'run.cancelled':
      case 'run.interrupted':
        runEnded(id, 'cancelled');
        return true;
      default:
        return false;
    }
  }

  function runEnded(id: string, _how: 'completed' | 'failed' | 'cancelled') {
    void _how;
    if (runId.current !== id) return;
    if (fillerTimer.current) clearTimeout(fillerTimer.current);
    fillerTimer.current = null;
    pendingClarify.current = null;
    hintRef.current = '';
    setHint('');
    dispatch({ type: 'RUN_END' });
    // nothing queued in TTS: make sure we are not stuck "speaking"
    if (!ttsRef.current?.busy && st.current.phase === 'speaking') dispatch({ type: 'SPEAK_IDLE' });
  }

  // ---------------------------------------------------------------- lifecycle
  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- resets the per-call UI state when the overlay opens */
    disposed.current = false;
    sttDead.current = false;
    st.current = initialState;
    setState(initialState);
    setCaptions(EMPTY);
    setHint('');
    setProblem('');
    setNotice('');
    runId.current = null;
    suppress.current = false;
    interruptPending.current = false;
    spoken.current = '';
    chunker.current = new SentenceChunker();

    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let tick: ReturnType<typeof setInterval> | null = null;
    let wake: { release(): Promise<void> } | null = null;

    const hermesAv = hermesAvailableNow();
    void hermesEngineAvailability();
    const tts = pickTts(optsRef.current.settings.ttsEngine, hermesAv.tts, {
      onStart: () => dispatch({ type: 'SPEAK_START' }),
      onIdle: () => dispatch({ type: 'SPEAK_IDLE' }),
    });
    const stt = pickStt(optsRef.current.settings.sttEngine, hermesAv.stt);
    ttsRef.current = tts;
    sttRef.current = stt;
    tts.unlock();
    setSttAvailable(stt.available());

    (async () => {
      // 1) microphone with echo cancellation / noise suppression (also feeds the orb + barge-in)
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem('Mikrofon butuh koneksi aman (HTTPS) dan browser modern. Anda tetap bisa mengetik.');
        setMicOk(false);
      } else {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
            video: false,
          });
          if (disposed.current) return stream.getTracks().forEach((t) => t.stop());
          setMicOk(true);
          const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AC) {
            ctx = new AC();
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            ctx.createMediaStreamSource(stream).connect(an);
            const buf = new Uint8Array(an.fftSize);
            const ep = new Endpointer();
            let loud = 0;
            tick = setInterval(() => {
              an.getByteTimeDomainData(buf);
              const lv = rmsFromBytes(buf);
              micLevel.current = micLevel.current * 0.6 + lv * 0.4;
              const s = st.current;
              if (levelBargeActive(s, optsRef.current.settings.bargeMode)) {
                loud = lv > bargeThreshold(optsRef.current.settings.bargeSensitivity) ? loud + 1 : 0;
                if (loud >= 4) {
                  loud = 0;
                  bargeIn();
                }
              } else loud = 0;
              // level-based "owner is talking" cue when the recognizer is silent (visual only)
              if (s.phase === 'listening' && !s.muted) {
                const e = ep.update(lv, performance.now());
                if (e === 'start' && !st.current.hearing) dispatch({ type: 'HEARING', on: true });
                if (e === 'end' && !finalBuf.current && !interim.current) dispatch({ type: 'HEARING', on: false });
              }
            }, 50);
          }
        } catch (e) {
          const name = e instanceof DOMException ? e.name : '';
          setMicOk(false);
          setProblem(MIC_ERR[name] ?? 'Mikrofon tidak bisa dibuka. Anda tetap bisa mengetik.');
        }
      }
      if (disposed.current) return;
      if (!stt.available()) setProblem((p) => p || 'Browser ini belum mendukung pengenalan suara (gunakan Chrome, Edge, atau Safari terbaru). Anda tetap bisa mengetik, dan jawaban tetap dibacakan.');
      dispatch({ type: 'START' });
      try {
        const nav = navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
        wake = (await nav.wakeLock?.request('screen')) ?? null;
      } catch {
        /* optional */
      }
    })();

    return () => {
      disposed.current = true;
      if (tick) clearInterval(tick);
      for (const t of [commitTimer, syncTimer, fillerTimer, noticeTimer]) if (t.current) clearTimeout(t.current);
      commitTimer.current = syncTimer.current = fillerTimer.current = noticeTimer.current = null;
      follow.current?.abort();
      follow.current = null;
      stt.stop();
      sttOn.current = false;
      tts.cancel();
      ttsRef.current = null;
      sttRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close().catch(() => {});
      wake?.release().catch(() => {});
      micLevel.current = 0;
      finalBuf.current = interim.current = '';
      st.current = initialState;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, epoch]);

  // settings that apply live
  const { settings } = o;
  useEffect(() => {
    ttsRef.current?.configure({ lang: settings.lang, voiceURI: settings.voiceURI, rate: settings.rate, pitch: settings.pitch });
  }, [settings.lang, settings.voiceURI, settings.rate, settings.pitch, open, epoch]);
  useEffect(() => {
    if (sttOn.current) {
      sttOn.current = false;
      sttRef.current?.stop();
      scheduleSync(50);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.lang]);

  const setMuted = useCallback(
    (on: boolean) => {
      if (on) {
        if (commitTimer.current) clearTimeout(commitTimer.current);
        finalBuf.current = interim.current = '';
        setCaptions((c) => ({ ...c, user: '', userInterim: false }));
      }
      dispatch({ type: 'MUTE', on });
    },
    [dispatch],
  );

  return {
    state,
    captions,
    hint,
    problem,
    notice,
    sttAvailable,
    micOk,
    level: () => (st.current.phase === 'speaking' ? (ttsRef.current?.level() ?? 0) : st.current.muted ? 0 : Math.min(1, micLevel.current * 4)),
    setMuted,
    pttDown: () => {
      ptt.current = true;
      if (st.current.phase === 'speaking') bargeIn();
      if (commitTimer.current) clearTimeout(commitTimer.current);
      scheduleSync(0);
    },
    pttUp: () => {
      ptt.current = false;
      setTimeout(() => {
        commit();
        scheduleSync(0);
      }, 380);
    },
    sendNow: () => commit(),
    sendText: (t: string) => {
      const x = t.trim();
      if (x) void sendTurn(x);
    },
    interrupt: () => bargeIn(),
    retry: () => setEpoch((n) => n + 1),
  };
}

function tail(s: string): string {
  const c = cleanForSpeech(s);
  return c.length > 360 ? `…${c.slice(-340)}` : c;
}

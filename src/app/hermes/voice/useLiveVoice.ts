'use client';

// Mode Live (GPT-Live): the browser holds ONE WebRTC session with the full-duplex voice model (mic in, speech
// out, data channel "oai-events"). The model has no tools of its own: every real request arrives as
// `session.delegation.created` and becomes a normal turn in the CURRENT Hermes session through the same path as the
// chained Mode Suara (POST /api/hermes/voice/runs + the run SSE); Hermes' reply is sent back as
// `session.commentary.append`, which the voice speaks. The OpenAI key never reaches the browser: the SDP offer is
// exchanged by the portal (/api/hermes/voice/live/session). Billing starts at the explicit start() and stops at stop().
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunEvent } from '@/lib/hermes-run-types';
import { parseSse } from '../sse';
import {
  LIVE_CHANNEL,
  LIVE_MAX_MS,
  LiveTranscript,
  closeEvent,
  commentaryEvent,
  limitVerdict,
  liveCostUsd,
  liveErrorMessage,
  mapLiveEvent,
  splitCommentary,
  thinkingEvent,
  type LiveStatusInfo,
} from './live-protocol';
import type { Phase } from './machine';
import type { VoiceSettings } from './settings';
import { SentenceChunker, cleanForSpeech, remainderToSpeak, wantsLook } from './text';
import { toolHint } from './tool-hint';

export type LiveStatus = 'off' | 'connecting' | 'live' | 'closing';
export type LiveConfirm = 'max' | 'idle' | null;

export interface LiveVoice {
  status: LiveStatus;
  /** For the orb: listening | thinking | speaking | idle. */
  phase: Phase;
  captions: { user: string; assistant: string };
  hint: string;
  problem: string;
  notice: string;
  confirm: LiveConfirm;
  muted: boolean;
  micOk: boolean;
  elapsedMs: number;
  costUsd: number;
  level(): number;
  start(): void;
  stop(): void;
  setMuted(on: boolean): void;
  /** Answer the "continue?" question (max duration / idle). */
  continueSession(): void;
}

interface Opts {
  open: boolean;
  sessionId: string | null;
  settings: VoiceSettings;
  grabFrame: () => Promise<string | null>;
  cameraOn: boolean;
}

const MIC_ERR: Record<string, string> = {
  NotAllowedError: 'Izin mikrofon ditolak. Klik ikon gembok di address bar, izinkan Mikrofon untuk situs ini, lalu tekan "Mulai Live" lagi.',
  SecurityError: 'Izin mikrofon ditolak. Klik ikon gembok di address bar, izinkan Mikrofon untuk situs ini, lalu tekan "Mulai Live" lagi.',
  NotFoundError: 'Mikrofon tidak ditemukan. Sambungkan mikrofon atau headset lalu coba lagi.',
  NotReadableError: 'Mikrofon sedang dipakai aplikasi lain. Tutup aplikasi itu lalu coba lagi.',
};

/** Cached (60 s) readiness check; never throws, never starts anything. */
let statusCache: { at: number; v: LiveStatusInfo } | null = null;
export async function fetchLiveStatus(force = false): Promise<LiveStatusInfo> {
  if (!force && statusCache && Date.now() - statusCache.at < 60_000) return statusCache.v;
  let v: LiveStatusInfo = { available: false, reason: 'Hermes tidak dapat dihubungi.' };
  try {
    const r = await fetch('/api/hermes/voice/live/status', { cache: 'no-store' });
    if (r.ok) v = (await r.json()) as LiveStatusInfo;
  } catch {
    /* offline */
  }
  statusCache = { at: Date.now(), v };
  return v;
}

function waitIce(pc: RTCPeerConnection, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }
    function onChange() {
      if (pc.iceGatheringState === 'complete') done();
    }
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export function useLiveVoice(o: Opts): LiveVoice {
  const [status, setStatus] = useState<LiveStatus>('off');
  const [phase, setPhase] = useState<Phase>('idle');
  const [captions, setCaptions] = useState({ user: '', assistant: '' });
  const [hint, setHint] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<LiveConfirm>(null);
  const [muted, setMutedState] = useState(false);
  const [micOk, setMicOk] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [usageSec, setUsageSec] = useState(0);

  const optsRef = useRef(o);
  optsRef.current = o;
  const statusRef = useRef<LiveStatus>('off');
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const micAn = useRef<AnalyserNode | null>(null);
  const outAn = useRef<AnalyserNode | null>(null);
  const lvBuf = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcript = useRef(new LiveTranscript());
  const startedAt = useRef(0);
  const lastActivity = useRef(0);
  const capMs = useRef(LIVE_MAX_MS);
  const usageRef = useRef(0);
  const stopReason = useRef<'user' | 'max' | 'idle' | 'error' | 'closed'>('user');
  const evN = useRef(0);
  const runId = useRef<string | null>(null);
  const delegationId = useRef<string | null>(null);
  const follow = useRef<AbortController | null>(null);
  const chunker = useRef(new SentenceChunker());
  const spoken = useRef('');
  const speakingRef = useRef(false);
  const runActive = useRef(false);
  const posting = useRef(false);

  const setSt = (s: LiveStatus) => {
    statusRef.current = s;
    setStatus(s);
  };
  const flash = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 6000);
  }, []);

  const send = (payload: string): boolean => {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== 'open') return false;
    try {
      dc.send(payload);
      return true;
    } catch {
      return false;
    }
  };
  const eid = () => `portal_${++evN.current}`;
  const commentary = (text: string) => {
    const id = delegationId.current;
    if (!id) return;
    for (const part of splitCommentary(text)) send(commentaryEvent(id, part, eid()));
  };

  const refreshPhase = () => {
    const p: Phase = statusRef.current !== 'live' ? 'idle' : speakingRef.current ? 'speaking' : runActive.current ? 'thinking' : 'listening';
    setPhase((cur) => (cur === p ? cur : p));
  };

  // ------------------------------------------------------------------------------------------ run following
  function endRun(id: string) {
    if (runId.current !== id) return;
    runActive.current = false;
    setHint('');
    refreshPhase();
  }

  function onRunEvent(id: string, ev: RunEvent): boolean {
    if (runId.current !== id || statusRef.current === 'off') return true;
    switch (ev.type) {
      case 'message.delta':
        spoken.current += ev.text;
        for (const s of chunker.current.push(ev.text)) commentary(s);
        return false;
      case 'message.interim': {
        const t = (ev.text || '').trim();
        if (!t || spoken.current.trim().endsWith(t)) return false;
        spoken.current += `${t}\n`;
        for (const s of chunker.current.push(`${t}\n`)) commentary(s);
        return false;
      }
      case 'tool.started': {
        const h = toolHint(ev.tool);
        setHint(h);
        const d = delegationId.current;
        // quiet context (not spoken): lets the voice say what is going on if the owner asks
        if (d && h) send(thinkingEvent(d, `Hermes sedang ${h}.`, eid()));
        return false;
      }
      case 'approval.request':
        setHint('menunggu persetujuan di chat');
        commentary('Saya butuh persetujuan Anda. Silakan lihat layar chat.');
        return false;
      case 'clarify.request':
        commentary(cleanForSpeech(ev.question));
        return false;
      case 'run.completed': {
        const rest = remainderToSpeak(spoken.current, ev.output || '');
        if (rest) for (const s of chunker.current.push(rest)) commentary(s);
        for (const s of chunker.current.flush()) commentary(s);
        chunker.current.reset();
        endRun(id);
        return true;
      }
      case 'run.failed':
        commentary('Maaf, ada kesalahan saat mengerjakannya. Lihat detailnya di chat.');
        flash(ev.error ? `Gagal: ${String(ev.error).slice(0, 140)}` : 'Tugas gagal.');
        endRun(id);
        return true;
      case 'run.cancelled':
      case 'run.interrupted':
        endRun(id);
        return true;
      default:
        return false;
    }
  }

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
          if (res.status === 404 || res.status === 401 || res.status === 403) return endRun(id);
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
              lastActivity.current = Date.now();
              if (onRunEvent(id, ev)) return;
            }
          }
        } catch {
          if (ac.signal.aborted) return;
          if (++fails > 20) return endRun(id);
        }
        await new Promise((r) => setTimeout(r, Math.min(8000, 700 * 2 ** Math.min(fails, 3))));
      }
    })();
  }

  // ------------------------------------------------------------------------------------------ delegation -> turn
  async function delegate(id: string) {
    const { sessionId, settings, grabFrame, cameraOn } = optsRef.current;
    const text = transcript.current.takeRequest();
    delegationId.current = id;
    if (!text) {
      commentary('Maaf, saya tidak menangkap permintaannya. Bisa diulang?');
      return;
    }
    if (!sessionId) {
      commentary('Belum ada sesi chat yang aktif.');
      return;
    }
    // a new delegation replaces the previous run's spoken reply (its work continues in the chat)
    follow.current?.abort();
    chunker.current.reset();
    spoken.current = '';
    runActive.current = true;
    refreshPhase();
    let frame: string | null = null;
    if (cameraOn && (settings.frameMode === 'every' || wantsLook(text))) {
      frame = await grabFrame();
      if (!frame) flash('Gambar kamera tidak bisa diambil untuk ucapan ini.');
    }
    if (statusRef.current === 'off' || delegationId.current !== id) return;
    posting.current = true;
    try {
      const res = await fetch('/api/hermes/voice/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, message: text, mode: 'auto', lang: settings.lang, live: true, context: transcript.current.context(), ...(frame ? { frame } : {}) }),
      });
      const d = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      if (!res.ok || !d.runId) {
        runActive.current = false;
        refreshPhase();
        commentary(res.status === 429 ? 'Hermes sedang penuh. Coba lagi sebentar.' : 'Maaf, permintaan itu gagal terkirim ke Hermes.');
        flash(res.status === 401 || res.status === 403 ? 'Sesi login berakhir. Muat ulang halaman.' : d.error || 'Pesan suara gagal dikirim.');
        return;
      }
      if (delegationId.current !== id) return; // superseded while posting
      runId.current = d.runId;
      followRun(d.runId);
    } catch {
      runActive.current = false;
      refreshPhase();
      commentary('Maaf, saya tidak bisa menghubungi Hermes sekarang.');
    } finally {
      posting.current = false;
    }
  }

  // ------------------------------------------------------------------------------------------ data channel
  function onMessage(data: unknown) {
    const a = mapLiveEvent(data);
    const now = Date.now();
    switch (a.kind) {
      case 'started':
        startedAt.current = now;
        lastActivity.current = now;
        setSt('live');
        refreshPhase();
        return;
      case 'inputDelta': {
        lastActivity.current = now;
        const before = transcript.current.assistantText();
        const t = transcript.current.pushInput(a.text);
        setCaptions((c) => ({ user: t, assistant: before && c.assistant ? '' : c.assistant }));
        return;
      }
      case 'outputDelta': {
        lastActivity.current = now;
        const t = transcript.current.pushOutput(a.text);
        setCaptions((c) => ({ ...c, assistant: t.length > 360 ? `…${t.slice(-340)}` : t }));
        speakingRef.current = true;
        if (speakTimer.current) clearTimeout(speakTimer.current);
        speakTimer.current = setTimeout(() => {
          speakingRef.current = false;
          refreshPhase();
        }, 1600);
        refreshPhase();
        return;
      }
      case 'delegation':
        lastActivity.current = now;
        void delegate(a.id);
        return;
      case 'usage':
        usageRef.current = a.seconds;
        setUsageSec(a.seconds);
        return;
      case 'closed':
        usageRef.current = a.seconds || usageRef.current;
        cleanup(statusRef.current === 'closing' ? stopReason.current : 'closed');
        return;
      case 'error':
        // moderation / a rejected command: the session continues; show it, do not drop the call
        flash(a.message ? `GPT-Live: ${a.message.slice(0, 140)}` : 'GPT-Live melaporkan kesalahan.');
        return;
      default:
    }
  }

  // ------------------------------------------------------------------------------------------ lifecycle
  function cleanup(reason: 'user' | 'max' | 'idle' | 'error' | 'closed') {
    if ((statusRef.current as LiveStatus) === 'off') return;
    const seconds = usageRef.current || (startedAt.current ? Math.round((Date.now() - startedAt.current) / 1000) : 0);
    const billed = startedAt.current > 0;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (tick.current) clearInterval(tick.current);
    if (speakTimer.current) clearTimeout(speakTimer.current);
    closeTimer.current = tick.current = speakTimer.current = null;
    follow.current?.abort();
    follow.current = null;
    try {
      dcRef.current?.close();
    } catch {
      /* ignore */
    }
    try {
      pcRef.current?.close();
    } catch {
      /* ignore */
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    if (audioRef.current) {
      audioRef.current.srcObject = null;
      audioRef.current.remove();
    }
    ctxRef.current?.close().catch(() => {});
    dcRef.current = pcRef.current = streamRef.current = audioRef.current = ctxRef.current = micAn.current = outAn.current = null;
    runActive.current = false;
    speakingRef.current = false;
    runId.current = delegationId.current = null;
    setSt('off');
    setPhase('idle');
    setConfirm(null);
    setHint('');
    setMutedState(false);
    if (billed) {
      void fetch('/api/hermes/voice/live/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds, reason }), keepalive: true }).catch(() => {});
    }
    startedAt.current = 0;
  }

  const stop = useCallback((reason: 'user' | 'max' | 'idle' | 'error' = 'user') => {
    if (statusRef.current === 'off' || statusRef.current === 'closing') return;
    stopReason.current = reason;
    if (statusRef.current === 'connecting' || !send(closeEvent())) return cleanup(reason);
    setSt('closing');
    // wait for session.closed (final usage); fall back so the mic/LED never stay on
    closeTimer.current = setTimeout(() => cleanup(reason), 5000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = useCallback(() => {
    if (statusRef.current !== 'off') return;
    if (!optsRef.current.sessionId) {
      setProblem('Belum ada sesi chat yang aktif. Buka atau mulai sesi dulu.');
      return;
    }
    setProblem('');
    setNotice('');
    setCaptions({ user: '', assistant: '' });
    setElapsedMs(0);
    setUsageSec(0);
    usageRef.current = 0;
    capMs.current = LIVE_MAX_MS;
    transcript.current = new LiveTranscript();
    chunker.current = new SentenceChunker();
    spoken.current = '';
    stopReason.current = 'user';
    startedAt.current = 0;
    setSt('connecting');
    void (async () => {
      const fail = (msg: string) => {
        setProblem(msg);
        cleanup('error');
      };
      try {
        if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') return fail('Mode Live butuh koneksi aman (HTTPS) dan browser modern dengan WebRTC.');
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
        } catch (e) {
          setMicOk(false);
          return fail(MIC_ERR[e instanceof DOMException ? e.name : ''] ?? 'Mikrofon tidak bisa dibuka.');
        }
        if (statusRef.current === 'off') return stream.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;
        setMicOk(true);

        const pc = new RTCPeerConnection();
        pcRef.current = pc;
        const audio = document.createElement('audio');
        audio.autoplay = true;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        audioRef.current = audio;
        pc.ontrack = (e) => {
          audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          const ctx = ctxRef.current;
          if (ctx && e.streams[0]) {
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            ctx.createMediaStreamSource(e.streams[0]).connect(an);
            outAn.current = an;
          }
        };
        pc.onconnectionstatechange = () => {
          if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && statusRef.current !== 'off') {
            setProblem('Koneksi Mode Live terputus. Tekan "Mulai Live" untuk menyambung lagi.');
            cleanup('error');
          }
        };
        for (const t of stream.getAudioTracks()) pc.addTrack(t, stream);
        try {
          const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AC) {
            const ctx = new AC();
            ctxRef.current = ctx;
            const an = ctx.createAnalyser();
            an.fftSize = 512;
            ctx.createMediaStreamSource(stream).connect(an);
            micAn.current = an;
            lvBuf.current = new Uint8Array(new ArrayBuffer(an.fftSize));
          }
        } catch {
          /* orb just stays calm */
        }
        const dc = pc.createDataChannel(LIVE_CHANNEL);
        dcRef.current = dc;
        dc.onmessage = (ev) => onMessage(ev.data);
        dc.onclose = () => {
          if (statusRef.current === 'live') {
            setProblem('Koneksi Mode Live terputus.');
            cleanup('error');
          }
        };

        await pc.setLocalDescription(await pc.createOffer());
        await waitIce(pc, 3000);
        const sdp = pc.localDescription?.sdp;
        if (!sdp) return fail('Tidak dapat membuat sambungan WebRTC.');
        if ((statusRef.current as LiveStatus) === 'off') return;
        const res = await fetch('/api/hermes/voice/live/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sdp }) });
        const d = (await res.json().catch(() => ({}))) as { sdp?: string; error?: string };
        if (!res.ok || !d.sdp) return fail(liveErrorMessage(res.status, d.error));
        if ((statusRef.current as LiveStatus) === 'off') return; // cancelled meanwhile (the offer was sent; the session ends with the peer)
        await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });

        // 1 s ticker: timer, idle + max-duration policy
        tick.current = setInterval(() => {
          if (statusRef.current !== 'live' || !startedAt.current) return;
          const now = Date.now();
          const elapsed = now - startedAt.current;
          setElapsedMs(elapsed);
          const v = limitVerdict({ elapsedMs: elapsed, idleMs: now - lastActivity.current, capMs: capMs.current });
          if (v === 'stopMax') stop('max');
          else if (v === 'stopIdle') stop('idle');
          else setConfirm(v === 'confirm' ? 'max' : v === 'idleWarn' ? 'idle' : null);
        }, 1000);
        // a session that never reports session.started must not hold the mic forever
        setTimeout(() => {
          if (statusRef.current === 'connecting') {
            setProblem('GPT-Live tidak merespons. Coba lagi atau pakai mode Bertahap.');
            cleanup('error');
          }
        }, 15000);
      } catch {
        fail('Mode Live gagal dimulai. Coba lagi atau pakai mode Bertahap.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop]);

  // overlay closed / unmounted -> end the (billed) session
  useEffect(() => {
    if (!o.open && statusRef.current !== 'off') stop('user');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.open]);
  useEffect(
    () => () => {
      if (statusRef.current !== 'off') {
        send(closeEvent());
        cleanup('user');
      }
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const setMuted = useCallback((on: boolean) => {
    streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !on));
    setMutedState(on);
  }, []);

  const continueSession = useCallback(() => {
    const now = Date.now();
    lastActivity.current = now;
    if (startedAt.current && now - startedAt.current >= capMs.current - 60_000) capMs.current += LIVE_MAX_MS;
    setConfirm(null);
  }, []);

  const level = () => {
    const an = speakingRef.current ? outAn.current : micAn.current;
    const buf = lvBuf.current;
    if (!an || !buf || (an === micAn.current && (muted || statusRef.current !== 'live'))) return 0;
    const b = an === micAn.current ? buf : new Uint8Array(new ArrayBuffer(an.fftSize));
    an.getByteTimeDomainData(b);
    let sum = 0;
    for (let i = 0; i < b.length; i++) {
      const x = (b[i] - 128) / 128;
      sum += x * x;
    }
    return Math.min(1, Math.sqrt(sum / b.length) * 4);
  };

  return {
    status,
    phase,
    captions,
    hint,
    problem,
    notice,
    confirm,
    muted,
    micOk,
    elapsedMs,
    costUsd: liveCostUsd(Math.max(usageSec, Math.round(elapsedMs / 1000))),
    level,
    start,
    stop: () => stop('user'),
    setMuted,
    continueSession,
  };
}

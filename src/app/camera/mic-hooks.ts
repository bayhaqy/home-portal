'use client';

// Microphone hooks for /camera.
//  - useDeviceMic:    the microphone of the device that opened the portal (getUserMedia). Opened only
//                     when the user presses the mic button; closed when they press it again or leave.
//                     Noise suppression (off / browser / RNNoise) comes from src/lib/audio/denoise.ts.
//  - useTalk:         intercom: this device's microphone -> /ws/camera-talk -> the home laptop's speakers.
//  - useServerListen: live listening to the home server's microphone (chunked PCM from
//                     /api/camera/listen played through WebAudio). Starts only on user press.
import { useCallback, useEffect, useRef, useState } from 'react';
import { levelFraction } from '../../../server/camera-audio';
import { createDenoisedStream, micConstraints, type DenoisedStream, type DenoiseMode } from '@/lib/audio/denoise';

type Ctor = typeof AudioContext;
const audioCtor = (): Ctor | null => (typeof window === 'undefined' ? null : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext ?? null));

export function micErrorText(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Izin mikrofon ditolak. Izinkan mikrofon untuk situs ini di pengaturan browser, lalu tekan tombol mikrofon lagi.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Perangkat ini tidak punya mikrofon.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'Mikrofon sedang dipakai aplikasi lain.';
  return 'Mikrofon tidak bisa dibuka.';
}

/** RMS of float samples -> 0..1 meter value. */
function meterOf(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return levelFraction(rms > 0 ? 20 * Math.log10(rms) : -90);
}

export function useDeviceMic(mode: DenoiseMode = 'standard') {
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [rawLevel, setRawLevel] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [effective, setEffective] = useState<DenoiseMode>(mode);
  const [monitor, setMonitorState] = useState(false);
  const stream = useRef<MediaStream | null>(null); // the PROCESSED stream (recordings use this one)
  const raw = useRef<MediaStream | null>(null);
  const dn = useRef<DenoisedStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const gain = useRef<GainNode | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const monitorOn = useRef(false);
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    dn.current?.stop();
    dn.current = null;
    raw.current?.getTracks().forEach((t) => t.stop());
    raw.current = null;
    stream.current = null;
    void ctx.current?.close().catch(() => {});
    ctx.current = null;
    gain.current = null;
    monitorOn.current = false;
    setOn(false);
    setLevel(0);
    setRawLevel(null);
    setMonitorState(false);
  }, []);

  const start = useCallback(async (): Promise<MediaStream | null> => {
    setError('');
    setNote('');
    if (stream.current) return stream.current;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Browser ini tidak mengizinkan mikrofon (butuh HTTPS).');
      return null;
    }
    try {
      const m = modeRef.current;
      const r = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(m), video: false });
      raw.current = r;
      r.getAudioTracks().forEach((t) => t.addEventListener('ended', stop, { once: true }));
      const d = await createDenoisedStream(r, { mode: m });
      dn.current = d;
      stream.current = d.stream;
      setEffective(d.mode);
      if (d.error) setNote(d.error);
      d.onLevel((l) => setRawLevel(l.input));
      const AC = audioCtor();
      if (AC) {
        const c = new AC();
        const src = c.createMediaStreamSource(d.stream);
        const an = c.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        const g = c.createGain();
        g.gain.value = monitorOn.current ? 1 : 0; // muted by default: no feedback loop
        src.connect(g);
        g.connect(c.destination);
        ctx.current = c;
        gain.current = g;
        const buf = new Float32Array(an.fftSize);
        let prev = 0;
        timer.current = setInterval(() => {
          an.getFloatTimeDomainData(buf);
          const v = meterOf(buf);
          if (Math.abs(v - prev) > 0.02) {
            prev = v;
            setLevel(v);
          }
        }, 90);
      }
      setOn(true);
      return d.stream;
    } catch (e) {
      stop();
      setError(micErrorText(e));
      return null;
    }
  }, [stop]);

  const setMonitor = useCallback((v: boolean) => {
    monitorOn.current = v;
    if (gain.current) gain.current.gain.value = v ? 1 : 0;
    if (ctx.current?.state === 'suspended') void ctx.current.resume();
    setMonitorState(v);
  }, []);

  // changing the noise mode while the mic is open re-opens it with the new constraints
  useEffect(() => {
    if (!raw.current) return;
    const keep = monitorOn.current;
    stop();
    monitorOn.current = keep;
    void start().then((s) => {
      if (s && keep) setMonitorState(true);
    });
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => stop, [stop]);

  return { on, level, rawLevel, error, note, effective, monitor, start, stop, setMonitor, stream };
}

export type TalkPhase = 'idle' | 'connecting' | 'ready';

interface TalkRun {
  ws: WebSocket;
  ctx: AudioContext;
  raw: MediaStream;
  dn: DenoisedStream;
  ping: ReturnType<typeof setInterval>;
}

/**
 * Intercom sender. start() (call it from a click: it asks for the microphone) opens the microphone, the
 * optional denoise stage and a WebSocket to /ws/camera-talk; audio only flows while setTransmit(true)
 * (push-to-talk = true while a button is held, hold-open = true until switched off). Frames are 16 kHz mono
 * s16le, 40 ms per message: [u8 1][u32 BE seq][pcm]. The server ends the session after 10 minutes unless renew().
 */
export function useTalk(mode: DenoiseMode = 'standard') {
  const [phase, setPhase] = useState<TalkPhase>('idle');
  const [transmitting, setTransmitting] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [expiring, setExpiring] = useState(0);
  const run = useRef<TalkRun | null>(null);
  const tx = useRef(false);
  const seq = useRef(0);
  const pend = useRef<Int16Array[]>([]);
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const teardown = useCallback(() => {
    const r = run.current;
    run.current = null;
    tx.current = false;
    pend.current = [];
    if (r) {
      clearInterval(r.ping);
      try {
        if (r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ t: 'stop' }));
        r.ws.close(1000, 'stop');
      } catch {
        /* already closed */
      }
      r.dn.stop();
      r.raw.getTracks().forEach((t) => t.stop());
      void r.ctx.close().catch(() => {});
    }
    setPhase('idle');
    setTransmitting(false);
    setLevel(0);
    setExpiring(0);
  }, []);

  const flush = useCallback(() => {
    const r = run.current;
    const p = pend.current;
    if (!r || r.ws.readyState !== WebSocket.OPEN || !p.length) return;
    pend.current = [];
    if (r.ws.bufferedAmount > 64 * 1024) return; // the uplink is slow: drop audio instead of building a delay
    let n = 0;
    for (const f of p) n += f.length;
    const out = new ArrayBuffer(5 + n * 2);
    const dv = new DataView(out);
    dv.setUint8(0, 1);
    dv.setUint32(1, seq.current++ >>> 0, false);
    let o = 5;
    for (const f of p) {
      for (let i = 0; i < f.length; i++, o += 2) dv.setInt16(o, f[i], true);
    }
    r.ws.send(out);
  }, []);

  const start = useCallback(async () => {
    if (run.current) return;
    setError('');
    setNote('');
    setExpiring(0);
    const AC = audioCtor();
    if (!AC || typeof AudioWorkletNode === 'undefined') {
      setError('Browser ini belum mendukung interkom (butuh AudioWorklet dan HTTPS).');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Browser ini tidak mengizinkan mikrofon (butuh HTTPS).');
      return;
    }
    setPhase('connecting');
    let raw: MediaStream | null = null;
    let dn: DenoisedStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      const m = modeRef.current;
      raw = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(m), video: false });
      dn = await createDenoisedStream(raw, { mode: m });
      if (dn.error) setNote(dn.error);
      try {
        ctx = new AC({ sampleRate: 16000, latencyHint: 'interactive' });
      } catch {
        ctx = new AC({ latencyHint: 'interactive' });
      }
      await ctx.audioWorklet.addModule('/audio/denoise-worklet.js?v=1');
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/ws/camera-talk`);
      ws.binaryType = 'arraybuffer';
      const c = ctx;
      const d = dn;
      const rawStream = raw;
      const src = c.createMediaStreamSource(d.stream);
      const node = new AudioWorkletNode(c, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const mute = c.createGain();
      mute.gain.value = 0;
      src.connect(node);
      node.connect(mute);
      mute.connect(c.destination); // pulled by the graph, never audible
      let lvAt = 0;
      node.port.onmessage = (e: MessageEvent<{ t: string; b?: ArrayBuffer; i?: number }>) => {
        const msg = e.data;
        if (msg?.t === 'pcm' && msg.b) {
          if (!tx.current) return;
          pend.current.push(new Int16Array(msg.b));
          if (pend.current.length >= 2) flush();
        } else if (msg?.t === 'lv') {
          const t = performance.now();
          if (t - lvAt > 90) {
            lvAt = t;
            setLevel(levelFraction(msg.i ?? -90));
          }
        }
      };
      const ping = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ping' }));
      }, 25000);
      seq.current = 0;
      run.current = { ws, ctx: c, raw: rawStream, dn: d, ping };
      rawStream.getAudioTracks().forEach((t) => t.addEventListener('ended', teardown, { once: true }));
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        try {
          const j = JSON.parse(e.data) as { t: string; message?: string; sec?: number };
          if (j.t === 'ready') {
            setPhase('ready');
            void c.resume();
          } else if (j.t === 'expiring') setExpiring(j.sec ?? 30);
          else if (j.t === 'renewed') setExpiring(0);
          else if (j.t === 'error' || j.t === 'ended') {
            if (j.message) setError(j.message);
            if (j.t === 'ended') teardown();
          }
        } catch {
          /* ignore a malformed control message */
        }
      };
      ws.onclose = (e) => {
        if (!run.current || run.current.ws !== ws) return;
        if (!e.wasClean || e.code >= 4000) {
          const text = e.code === 4009 ? 'Ada sesi bicara lain yang berjalan.' : e.code === 4003 ? 'Bicara ke laptop belum diaktifkan atau tidak diizinkan.' : e.code === 4011 ? 'Pemutar suara di laptop tidak tersedia.' : 'Sambungan interkom terputus.';
          setError((prev) => prev || text);
        }
        teardown();
      };
      ws.onerror = () => {
        /* onclose follows */
      };
    } catch (e) {
      dn?.stop();
      raw?.getTracks().forEach((t) => t.stop());
      if (ctx) void ctx.close().catch(() => {});
      run.current = null;
      setPhase('idle');
      setError(e instanceof DOMException ? micErrorText(e) : 'Interkom tidak bisa dimulai.');
    }
  }, [flush, teardown]);

  const setTransmit = useCallback(
    (v: boolean) => {
      if (!run.current) return;
      if (!v) flush();
      tx.current = v;
      setTransmitting(v);
    },
    [flush],
  );

  const renew = useCallback(() => {
    const r = run.current;
    if (r && r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ t: 'renew' }));
  }, []);

  // never transmit while the tab is hidden
  useEffect(() => {
    const vis = () => {
      if (document.visibilityState === 'hidden' && tx.current) setTransmit(false);
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [setTransmit]);

  // changing the noise mode while a session is open restarts the capture
  useEffect(() => {
    if (!run.current) return;
    teardown();
    void start();
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => teardown, [teardown]);

  return { phase, transmitting, level, error, note, expiring, start, stop: teardown, setTransmit, renew };
}

/** Live listening to the server microphone. `stream` carries the same audio so recordings can include it. */
export function useServerListen() {
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useRef<{ ac: AbortController; ctx: AudioContext } | null>(null);
  const stream = useRef<MediaStream | null>(null);

  const stop = useCallback(() => {
    const r = run.current;
    run.current = null;
    stream.current = null;
    if (r) {
      r.ac.abort();
      void r.ctx.close().catch(() => {});
    }
    setOn(false);
    setLevel(0);
    setBusy(false);
  }, []);

  const start = useCallback(async () => {
    if (run.current) return;
    setError('');
    const AC = audioCtor();
    if (!AC) {
      setError('Browser ini tidak bisa memutar suara langsung.');
      return;
    }
    setBusy(true);
    const ctx = new AC();
    void ctx.resume(); // inside the click: lets the browser start audio
    const ac = new AbortController();
    const dest = ctx.createMediaStreamDestination();
    const out = ctx.createGain();
    out.connect(ctx.destination);
    out.connect(dest);
    run.current = { ac, ctx };
    stream.current = dest.stream;
    try {
      const res = await fetch(`/api/camera/listen?t=${Date.now()}`, { credentials: 'same-origin', cache: 'no-store', signal: ac.signal });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `Gagal (${res.status})`);
      }
      setOn(true);
      setBusy(false);
      const reader = res.body.getReader();
      let carry = new Uint8Array(0);
      let next = 0;
      let lvAt = 0;
      const RATE = 16000;
      const MIN_BYTES = 3200; // 100 ms per scheduled chunk
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        const merged = new Uint8Array(carry.length + value.length);
        merged.set(carry);
        merged.set(value, carry.length);
        const usable = merged.length - (merged.length % 2);
        if (usable < MIN_BYTES) {
          carry = merged;
          continue;
        }
        carry = merged.slice(usable);
        const view = new DataView(merged.buffer, merged.byteOffset, usable);
        const n = usable / 2;
        const buf = ctx.createBuffer(1, n, RATE);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
        const now = ctx.currentTime;
        if (next < now + 0.05) next = now + 0.3; // (re)build a small jitter buffer
        if (next - now > 1.5) continue; // too far behind: drop to keep latency low
        const srcNode = ctx.createBufferSource();
        srcNode.buffer = buf;
        srcNode.connect(out);
        srcNode.start(next);
        next += buf.duration;
        const t = performance.now();
        if (t - lvAt > 120) {
          lvAt = t;
          setLevel(meterOf(ch));
        }
      }
      throw new Error('Siaran suara server terputus.');
    } catch (e) {
      if (ac.signal.aborted) return;
      setError(e instanceof Error ? e.message : 'Suara server tidak bisa diputar.');
      stop();
    }
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { on, busy, level, error, start, stop, stream };
}

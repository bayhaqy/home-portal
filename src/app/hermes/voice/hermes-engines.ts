'use client';

// Optional "Hermes" speech engines: the owner's Hermes gateway does the speech-to-text (transcribe) and
// text-to-speech (speak) with the providers configured in Hermes itself — the same relay the browser
// Desktop (webapp.example.com) uses. The browser only talks to the portal (/api/hermes/webapp/audio/*);
// the portal talks to Hermes with server-side credentials.
//
// Privacy / limits: audio is never stored or logged by the portal (it is held in memory only, per
// utterance), utterances are capped (~20 s / ~1 MB), at most 2 transcriptions are queued, TTS merges
// short sentences into one request (max 600 chars). On any failure the wrapper engines in engines.ts
// fall back to the browser engines, so Mode Suara keeps working.
import { Endpointer, rmsFromBytes } from './vad';
import { ht } from '../i18n-helper';
import type { SttEngine, SttError, SttHandlers, TtsEngine, TtsEvents } from './engines';

const API = '/api/hermes/webapp/audio';
const MAX_SEGMENT_MS = 20_000;
const IDLE_SEGMENT_MS = 9_000;
const MAX_BLOB = 1_000_000;

function csrfHeaders(): Record<string, string> {
  return { 'content-type': 'application/json' };
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read'));
    r.readAsDataURL(b);
  });
}

function dataUrlToBlob(u: string): Blob | null {
  const m = /^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/.exec(u);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  } catch {
    return null;
  }
}

export interface EngineAvailability {
  stt: boolean;
  tts: boolean;
  reason?: string;
}
let availCache: { at: number; v: EngineAvailability } | null = null;

/** Cached (60 s) feature detection against the portal; never throws. */
export async function hermesEngineAvailability(force = false): Promise<EngineAvailability> {
  if (!force && availCache && Date.now() - availCache.at < 60_000) return availCache.v;
  let v: EngineAvailability = { stt: false, tts: false, reason: ht('hermes.vo.unreach') };
  try {
    const r = await fetch('/api/hermes/voice/engines', { cache: 'no-store' });
    if (r.ok) {
      const j = (await r.json()) as { stt?: { hermes?: { available?: boolean; reason?: string } }; tts?: { hermes?: { available?: boolean; reason?: string } } };
      v = { stt: !!j.stt?.hermes?.available, tts: !!j.tts?.hermes?.available, reason: j.stt?.hermes?.reason ?? j.tts?.hermes?.reason };
    }
  } catch {
    /* offline */
  }
  availCache = { at: Date.now(), v };
  return v;
}

/** Synchronous view of the last detection; optimistic before the first one (the engines fall back anyway). */
export function hermesAvailableNow(): EngineAvailability {
  return availCache ? availCache.v : { stt: true, tts: true };
}

// ------------------------------------------------------------------------------------------------ STT

/**
 * Records the microphone, cuts utterances with the adaptive VAD (vad.ts) and sends each one to Hermes'
 * transcribe relay. No interim results (Hermes returns the final text per utterance).
 */
export class HermesStt implements SttEngine {
  readonly id = 'hermes' as const;
  active = false;
  private h: SttHandlers | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private segStart = 0;
  private spoke = false;
  private pending = 0;
  private fails = 0;
  private gen = 0;
  private ep = new Endpointer({ silenceMs: 800, minSpeechMs: 160, maxMs: MAX_SEGMENT_MS });

  available(): boolean {
    return typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  start(_lang: string, h: SttHandlers): void {
    this.h = h;
    if (this.active) return;
    this.active = true;
    this.fails = 0;
    const g = ++this.gen;
    void this.open(g);
  }

  stop(): void {
    this.active = false;
    this.gen++;
    this.teardown();
  }

  private fail(kind: SttError) {
    this.active = false;
    this.gen++;
    this.teardown();
    this.h?.onError(kind);
  }

  private async open(g: number) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
      if (g !== this.gen || !this.active) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return this.fail('unsupported');
      const ctx = new AC();
      this.ctx = ctx;
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      this.ep.reset();
      this.beginSegment();
      this.tick = setInterval(() => {
        an.getByteTimeDomainData(buf);
        const now = performance.now();
        const ev = this.ep.update(rmsFromBytes(buf), now);
        if (ev === 'start') this.spoke = true;
        else if (ev === 'end') this.endSegment(true);
        else if (!this.spoke && now - this.segStart > IDLE_SEGMENT_MS) this.endSegment(false);
      }, 40);
    } catch (e) {
      const name = (e as { name?: string }).name;
      this.fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'no-mic' : 'other');
    }
  }

  private beginSegment() {
    if (!this.stream || !this.active) return;
    this.chunks = [];
    this.spoke = false;
    this.segStart = performance.now();
    try {
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
      const rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (e) => {
        if (e.data.size) this.chunks.push(e.data);
      };
      this.rec = rec;
      rec.start();
    } catch {
      this.fail('unsupported');
    }
  }

  private endSegment(send: boolean) {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return;
    const chunks = this.chunks;
    this.chunks = [];
    rec.onstop = () => {
      if (send && this.active) void this.transcribe(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
    };
    try {
      rec.stop();
    } catch {
      /* already stopped */
    }
    this.ep.reset();
    this.beginSegment();
  }

  private async transcribe(blob: Blob) {
    if (blob.size < 1200 || blob.size > MAX_BLOB || this.pending >= 2) return;
    this.pending++;
    const g = this.gen;
    try {
      const data_url = await blobToDataUrl(blob);
      const r = await fetch(`${API}/transcribe`, { method: 'POST', headers: csrfHeaders(), body: JSON.stringify({ data_url }), signal: AbortSignal.timeout(60_000) });
      if (g !== this.gen) return;
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { transcript?: string };
      this.fails = 0;
      const t = (j.transcript ?? '').trim();
      if (t) this.h?.onFinal(t);
    } catch {
      if (g !== this.gen) return;
      if (++this.fails >= 2) this.fail('network');
    } finally {
      this.pending--;
    }
  }

  private teardown() {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    }
    this.chunks = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    const c = this.ctx;
    this.ctx = null;
    if (c) void c.close().catch(() => undefined);
  }
}

/** Tries `primary`; when it reports a hard failure ('network'/'other'), continues with `fallback`. */
export class FallbackStt implements SttEngine {
  readonly id: SttEngine['id'];
  private usingFallback = false;
  private lang = 'id-ID';
  private h: SttHandlers | null = null;
  private primary: SttEngine;
  private fallback: SttEngine;

  constructor(primary: SttEngine, fallback: SttEngine) {
    this.primary = primary;
    this.fallback = fallback;
    this.id = primary.id;
  }

  get active(): boolean {
    return this.usingFallback ? this.fallback.active : this.primary.active;
  }

  available(): boolean {
    return this.primary.available() || this.fallback.available();
  }

  start(lang: string, h: SttHandlers): void {
    this.lang = lang;
    this.h = h;
    if (this.usingFallback || !this.primary.available()) {
      this.usingFallback = true;
      this.fallback.start(lang, h);
      return;
    }
    this.primary.start(lang, {
      ...h,
      onError: (k) => {
        if ((k === 'network' || k === 'other' || k === 'unsupported') && this.fallback.available()) {
          this.usingFallback = true;
          this.primary.stop();
          this.fallback.start(this.lang, this.h ?? h);
        } else h.onError(k);
      },
    });
  }

  stop(): void {
    this.primary.stop();
    this.fallback.stop();
  }
}

// ------------------------------------------------------------------------------------------------ TTS

const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

/**
 * Speaks through Hermes' TTS (provider configured in Hermes). Sentences are fetched ahead while the
 * previous one plays. A failed request hands that text and everything after it to `fallback` (browser).
 */
export class HermesTts implements TtsEngine {
  readonly id = 'hermes' as const;
  private queue: string[] = [];
  private ready: { text: string; url: string | null } | null = null;
  private fetching = false;
  private playing = false;
  private gen = 0;
  private audio: HTMLAudioElement | null = null;
  private ctl: AbortController | null = null;
  private cfg = { lang: 'id-ID', voiceURI: '', rate: 1, pitch: 1 };
  private startedAt = 0;
  private failedOver = false;
  private ev: TtsEvents;
  private fallback: TtsEngine;

  constructor(ev: TtsEvents, fallback: TtsEngine) {
    this.ev = ev;
    this.fallback = fallback;
  }

  get busy(): boolean {
    return this.playing || this.fetching || this.queue.length > 0 || !!this.ready || this.fallback.busy;
  }

  available(): boolean {
    return typeof window !== 'undefined' && typeof Audio !== 'undefined';
  }

  configure(o: { lang: string; voiceURI: string; rate: number; pitch: number }): void {
    this.cfg = o;
    this.fallback.configure(o);
  }

  unlock(): void {
    this.fallback.unlock();
    if (!this.available()) return;
    try {
      if (!this.audio) this.audio = new Audio();
      this.audio.src = SILENT_WAV;
      this.audio.volume = 0;
      void this.audio.play().then(() => {
        if (this.audio) {
          this.audio.pause();
          this.audio.volume = 1;
        }
      }, () => undefined);
    } catch {
      /* ignore */
    }
  }

  enqueue(text: string): void {
    const t = text.trim();
    if (!t) return;
    if (this.failedOver) return this.fallback.enqueue(t);
    this.queue.push(t);
    void this.pump();
  }

  cancel(): void {
    this.gen++;
    this.queue = [];
    this.ctl?.abort();
    this.ctl = null;
    if (this.ready?.url) URL.revokeObjectURL(this.ready.url);
    this.ready = null;
    this.fetching = false;
    this.playing = false;
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.removeAttribute('src');
      } catch {
        /* ignore */
      }
    }
    this.fallback.cancel();
  }

  level(): number {
    if (this.failedOver) return this.fallback.level();
    if (!this.playing) return 0;
    const t = performance.now() - this.startedAt;
    return Math.min(1, 0.22 + 0.3 * (0.5 + 0.5 * Math.sin(t / 90) * Math.sin(t / 211)) + 0.2 * Math.abs(Math.sin(t / 47)));
  }

  private async synth(text: string, g: number): Promise<string | null> {
    const ctl = new AbortController();
    this.ctl = ctl;
    try {
      const r = await fetch(`${API}/speak`, { method: 'POST', headers: csrfHeaders(), body: JSON.stringify({ text }), signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(60_000)]) });
      if (g !== this.gen) return null;
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { data_url?: string };
      const blob = j.data_url ? dataUrlToBlob(j.data_url) : null;
      if (!blob) throw new Error('bad audio');
      return URL.createObjectURL(blob);
    } catch {
      if (g !== this.gen) return null;
      throw new Error('synth');
    }
  }

  /** Merge a few queued sentences into one request (fewer round trips). */
  private take(): string {
    let text = this.queue.shift() ?? '';
    while (this.queue.length && text.length + this.queue[0].length < 600) text += ` ${this.queue.shift()}`;
    return text;
  }

  private async prefetch(g: number) {
    if (this.fetching || this.ready || !this.queue.length || this.failedOver) return;
    this.fetching = true;
    const text = this.take();
    try {
      const url = await this.synth(text, g);
      if (g !== this.gen) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      this.ready = { text, url };
      if (!this.playing) queueMicrotask(() => void this.pump());
    } catch {
      if (g !== this.gen) return;
      this.failOver([text, ...this.queue]);
      this.ready = null;
    } finally {
      if (g === this.gen) this.fetching = false;
    }
  }

  private failOver(texts: string[]) {
    this.failedOver = true;
    this.queue = [];
    for (const t of texts) this.fallback.enqueue(t);
  }

  private async pump() {
    const g = this.gen;
    if (this.playing) return void this.prefetch(g);
    if (!this.ready) await this.prefetch(g);
    if (g !== this.gen || this.failedOver || !this.ready || this.playing) return;
    const { url } = this.ready;
    this.ready = null;
    if (!url) return;
    if (!this.audio) this.audio = new Audio();
    const a = this.audio;
    a.volume = 1;
    a.src = url;
    a.playbackRate = Math.min(1.5, Math.max(0.8, this.cfg.rate));
    this.playing = true;
    this.startedAt = performance.now();
    let done = false;
    const end = () => {
      if (done || g !== this.gen) return;
      done = true;
      URL.revokeObjectURL(url);
      this.playing = false;
      if (this.queue.length || this.ready) void this.pump();
      else if (!this.fetching) this.ev.onIdle();
    };
    a.onended = end;
    a.onerror = end;
    try {
      this.ev.onStart();
      await a.play();
      void this.prefetch(g);
    } catch {
      end();
    }
  }
}

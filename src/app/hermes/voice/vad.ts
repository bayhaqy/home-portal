// Endpointing / voice-activity helpers (pure, no imports; unit-tested).

/** Mic levels are RMS in 0..1 (time-domain, 0 = silence). */

export interface EndpointerOptions {
  /** Absolute minimum level that can count as speech. */
  minLevel?: number;
  /** Speech threshold = max(minLevel, noiseFloor * ratio). */
  ratio?: number;
  /** Silence needed after speech to end the utterance (ms). */
  silenceMs?: number;
  /** Speech must last at least this long to count (ms) — rejects clicks/coughs. */
  minSpeechMs?: number;
  /** Safety cap for one utterance (ms). */
  maxMs?: number;
}

export type EndpointEvent = 'start' | 'end' | null;

/** Adaptive-noise-floor VAD. Feed it (level, nowMs) at ~20-60 Hz. */
export class Endpointer {
  floor = 0.01;
  speaking = false;
  private startedAt = 0;
  private lastLoud = 0;
  private loudSince = 0;
  private readonly o: Required<EndpointerOptions>;

  constructor(o: EndpointerOptions = {}) {
    this.o = { minLevel: o.minLevel ?? 0.035, ratio: o.ratio ?? 3, silenceMs: o.silenceMs ?? 900, minSpeechMs: o.minSpeechMs ?? 200, maxMs: o.maxMs ?? 20000 };
  }

  get threshold(): number {
    return Math.max(this.o.minLevel, this.floor * this.o.ratio);
  }

  update(level: number, now: number): EndpointEvent {
    const loud = level >= this.threshold;
    if (!this.speaking) {
      // track the noise floor only while quiet (slow up, fast down)
      this.floor += (level - this.floor) * (level < this.floor ? 0.2 : 0.02);
      if (loud) {
        if (!this.loudSince) this.loudSince = now;
        if (now - this.loudSince >= this.o.minSpeechMs) {
          this.speaking = true;
          this.startedAt = this.loudSince;
          this.lastLoud = now;
          return 'start';
        }
      } else this.loudSince = 0;
      return null;
    }
    if (loud) this.lastLoud = now;
    if (now - this.lastLoud >= this.o.silenceMs || now - this.startedAt >= this.o.maxMs) {
      this.speaking = false;
      this.loudSince = 0;
      return 'end';
    }
    return null;
  }

  reset(): void {
    this.speaking = false;
    this.loudSince = 0;
    this.lastLoud = 0;
  }
}

/** RMS of a Uint8 time-domain buffer (AnalyserNode.getByteTimeDomainData, 128 = zero). */
export function rmsFromBytes(buf: ArrayLike<number>): number {
  let sum = 0;
  const n = buf.length;
  if (!n) return 0;
  for (let i = 0; i < n; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/** Barge-in level threshold from the 0..100 sensitivity setting (higher sensitivity = lower threshold). */
export function bargeThreshold(sensitivity: number): number {
  const s = Math.min(100, Math.max(0, Number.isFinite(sensitivity) ? sensitivity : 50));
  return 0.22 - (s / 100) * 0.18; // 0.22 (barely) .. 0.04 (very sensitive)
}

/**
 * Silence timeout before auto-sending, adapted to what was said: a trailing connector/comma means the
 * owner is probably mid-thought (wait longer); a finished question/sentence can be sent a bit sooner.
 */
export function silenceTimeoutFor(text: string, baseMs: number): number {
  const base = Math.min(3000, Math.max(400, baseMs || 1000));
  const t = (text || '').trim();
  if (!t) return base;
  if (/(?:,|;|:|\b(?:dan|atau|tapi|terus|lalu|karena|jadi|yang|untuk|dengan|kalau|jika|and|but|so|because|um|eh|hmm)\s*)$/i.test(t)) return Math.min(3200, Math.round(base * 1.6));
  if (/[.!?]$/.test(t)) return Math.max(400, Math.round(base * 0.8));
  if (t.split(/\s+/).length <= 2) return Math.round(base * 1.2);
  return base;
}

/** Interim recognizer text counts as a barge-in (headphones mode) once it has this many words. */
export function isRealSpeech(text: string, minWords = 2): boolean {
  const words = (text || '').trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length >= minWords;
}

'use client';

import { FallbackStt, HermesStt, HermesTts } from './hermes-engines';

// Speech engines behind small interfaces so they are swappable (browser today, optional local later).
//   SttEngine: BrowserStt (SpeechRecognition / webkitSpeechRecognition) | HermesStt (hermes-engines.ts)
//   TtsEngine: BrowserTts (speechSynthesis; sentence queue, voice ranking, Chrome/iOS quirks) | HermesTts
// The optional 'hermes' engines go through the portal to the owner's Hermes gateway (same speech relay as
// webapp.example.com). `pickStt`/`pickTts` always keep the browser engine as the fallback.

export type SttError = 'denied' | 'no-mic' | 'network' | 'unsupported' | 'other';

export interface SttHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onError(kind: SttError): void;
}

export interface SttEngine {
  readonly id: 'browser' | 'hermes';
  available(): boolean;
  start(lang: string, h: SttHandlers): void;
  stop(): void;
  readonly active: boolean;
}

interface RecResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecEvent {
  resultIndex: number;
  results: ArrayLike<RecResult>;
}
interface Rec {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: RecEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type RecCtor = new () => Rec;

function recCtor(): RecCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const isAndroid = () => typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

export class BrowserStt implements SttEngine {
  readonly id = 'browser' as const;
  active = false;
  private rec: Rec | null = null;
  private lang = 'id-ID';
  private h: SttHandlers | null = null;
  private starts: number[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private netFails = 0;

  available(): boolean {
    return recCtor() !== null;
  }

  start(lang: string, h: SttHandlers): void {
    if (this.active) {
      this.lang = lang;
      this.h = h;
      return;
    }
    this.lang = lang;
    this.h = h;
    this.active = true;
    this.netFails = 0;
    this.spawn();
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const r = this.rec;
    this.rec = null;
    if (r) {
      r.onresult = r.onerror = r.onend = null;
      try {
        r.abort();
      } catch {
        /* already stopped */
      }
    }
  }

  private spawn(): void {
    const C = recCtor();
    if (!C || !this.active) return;
    const now = Date.now();
    this.starts = this.starts.filter((t) => now - t < 5000);
    const rapid = this.starts.length >= 6;
    this.starts.push(now);
    const r = new C();
    r.lang = this.lang;
    // Android Chrome repeats text in continuous mode: use short sessions there and restart on end.
    r.continuous = !isAndroid();
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const t = res[0]?.transcript ?? '';
        if (res.isFinal) {
          if (t.trim()) this.h?.onFinal(t.trim());
        } else interim += t;
      }
      if (interim.trim()) this.h?.onInterim(interim.trim());
      this.netFails = 0;
    };
    r.onerror = (e) => {
      const err = e.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.active = false;
        this.h?.onError('denied');
      } else if (err === 'audio-capture') {
        this.active = false;
        this.h?.onError('no-mic');
      } else if (err === 'network') {
        if (++this.netFails >= 4) {
          this.active = false;
          this.h?.onError('network');
        }
      } else if (err === 'language-not-supported') {
        this.active = false;
        this.h?.onError('unsupported');
      }
      // no-speech / aborted: harmless, onend restarts
    };
    r.onend = () => {
      if (this.rec !== r) return;
      this.rec = null;
      if (!this.active) return;
      this.timer = setTimeout(() => this.spawn(), rapid ? 1000 : 120);
    };
    this.rec = r;
    try {
      r.start();
    } catch {
      this.rec = null;
      this.timer = setTimeout(() => this.spawn(), 500);
    }
  }
}

// ----------------------------------------------------------------------------------------------- TTS

export interface TtsEvents {
  onStart(): void;
  onIdle(): void;
  onBoundary?(): void;
}

export interface TtsEngine {
  readonly id: 'browser' | 'hermes';
  available(): boolean;
  configure(o: { lang: string; voiceURI: string; rate: number; pitch: number }): void;
  /** Call from a user gesture (iOS needs this before the first speak). */
  unlock(): void;
  enqueue(text: string): void;
  cancel(): void;
  readonly busy: boolean;
  /** 0..1 pseudo level for the visual (speechSynthesis exposes no audio). */
  level(): number;
}

/** Rank installed voices for `lang`; the exact `uri` always wins. Exported for tests/pickers. */
export function rankVoices(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice[] {
  const prefix = lang.split('-')[0].toLowerCase();
  const score = (v: SpeechSynthesisVoice) => {
    const l = v.lang.replace('_', '-').toLowerCase();
    let s = 0;
    if (l === lang.toLowerCase()) s += 10;
    else if (l.startsWith(prefix)) s += 6;
    else return -1;
    if (/natural|neural|online/i.test(v.name)) s += 4;
    if (/google/i.test(v.name)) s += 2;
    if (!v.localService) s += 1;
    return s;
  };
  return voices
    .map((v) => ({ v, s: score(v) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.v);
}

export class BrowserTts implements TtsEngine {
  readonly id = 'browser' as const;
  private queue: string[] = [];
  private playing = false;
  private gen = 0;
  private cfg = { lang: 'id-ID', voiceURI: '', rate: 1, pitch: 1 };
  private cur: SpeechSynthesisUtterance | null = null; // strong ref: Chrome GCs utterances and drops onend
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private lastBoundary = 0;
  private startedAt = 0;
  private ev: TtsEvents;

  constructor(ev: TtsEvents) {
    this.ev = ev;
  }

  get busy(): boolean {
    return this.playing || this.queue.length > 0;
  }

  available(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  }

  configure(o: { lang: string; voiceURI: string; rate: number; pitch: number }): void {
    this.cfg = o;
  }

  unlock(): void {
    if (!this.available()) return;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      speechSynthesis.speak(u);
    } catch {
      /* ignore */
    }
  }

  enqueue(text: string): void {
    const t = text.trim();
    if (!t || !this.available()) return;
    this.queue.push(t);
    this.pump();
  }

  cancel(): void {
    this.gen++;
    this.queue = [];
    const was = this.playing;
    this.playing = false;
    this.cur = null;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    if (this.available()) {
      try {
        speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    void was;
  }

  level(): number {
    if (!this.playing) return 0;
    const now = performance.now();
    const pulse = Math.max(0, 1 - (now - this.lastBoundary) / 260);
    const wob = 0.5 + 0.5 * Math.sin((now - this.startedAt) / 70) * Math.sin((now - this.startedAt) / 173);
    return Math.min(1, 0.18 + pulse * 0.55 + wob * 0.2);
  }

  private pickVoice(): SpeechSynthesisVoice | null {
    const all = speechSynthesis.getVoices();
    if (this.cfg.voiceURI) {
      const exact = all.find((v) => v.voiceURI === this.cfg.voiceURI);
      if (exact) return exact;
    }
    return rankVoices(all, this.cfg.lang)[0] ?? null;
  }

  private pump(): void {
    if (this.playing) return;
    const text = this.queue.shift();
    if (!text) return;
    const g = this.gen;
    const u = new SpeechSynthesisUtterance(text);
    const v = this.pickVoice();
    if (v) u.voice = v;
    u.lang = v?.lang ?? this.cfg.lang;
    u.rate = this.cfg.rate;
    u.pitch = this.cfg.pitch;
    let ended = false;
    const end = () => {
      if (ended || g !== this.gen) return;
      ended = true;
      if (this.watchdog) clearTimeout(this.watchdog);
      this.watchdog = null;
      this.playing = false;
      this.cur = null;
      if (this.queue.length) this.pump();
      else this.ev.onIdle();
    };
    u.onstart = () => {
      if (g !== this.gen) return;
      this.startedAt = performance.now();
      this.ev.onStart();
    };
    u.onboundary = () => {
      this.lastBoundary = performance.now();
      this.ev.onBoundary?.();
    };
    u.onend = end;
    u.onerror = end;
    this.cur = u;
    this.playing = true;
    this.startedAt = performance.now();
    // Chrome sometimes never fires onend (and silently stalls on long text): bound every chunk.
    const est = (text.length / Math.max(0.5, this.cfg.rate)) * 85 + 4000;
    this.watchdog = setTimeout(() => {
      if (g !== this.gen || ended) return;
      try {
        speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
      end();
    }, est);
    try {
      speechSynthesis.speak(u);
      // iOS/Chrome can leave the synth paused after a cancel()
      if (speechSynthesis.paused) speechSynthesis.resume();
    } catch {
      end();
    }
  }
}

export function pickStt(want: 'browser' | 'hermes', hermesAvailable: boolean): SttEngine {
  const browser = new BrowserStt();
  if (want !== 'hermes' || !hermesAvailable) return browser;
  return new FallbackStt(new HermesStt(), browser);
}

export function pickTts(want: 'browser' | 'hermes', hermesAvailable: boolean, ev: TtsEvents): TtsEngine {
  const browser = new BrowserTts(ev);
  if (want !== 'hermes' || !hermesAvailable) return browser;
  return new HermesTts(ev, browser);
}

/** Installed voices (async on Chrome: resolves on `voiceschanged` or after a short timeout). */
export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return resolve([]);
    const now = speechSynthesis.getVoices();
    if (now.length) return resolve(now);
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      resolve(speechSynthesis.getVoices());
    };
    speechSynthesis.addEventListener('voiceschanged', done);
    setTimeout(done, 1500);
  });
}

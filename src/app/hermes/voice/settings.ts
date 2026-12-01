// Voice settings: pure parse/clamp (unit-tested) + localStorage persistence (try/catch everywhere).

export type SttEngineId = 'browser' | 'hermes';
export type TtsEngineId = 'browser' | 'hermes';
/** chained = STT -> Hermes turn -> TTS (free/default); live = GPT-Live full-duplex model delegating to Hermes (billed). */
export type VoiceEngineMode = 'chained' | 'live';
export type CameraSource = 'device' | 'server';
export type FrameMode = 'every' | 'onDemand';
export type BargeMode = 'off' | 'level' | 'headphones';

export interface VoiceSettings {
  /** Conversation engine. 'live' never auto-starts: it needs an explicit tap (billing). */
  engine: VoiceEngineMode;
  sttEngine: SttEngineId;
  ttsEngine: TtsEngineId;
  lang: string;
  voiceURI: string;
  rate: number;
  pitch: number;
  /** Silence after the last word before the turn is sent (ms). */
  silenceMs: number;
  bargeMode: BargeMode;
  /** 0..100 */
  bargeSensitivity: number;
  speakTools: boolean;
  cameraSource: CameraSource;
  facing: 'user' | 'environment';
  frameMode: FrameMode;
  /** Show captions of both sides. */
  captions: boolean;
}

export const DEFAULT_SETTINGS: VoiceSettings = {
  engine: 'chained',
  sttEngine: 'browser',
  ttsEngine: 'browser',
  lang: 'id-ID',
  voiceURI: '',
  rate: 1.05,
  pitch: 1,
  silenceMs: 1000,
  bargeMode: 'level',
  bargeSensitivity: 50,
  speakTools: true,
  cameraSource: 'device',
  facing: 'user',
  frameMode: 'every',
  captions: true,
};

export const LANGS: { value: string; label: string }[] = [
  { value: 'id-ID', label: 'Indonesia' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'ms-MY', label: 'Melayu' },
  { value: 'jv-ID', label: 'Jawa' },
  { value: 'su-ID', label: 'Sunda' },
];

const num = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const pick = <T extends string>(v: unknown, all: readonly T[], d: T): T => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** Never throws; unknown / invalid fields fall back to defaults. */
export function parseSettings(raw: unknown): VoiceSettings {
  let o: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object') o = p as Record<string, unknown>;
    } catch {
      /* defaults */
    }
  } else if (raw && typeof raw === 'object') o = raw as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const lang = typeof o.lang === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(o.lang) ? o.lang : d.lang;
  return {
    engine: pick(o.engine, ['chained', 'live'], d.engine),
    sttEngine: pick(o.sttEngine, ['browser', 'hermes'], d.sttEngine),
    ttsEngine: pick(o.ttsEngine, ['browser', 'hermes'], d.ttsEngine),
    lang,
    voiceURI: typeof o.voiceURI === 'string' ? o.voiceURI.slice(0, 300) : d.voiceURI,
    rate: num(o.rate, 0.6, 1.6, d.rate),
    pitch: num(o.pitch, 0.5, 1.5, d.pitch),
    silenceMs: Math.round(num(o.silenceMs, 500, 3000, d.silenceMs)),
    bargeMode: pick(o.bargeMode, ['off', 'level', 'headphones'], d.bargeMode),
    bargeSensitivity: Math.round(num(o.bargeSensitivity, 0, 100, d.bargeSensitivity)),
    speakTools: bool(o.speakTools, d.speakTools),
    cameraSource: pick(o.cameraSource, ['device', 'server'], d.cameraSource),
    facing: pick(o.facing, ['user', 'environment'], d.facing),
    frameMode: pick(o.frameMode, ['every', 'onDemand'], d.frameMode),
    captions: bool(o.captions, d.captions),
  };
}

const KEY = 'hermes.voice.settings.v1';

export function loadSettings(): VoiceSettings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: VoiceSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode / blocked: settings just don't persist */
  }
}

// GPT-Live ("Mode Live") protocol helpers — pure, import-free, unit-tested (server/tests/voice-live.test.js).
//
// Wire contract (OpenAI Live API, WebRTC; same one Hermes' own voice-live mode uses, tools/voice_live.py):
//   * data channel label "oai-events"; JSON events both ways.
//   * server -> client: session.started, session.input_transcript.delta {delta}, session.output_transcript.delta
//     {delta}, session.delegation.created {delegation:{id,target:"client"}} (NO request text: the request is what the
//     input transcript said), session.usage.updated {usage:{seconds}}, session.closed {usage:{seconds},reason},
//     session.*.appended (acks), error {error:{type,code,message,client_event_id}}.
//   * client -> server: session.commentary.append {delegation_id, content (<= 500 tokens)} = "say this result aloud",
//     session.thinking.append {delegation_id, content} = quiet context, session.close.

export const LIVE_CHANNEL = 'oai-events';
export const LIVE_PRICE_PER_MIN_USD = 0.05;
/** Hard session cap; at LIVE_WARN_BEFORE_MS before it the owner must confirm to continue (+ another cap). */
export const LIVE_MAX_MS = 15 * 60_000;
export const LIVE_WARN_BEFORE_MS = 30_000;
/** No speech from either side for this long -> auto stop (warned LIVE_IDLE_WARN_MS earlier). */
export const LIVE_IDLE_MS = 120_000;
export const LIVE_IDLE_WARN_MS = 30_000;
/** Plain-text commentary per append; 500 tokens ~ 2000 chars, stay well below. */
export const LIVE_COMMENTARY_MAX_CHARS = 1200;

// ---------------------------------------------------------------------------------------------- events in
export type LiveAction =
  | { kind: 'started'; sessionId: string }
  | { kind: 'inputDelta'; text: string }
  | { kind: 'outputDelta'; text: string }
  | { kind: 'delegation'; id: string }
  | { kind: 'usage'; seconds: number }
  | { kind: 'closed'; seconds: number; reason: string }
  | { kind: 'error'; code: string; message: string }
  | { kind: 'ignore' };

const IGNORE: LiveAction = { kind: 'ignore' };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const secs = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Parses one data-channel message (string or object). Never throws; unknown events are `ignore`. */
export function mapLiveEvent(raw: unknown): LiveAction {
  let e: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 200_000) return IGNORE;
    try {
      e = JSON.parse(raw);
    } catch {
      return IGNORE;
    }
  }
  if (!isObj(e) || typeof e.type !== 'string') return IGNORE;
  switch (e.type) {
    case 'session.started': {
      const s = isObj(e.session) && typeof e.session.id === 'string' ? e.session.id : '';
      return { kind: 'started', sessionId: s.slice(0, 128) };
    }
    case 'session.input_transcript.delta':
      return typeof e.delta === 'string' && e.delta ? { kind: 'inputDelta', text: e.delta } : IGNORE;
    case 'session.output_transcript.delta':
      return typeof e.delta === 'string' && e.delta ? { kind: 'outputDelta', text: e.delta } : IGNORE;
    case 'session.delegation.created': {
      const d = isObj(e.delegation) ? e.delegation : null;
      if (!d || (d.target !== undefined && d.target !== 'client') || typeof d.id !== 'string' || !d.id) return IGNORE;
      return { kind: 'delegation', id: d.id.slice(0, 128) };
    }
    case 'session.usage.updated':
      return isObj(e.usage) ? { kind: 'usage', seconds: secs(e.usage.seconds) } : IGNORE;
    case 'session.closed':
      return { kind: 'closed', seconds: isObj(e.usage) ? secs(e.usage.seconds) : 0, reason: typeof e.reason === 'string' ? e.reason.slice(0, 80) : '' };
    case 'error': {
      const er = isObj(e.error) ? e.error : {};
      return { kind: 'error', code: typeof er.code === 'string' ? er.code.slice(0, 80) : typeof er.type === 'string' ? er.type.slice(0, 80) : 'error', message: typeof er.message === 'string' ? er.message.slice(0, 300) : '' };
    }
    default:
      return IGNORE;
  }
}

// ---------------------------------------------------------------------------------------------- events out
export function commentaryEvent(delegationId: string, content: string, eventId?: string): string {
  return JSON.stringify({ type: 'session.commentary.append', ...(eventId ? { event_id: eventId } : {}), delegation_id: delegationId, content });
}
export function thinkingEvent(delegationId: string, content: string, eventId?: string): string {
  return JSON.stringify({ type: 'session.thinking.append', ...(eventId ? { event_id: eventId } : {}), delegation_id: delegationId, content });
}
export function closeEvent(): string {
  return JSON.stringify({ type: 'session.close' });
}

/** Splits text for commentary appends: whole sentences, each <= max chars (hard-split on spaces when needed). */
export function splitCommentary(text: string, max = LIVE_COMMENTARY_MAX_CHARS): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const out: string[] = [];
  let cur = '';
  const push = (piece: string) => {
    if (cur && cur.length + 1 + piece.length > max) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur} ${piece}` : piece;
  };
  for (const sentence of clean.match(/[^.!?…]+[.!?…]*\s*/g) ?? [clean]) {
    let s = sentence.trim();
    while (s.length > max) {
      let cut = s.lastIndexOf(' ', max);
      if (cut < max * 0.5) cut = max;
      push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if (s) push(s);
  }
  if (cur) out.push(cur);
  return out;
}

// ---------------------------------------------------------------------------------------------- transcript -> request
/**
 * Collects the owner's input-transcript deltas. A delegation carries no text, so the request is what was heard since
 * the previous delegation. Also keeps a short rolling spoken history (both sides) used as turn context.
 */
export class LiveTranscript {
  private cur = '';
  private lastRole: 'user' | 'assistant' | '' = '';
  private history: { role: 'user' | 'assistant'; text: string }[] = [];
  private assistantCur = '';

  pushInput(delta: string): string {
    if (this.lastRole === 'assistant') {
      // a new owner turn starts after Hermes spoke: bank what was said before (unconsumed small talk) and reset
      this.commitUser();
      this.cur = '';
      this.flushAssistant();
    }
    this.cur += delta;
    this.lastRole = 'user';
    return this.current();
  }
  pushOutput(delta: string): string {
    // NB: the delegation event may arrive after the spoken acknowledgement began, so `cur` stays until taken
    this.assistantCur += delta;
    this.lastRole = 'assistant';
    return this.assistantText();
  }
  current(): string {
    return this.cur.replace(/\s+/g, ' ').trim();
  }
  assistantText(): string {
    return this.assistantCur.replace(/\s+/g, ' ').trim();
  }
  private commitUser() {
    const t = this.current();
    if (t) this.history.push({ role: 'user', text: t });
    this.trim();
  }
  private flushAssistant() {
    const t = this.assistantText();
    if (t) this.history.push({ role: 'assistant', text: t });
    this.assistantCur = '';
    this.trim();
  }
  private trim() {
    while (this.history.length > 8) this.history.shift();
  }
  /** The owner's request for a delegation: text heard since the last one (cleared). Empty when nothing was heard. */
  takeRequest(): string {
    const t = this.current();
    if (t) this.history.push({ role: 'user', text: t });
    this.cur = '';
    this.trim();
    return t;
  }
  /** Recent spoken exchange, newest last, for the model input only (never stored in the chat). */
  context(maxChars = 1500): string {
    const lines = this.history.map((h) => `${h.role === 'user' ? 'Pemilik' : 'Hermes'}: ${h.text}`);
    let s = lines.join('\n');
    if (s.length > maxChars) s = s.slice(s.length - maxChars);
    return s;
  }
}

// ---------------------------------------------------------------------------------------------- time & cost
export function liveCostUsd(seconds: number): number {
  return Math.round((Math.max(0, seconds) / 60) * LIVE_PRICE_PER_MIN_USD * 10000) / 10000;
}
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
export function formatUsd(v: number): string {
  return `$${v.toFixed(2).replace('.', ',')}`;
}

export interface LimitInput {
  elapsedMs: number;
  /** ms since speech from either side (or the session start). */
  idleMs: number;
  /** Absolute elapsed time of the cap currently in force (starts at LIVE_MAX_MS, +LIVE_MAX_MS per confirmation). */
  capMs: number;
}
export type LimitVerdict = 'ok' | 'confirm' | 'idleWarn' | 'stopMax' | 'stopIdle';

/** Pure policy for the 1 s ticker: when to ask, warn or stop. */
export function limitVerdict(i: LimitInput): LimitVerdict {
  if (i.elapsedMs >= i.capMs) return 'stopMax';
  if (i.idleMs >= LIVE_IDLE_MS) return 'stopIdle';
  if (i.elapsedMs >= i.capMs - LIVE_WARN_BEFORE_MS) return 'confirm';
  if (i.idleMs >= LIVE_IDLE_MS - LIVE_IDLE_WARN_MS) return 'idleWarn';
  return 'ok';
}

// ---------------------------------------------------------------------------------------------- errors (Indonesian)
export function liveErrorMessage(status: number, serverMessage?: string): string {
  const m = (serverMessage || '').toLowerCase();
  if (status === 401 || status === 403) return 'Sesi login berakhir atau tidak diizinkan. Muat ulang halaman.';
  if (status === 429) return 'Terlalu sering memulai Mode Live. Tunggu beberapa menit lalu coba lagi.';
  if (status === 503 || m.includes('api key') || m.includes('openai')) {
    return 'Mode Live belum aktif: kunci OpenAI belum diatur di Hermes. Tambahkan OPENAI_API_KEY di Hermes (lihat docs/id/GUIDE.id.md, bagian Mode Live), lalu coba lagi.';
  }
  if (status === 502 || status === 504) return 'Layanan GPT-Live atau Hermes sedang tidak dapat dihubungi. Coba lagi sebentar atau pakai mode Bertahap.';
  if (status === 400) return 'Permintaan Mode Live ditolak. Muat ulang halaman lalu coba lagi.';
  return 'Mode Live gagal dimulai. Coba lagi atau pakai mode Bertahap.';
}

export const LIVE_NOT_ACTIVE_HELP =
  'Untuk mengaktifkan: tambahkan kunci OpenAI (OPENAI_API_KEY, atau VOICE_TOOLS_OPENAI_KEY) di Hermes — file %LOCALAPPDATA%\\hermes\\.env, atau perintah "hermes auth add openai-api", atau voice.gpt_live.api_key di config.yaml — lalu muat ulang dasbor Hermes bila perlu. Biaya sekitar $0,05 per menit sesi, ditagihkan ke kunci itu.';

export interface LiveStatusInfo {
  available: boolean;
  reason?: string | null;
  model?: string | null;
  voice?: string | null;
}

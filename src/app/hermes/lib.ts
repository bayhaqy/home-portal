// Shared types + pure helpers for the Hermes chat UI (client-side only).
import { ht } from './i18n-helper';

export interface Session {
  id: string;
  source?: string;
  title?: string | null;
  preview?: string | null;
  model?: string | null;
  last_active?: number | null;
  started_at?: number | null;
  message_count?: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
}

export interface RawToolCall {
  id?: string;
  call_id?: string;
  function?: { name?: string; arguments?: string };
}

export interface RawMessage {
  id?: number;
  role?: string;
  content?: unknown;
  tool_call_id?: string | null;
  tool_calls?: RawToolCall[] | null;
  tool_name?: string | null;
  timestamp?: number | null;
  finish_reason?: string | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
}

export interface Usage {
  input?: number;
  output?: number;
  reasoning?: number;
  costUsd?: number;
}

export type ToolItem = {
  kind: 'tool';
  key: string;
  name: string;
  args: string;
  status: 'running' | 'done' | 'failed';
  result?: string;
  /** Images returned inside the tool message (data: URLs), e.g. computer_use screenshots. */
  images?: string[];
  startedAt?: number; // ms
  endedAt?: number; // ms
};

export type ThinkingItem = { kind: 'thinking'; key: string; text: string; streaming?: boolean };

export type Item =
  | { kind: 'user'; key: string; text: string; images?: string[]; files?: string[]; ts?: number }
  | {
      kind: 'assistant';
      key: string;
      text: string;
      streaming?: boolean;
      ts?: number; // seconds
      model?: string;
      usage?: Usage;
      /** wall-clock duration of the run that produced this answer (ms) */
      durationMs?: number;
    }
  | ToolItem
  | ThinkingItem
  | {
      kind: 'approval';
      key: string;
      runId: string;
      requestId?: string;
      command?: string;
      description?: string;
      choices: string[];
      answered?: string;
    }
  | {
      kind: 'clarify';
      key: string;
      runId: string;
      requestId: string;
      question: string;
      choices?: string[];
      answered?: string;
    }
  | { kind: 'notice'; key: string; text: string; tone: 'error' | 'info' };

let keySeq = 0;
export const nk = () => `k${Date.now().toString(36)}${(keySeq++).toString(36)}`;

export function contentText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => {
        if (typeof p === 'string') return p;
        if (p && typeof p === 'object') {
          const o = p as Record<string, unknown>;
          if (typeof o.text === 'string') return o.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/** Image URLs (data:/https:) inside an OpenAI-style content array. */
export function contentImages(c: unknown): string[] {
  if (!Array.isArray(c)) return [];
  const out: string[] = [];
  for (const p of c) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    let url: unknown = null;
    if (o.type === 'image_url') {
      const iu = o.image_url;
      url = typeof iu === 'string' ? iu : iu && typeof iu === 'object' ? (iu as { url?: unknown }).url : null;
    } else if (o.type === 'input_image') {
      url = o.image_url;
    }
    if (typeof url === 'string' && (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url) || /^https:\/\//i.test(url))) {
      out.push(url);
    }
  }
  return out;
}

/** Kept large enough for write_file/patch bodies so the diff view can parse them. */
export const MAX_ARGS = 60_000;
export const MAX_RESULT = 60_000;

/** Heuristic used for transcript rows (no explicit status there). */
export function looksFailed(res: string): boolean {
  const head = res.slice(0, 600);
  if (/"success"\s*:\s*false/.test(head)) return true;
  return /"error"\s*:\s*"[^"]/.test(head) && !/"error"\s*:\s*null/.test(head) && !/"success"\s*:\s*true/.test(head);
}

export function summarizeArgs(args: unknown, preview?: unknown): string {
  let s = '';
  if (typeof args === 'string') s = args;
  else if (args && typeof args === 'object') {
    try {
      s = JSON.stringify(args);
    } catch {
      s = '';
    }
  }
  if ((!s || s === '{}') && typeof preview === 'string') s = preview;
  return s.slice(0, MAX_ARGS);
}

/** Pretty-print JSON text when possible (bounded). */
export function prettyMaybeJson(s: string, max = 6000): string {
  const t = s.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2).slice(0, max);
    } catch {
      /* not JSON */
    }
  }
  return s.slice(0, max);
}

export function historyToItems(rows: RawMessage[], sessionModel?: string | null): Item[] {
  const items: Item[] = [];
  const toolByCall = new Map<string, ToolItem>();
  const sorted = [...rows].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  for (const m of sorted) {
    const ts = typeof m.timestamp === 'number' ? m.timestamp : undefined;
    if (m.role === 'user') {
      const t = contentText(m.content);
      const imgs = contentImages(m.content);
      if (t.trim() || imgs.length) items.push({ kind: 'user', key: `h${m.id}`, text: t, images: imgs.length ? imgs : undefined, ts });
    } else if (m.role === 'assistant') {
      const reasoning = (typeof m.reasoning === 'string' && m.reasoning) || (typeof m.reasoning_content === 'string' && m.reasoning_content) || '';
      if (reasoning.trim()) items.push({ kind: 'thinking', key: `h${m.id}-r`, text: reasoning });
      const t = contentText(m.content);
      if (t.trim()) {
        items.push({ kind: 'assistant', key: `h${m.id}`, text: t, ts, model: sessionModel ?? undefined });
      }
      for (const tc of m.tool_calls ?? []) {
        const it: ToolItem = {
          kind: 'tool',
          key: `h${m.id}-${tc.id ?? tc.call_id ?? nk()}`,
          name: tc.function?.name ?? 'tool',
          args: summarizeArgs(tc.function?.arguments),
          status: 'done',
          startedAt: ts ? ts * 1000 : undefined,
        };
        items.push(it);
        const cid = tc.id ?? tc.call_id;
        if (cid) toolByCall.set(cid, it);
      }
    } else if (m.role === 'tool') {
      const it = m.tool_call_id ? toolByCall.get(m.tool_call_id) : undefined;
      if (it) {
        const res = contentText(m.content);
        it.result = res.slice(0, MAX_RESULT);
        const imgs = contentImages(m.content);
        if (imgs.length) it.images = imgs;
        if (ts) it.endedAt = ts * 1000;
        if (looksFailed(res)) it.status = 'failed';
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------- time
const TZ = 'Asia/Jakarta';

function dayKey(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: TZ });
}

export function relTime(tsSec?: number | null): string {
  if (!tsSec) return '';
  const d = new Date(tsSec * 1000);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 45) return ht('hermes.rel.now');
  if (diff < 3600) return ht('hermes.rel.min', { n: Math.max(1, Math.floor(diff / 60)) });
  if (diff < 86400) return ht('hermes.rel.hour', { n: Math.floor(diff / 3600) });
  if (diff < 7 * 86400) return ht('hermes.rel.day', { n: Math.floor(diff / 86400) });
  return d.toLocaleDateString(ht('hermes.loc'), { day: 'numeric', month: 'short', timeZone: TZ });
}

export function absTime(tsSec?: number | null): string {
  if (!tsSec) return '';
  return new Date(tsSec * 1000).toLocaleString(ht('hermes.loc'), {
    timeZone: TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export type GroupLabel = 'Hari ini' | 'Kemarin' | '7 hari terakhir' | 'Lebih lama';

export function groupSessions(list: Session[]): { label: GroupLabel; sessions: Session[] }[] {
  const now = new Date();
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getTime() - 86400_000));
  const groups: Record<GroupLabel, Session[]> = { 'Hari ini': [], Kemarin: [], '7 hari terakhir': [], 'Lebih lama': [] };
  for (const s of list) {
    const ts = s.last_active ?? s.started_at ?? 0;
    const d = new Date(ts * 1000);
    const k = dayKey(d);
    if (k === today) groups['Hari ini'].push(s);
    else if (k === yesterday) groups.Kemarin.push(s);
    else if (now.getTime() - d.getTime() < 7 * 86400_000) groups['7 hari terakhir'].push(s);
    else groups['Lebih lama'].push(s);
  }
  return (Object.keys(groups) as GroupLabel[]).filter((g) => groups[g].length).map((g) => ({ label: g, sessions: groups[g] }));
}

export function fmtDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} md`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} dtk`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}d`;
}

export function fmtTokens(n?: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} jt`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)} rb`;
  return String(n);
}

/** "openrouter::vendor/model-x" or "tencent/hy4-flash:free" -> short label. */
export function shortModel(m?: string | null): string {
  if (!m) return '';
  const s = m.includes('::') ? m.split('::').pop() ?? m : m;
  return s.length > 40 ? `${s.slice(0, 38)}…` : s;
}

// ---------------------------------------------------------------- tools
export type ToolFamily =
  | 'browser'
  | 'vault'
  | 'terminal'
  | 'file'
  | 'screen'
  | 'vision'
  | 'image'
  | 'audio'
  | 'web'
  | 'memory'
  | 'delegate'
  | 'todo'
  | 'clarify'
  | 'code'
  | 'other';

export function toolFamily(name: string): ToolFamily {
  const n = name.toLowerCase();
  if (n === 'browser_vault') return 'vault';
  if (n.startsWith('browser')) return 'browser';
  if (/^(image_generate|image_gen|generate_image|video_generate)/.test(n)) return 'image';
  if (/^(text_to_speech|tts)/.test(n)) return 'audio';
  if (/^todo/.test(n)) return 'todo';
  if (n === 'clarify') return 'clarify';
  if (/^(computer|desktop|screen)/.test(n)) return 'screen';
  if (/^(vision|image)/.test(n)) return 'vision';
  if (/^(terminal|shell|process|bash|powershell|run_command)/.test(n)) return 'terminal';
  if (/^(read_file|write_file|patch|file|search_files|list_dir|edit)/.test(n)) return 'file';
  if (/^(web|search|fetch|http)/.test(n)) return 'web';
  if (/^(memory|session_search|skill)/.test(n)) return 'memory';
  if (/^(delegate|agent|a2a)/.test(n)) return 'delegate';
  if (/^(execute_code|code)/.test(n)) return 'code';
  return 'other';
}

/** Tools acting on the real screen: show "Layar PC" in the panel. */
export function isScreenTool(name: string): boolean {
  return /^(computer|desktop|screen)/i.test(name);
}

/** Parse JSON text into an object (null when it is not a JSON object/array). */
export function tryJson(s: string | undefined | null): unknown {
  if (!s) return null;
  const t = s.trim();
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) return null;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return null;
  }
}

export function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Fill live tool cards with the results carried by `run.completed.messages`
 * (the session SSE sends tool.completed without the result). Matches calls
 * of the current turn in order, by tool name.
 */
export function mergeTurnMessages(items: Item[], messages: unknown): Item[] {
  if (!Array.isArray(messages) || messages.length === 0) return items;
  const calls: { name: string; args: string; id?: string; result?: string; images?: string[] }[] = [];
  const byId = new Map<string, (typeof calls)[number]>();
  for (const raw of messages as RawMessage[]) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.role === 'assistant') {
      for (const tc of raw.tool_calls ?? []) {
        const c = { name: tc.function?.name ?? 'tool', args: summarizeArgs(tc.function?.arguments), id: tc.id ?? tc.call_id };
        calls.push(c);
        if (c.id) byId.set(c.id, c);
      }
    } else if (raw.role === 'tool' && raw.tool_call_id) {
      const c = byId.get(raw.tool_call_id);
      if (c) {
        c.result = contentText(raw.content).slice(0, MAX_RESULT);
        const imgs = contentImages(raw.content);
        if (imgs.length) c.images = imgs;
      }
    }
  }
  if (!calls.length) return items;
  let lastUser = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.kind === 'user') {
      lastUser = i;
      break;
    }
  }
  const next = [...items];
  let ptr = 0;
  for (let i = lastUser + 1; i < next.length; i++) {
    const it = next[i];
    if (!it || it.kind !== 'tool') continue;
    let j = ptr;
    while (j < calls.length && calls[j]?.name !== it.name) j++;
    const c = calls[j];
    if (!c) continue;
    ptr = j + 1;
    const upd: ToolItem = { ...it };
    if (c.result !== undefined && !upd.result) upd.result = c.result;
    if (c.images && !upd.images) upd.images = c.images;
    if ((!upd.args || upd.args.length < c.args.length) && c.args) upd.args = c.args;
    if (upd.status === 'done' && c.result && looksFailed(c.result)) upd.status = 'failed';
    next[i] = upd;
  }
  return next;
}

// Pure: merge durable history with live run overlays without duplicates.
import type { Item } from './lib';
import type { RunView } from './run-state';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

type UserItem = Extract<Item, { kind: 'user' }>;

function matchesUser(it: Item, v: RunView): boolean {
  if (it.kind !== 'user') return false;
  const a = norm(it.text);
  const b = norm(v.userText);
  if (!a || a !== b) return false;
  // Same wording sent earlier in the session must not match: history timestamps are seconds (server clock).
  if (typeof it.ts === 'number' && it.ts * 1000 < v.startedAt - 15_000) return false;
  return true;
}

/** Index of the history user item that belongs to this run (or -1). */
export function findRunUser(history: Item[], v: RunView): number {
  if (!v.userText.trim()) return -1;
  for (let i = history.length - 1; i >= 0; i--) if (matchesUser(history[i] as Item, v)) return i;
  return -1;
}

/** True when durable history already contains the finished run (user message followed by an answer). */
export function runInHistory(history: Item[], v: RunView): boolean {
  const i = findRunUser(history, v);
  if (i < 0) return false;
  return history.slice(i + 1).some((x) => x.kind === 'assistant');
}

function userItem(v: RunView): UserItem | null {
  const text = v.userDisplay;
  if (!text.trim() && !v.userImages?.length && !v.userFiles?.length) return null;
  return { kind: 'user', key: `u-${v.runId}`, text, images: v.userImages, files: v.userFiles, ts: v.startedAt / 1000 };
}

export interface Footer {
  runId: string;
  userText: string;
  startedAt: number;
  model?: string;
  durationMs?: number;
  usage?: { input?: number; output?: number; costUsd?: number };
}

export function footerOf(v: RunView): Footer | null {
  if (v.status !== 'completed') return null;
  return {
    runId: v.runId,
    userText: v.userText,
    startedAt: v.startedAt,
    model: v.model,
    durationMs: v.endedAt ? Math.max(0, v.endedAt - v.startedAt) : undefined,
    usage: v.usage ? { input: v.usage.inputTokens, output: v.usage.outputTokens, costUsd: v.usage.costUsd } : undefined,
  };
}

function applyFooters(items: Item[], footers: Footer[]): Item[] {
  if (!footers.length) return items;
  let out = items;
  for (const f of footers) {
    const probe = { userText: f.userText, startedAt: f.startedAt } as RunView;
    const ui = findRunUser(out, probe);
    if (ui < 0) continue;
    let end = out.length;
    for (let i = ui + 1; i < out.length; i++) if (out[i]?.kind === 'user') { end = i; break; }
    for (let i = end - 1; i > ui; i--) {
      const it = out[i];
      if (it && it.kind === 'assistant') {
        if (out === items) out = items.slice();
        out[i] = { ...it, model: f.model ?? it.model, durationMs: f.durationMs ?? it.durationMs, usage: f.usage ? { ...it.usage, ...f.usage } : it.usage };
        break;
      }
    }
  }
  return out;
}

/**
 * history  — durable transcript for the open session
 * views    — live/finished-but-unconfirmed runs of the session (sorted by startedAt)
 * retired  — run ids whose answer is confirmed in history (overlay dropped)
 */
export function composeItems(history: Item[], views: RunView[], retired: ReadonlySet<string>, footers: Footer[]): Item[] {
  const shown = views.filter((v) => !retired.has(v.runId) && v.status !== 'queued');
  if (!shown.length) return applyFooters(history, footers);
  // Each overlay replaces its own turn in history (user message .. next user message), in place.
  const at = new Map<number, RunView>();
  const tail: RunView[] = [];
  for (const v of shown) {
    const i = findRunUser(history, v);
    if (i >= 0 && !at.has(i)) at.set(i, v);
    else tail.push(v);
  }
  const out: Item[] = [];
  const emit = (v: RunView) => {
    const u = userItem(v);
    if (u) out.push(u);
    for (const it of v.items) out.push(it);
  };
  for (let i = 0; i < history.length; i++) {
    const v = at.get(i);
    if (v) {
      emit(v);
      i++;
      while (i < history.length && history[i]?.kind !== 'user') i++;
      i--;
      continue;
    }
    out.push(history[i] as Item);
  }
  for (const v of tail) emit(v);
  return applyFooters(out, footers);
}

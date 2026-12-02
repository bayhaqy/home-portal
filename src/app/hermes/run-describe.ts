// Plain-Indonesian descriptions of what a run is doing (pure helpers).
import { isActive, isTerminal, type RunStatus } from '@/lib/hermes-run-types';
import { asObj, toolFamily, tryJson, type ToolItem } from './lib';
import type { RunView } from './run-state';
import { ht } from './i18n-helper';

export const IDLE_WARN_MS = 120_000;

function argObj(item: Pick<ToolItem, 'args'>): Record<string, unknown> {
  return asObj(tryJson(item.args)) ?? {};
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function hostName(u: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '');
  } catch {
    return u.slice(0, 40);
  }
}

function baseName(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
}

/** Short action phrase for a tool call, e.g. "Membuka canva.com…". */
export function toolAction(name: string, argsText: string): string {
  const n = name.toLowerCase();
  const a = argObj({ args: argsText });
  // Live tool.started has no args: args may just be the preview text.
  const url = str(a.url) || str(a.href) || (/https?:\/\/[^\s"']+/.exec(argsText)?.[0] ?? '');
  if (n === 'browser_navigate' || n === 'browser_open' || (n.startsWith('browser') && /navigate|open|goto/.test(n))) return url ? ht('hermes.rd.open_host', { host: hostName(url) }) : ht('hermes.rd.open_web');
  if (/^browser_(click|press|tap)/.test(n)) return ht('hermes.rd.click');
  if (/^browser_(type|fill|input)/.test(n)) return ht('hermes.rd.fill');
  if (/^browser_(snapshot|screenshot|vision)/.test(n)) return ht('hermes.rd.look');
  if (n === 'browser_vault') return ht('hermes.rd.cred');
  if (n.startsWith('browser')) return ht('hermes.rd.browser');
  switch (toolFamily(name)) {
    case 'terminal':
      return ht('hermes.rd.cmd');
    case 'file': {
      const p = str(a.path) || str(a.file_path) || str(a.file);
      if (/^(write|patch|edit)/.test(n)) return p ? ht('hermes.rd.write_f', { f: baseName(p) }) : ht('hermes.rd.write');
      if (/^(search|list)/.test(n)) return ht('hermes.rd.search_files');
      return p ? ht('hermes.rd.read_f', { f: baseName(p) }) : ht('hermes.rd.read');
    }
    case 'web': {
      const q = str(a.query) || str(a.q);
      if (/extract|fetch|http/.test(n) && (url || Array.isArray(a.urls))) return ht('hermes.rd.read_f', { f: hostName(url || str((a.urls as unknown[])[0])) });
      return q ? ht('hermes.rd.search_q', { q: q.slice(0, 40) }) : ht('hermes.rd.search_web');
    }
    case 'screen':
      return ht('hermes.rd.screen');
    case 'vision':
      return ht('hermes.rd.vision');
    case 'image':
      return ht('hermes.rd.image');
    case 'audio':
      return ht('hermes.rd.audio');
    case 'memory':
      return ht('hermes.rd.memory');
    case 'delegate':
      return ht('hermes.rd.sub');
    case 'todo':
      return ht('hermes.rd.plan');
    case 'code':
      return ht('hermes.rd.code');
    case 'clarify':
      return ht('hermes.rd.clarify');
    case 'vault':
      return ht('hermes.rd.cred');
    default:
      return `Memakai alat ${name}…`;
  }
}

/** What the run is doing right now (status row text). */
export function describeAction(v: RunView): string {
  switch (v.status) {
    case 'queued':
      return v.queuedPosition && v.queuedPosition > 1 ? ht('hermes.rd.queued_n', { n: v.queuedPosition }) : ht('hermes.rd.queued');
    case 'waiting_approval':
      return ht('hermes.rd.wait_appr');
    case 'waiting_input':
      return ht('hermes.rd.need_input');
    case 'stopping':
      return ht('hermes.rd.stopping_dots');
    case 'completed':
      return ht('hermes.rd.done');
    case 'failed':
      return ht('hermes.rd.failed');
    case 'cancelled':
    case 'interrupted':
      return ht('hermes.rd.stopped');
    default:
      break;
  }
  for (let i = v.items.length - 1; i >= 0; i--) {
    const it = v.items[i];
    if (!it) continue;
    if (it.kind === 'tool' && it.status === 'running') return toolAction(it.name, it.args);
    if (it.kind === 'assistant' && it.streaming) return ht('hermes.rd.writing_answer');
    if (it.kind === 'thinking' && it.streaming) return 'Berpikir…';
    break;
  }
  const lastTool = [...v.items].reverse().find((i): i is ToolItem => i.kind === 'tool');
  if (lastTool) return ht('hermes.rd.processing');
  return v.items.length ? ht('hermes.rd.working') : ht('hermes.rd.starting');
}

export type Tone = 'busy' | 'warn' | 'ok' | 'bad' | 'idle';

export function statusTone(s: RunStatus): Tone {
  if (s === 'waiting_approval' || s === 'waiting_input') return 'warn';
  if (s === 'failed') return 'bad';
  if (s === 'completed') return 'ok';
  if (s === 'cancelled' || s === 'interrupted') return 'idle';
  if (s === 'queued' || s === 'stopping') return 'idle';
  return 'busy';
}

export function statusLabel(s: RunStatus | undefined): string {
  switch (s) {
    case 'queued':
      return ht('hermes.rd.s.queued');
    case 'running':
      return ht('hermes.rd.s.running');
    case 'waiting_approval':
      return ht('hermes.rd.s.approval');
    case 'waiting_input':
      return ht('hermes.rd.s.input');
    case 'stopping':
      return ht('hermes.rd.s.stopping');
    case 'completed':
      return ht('hermes.rd.done');
    case 'failed':
      return ht('hermes.rd.failed');
    case 'cancelled':
      return ht('hermes.rd.stopped');
    case 'interrupted':
      return ht('hermes.rd.s.interrupted');
    default:
      return '';
  }
}

/** The run to emphasise: a live one (non-queued first), else undefined. */
export function pickActive(views: RunView[]): RunView | null {
  const live = views.filter((v) => isActive(v.status));
  return live.find((v) => v.status !== 'queued') ?? live[0] ?? null;
}

export function isIdle(v: RunView, now: number): boolean {
  return (v.status === 'running' || v.status === 'stopping') && now - v.lastEventAt >= IDLE_WARN_MS;
}

export function elapsedMs(v: RunView, now: number): number {
  const end = isTerminal(v.status) ? (v.endedAt ?? v.lastEventAt) : now;
  return Math.max(0, end - v.startedAt);
}

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

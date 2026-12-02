import { ht } from './i18n-helper';

// Client helpers + types for /api/hermes/webapp/** — the portal's server-side bridge to the same Hermes
// REST surface the browser Desktop (webapp.example.com) uses (cron jobs, skills, memory, usage, audio).
export interface HermesJob {
  id: string;
  name: string;
  prompt: string;
  schedule_display?: string;
  schedule?: { kind?: string; expr?: string; display?: string };
  enabled: boolean;
  state: string; // scheduled | paused | running | completed ...
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  paused_reason?: string | null;
  failure_streak?: number;
  repeat?: { times: number | null; completed: number } | null;
  created_at?: string;
  no_agent?: boolean;
  latest_execution?: { status?: string; started_at?: string; finished_at?: string; error?: string | null } | null;
}
export interface JobRun {
  id: string;
  title?: string;
  preview?: string;
  started_at?: number | null;
  ended_at?: number | null;
}
export interface HermesSkill {
  name: string;
  description?: string;
  category?: string | null;
  enabled: boolean;
  locked?: boolean;
  usage?: number;
  provenance?: string;
}
export interface MemoryStatus {
  active: string;
  providers: { name: string; description?: string; available: boolean; configured: boolean; status?: string }[];
  builtin_files: Record<string, number>;
}
export interface MemoryFact {
  id: number;
  content: string;
  category: string;
  trust: number;
  updated_at: string | null;
}
export interface MemoryFacts {
  facts: MemoryFact[];
  total: number;
  categories: string[];
}

/** Holographic-memory CRUD (/api/hermes/memory). Errors carry the server's generic Indonesian message. */
export async function hmem<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/hermes/memory${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  const j = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new HwError(res.status, (j && j.error) || ht('hermes.wa.req_fail'));
  return j as T;
}

export interface UsageTotals {
  total_input: number;
  total_output: number;
  total_cache_read?: number;
  total_estimated_cost: number;
  total_actual_cost?: number;
  total_sessions: number;
  total_api_calls: number;
}
export interface UsageDaily {
  day: string;
  input_tokens: number;
  output_tokens: number;
  estimated_cost?: number;
  sessions: number;
  api_calls?: number;
}
export interface Usage {
  daily: UsageDaily[];
  totals: UsageTotals;
  period_days?: number;
  by_model?: { model: string; provider?: string; input_tokens?: number; output_tokens?: number; sessions?: number; api_calls?: number }[];
}
export interface ModelUsage {
  models: { model: string; provider?: string; input_tokens: number; output_tokens: number; sessions: number; api_calls: number; estimated_cost?: number }[];
}
export interface MediaIndexItem {
  ref: string;
  name: string;
  kind: 'image' | 'video' | 'audio' | null;
  sessionId: string;
  sessionTitle: string;
  ts: number | null;
}

export class HwError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function hw<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/hermes/webapp${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  const j = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new HwError(res.status, (j && j.error) || ht('hermes.wa.req_fail'));
  return j as T;
}

const WIB = { timeZone: 'Asia/Jakarta' } as const;

/** ISO string or epoch seconds -> "29 Nov 07:00" (WIB). */
export function fmtWhen(v: string | number | null | undefined): string {
  if (v == null || v === '') return '-';
  const d = typeof v === 'number' ? new Date(v * 1000) : new Date(v);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(ht('hermes.loc'), { ...WIB, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', ':');
}

export function jobTone(j: Pick<HermesJob, 'state' | 'enabled' | 'last_status'>): 'ok' | 'warn' | 'accent' | 'neutral' {
  if (!j.enabled || j.state === 'paused') return 'warn';
  if (j.state === 'running') return 'accent';
  if (j.last_status && j.last_status !== 'ok') return 'accent';
  return j.state === 'scheduled' ? 'ok' : 'neutral';
}

export function jobStateLabel(j: Pick<HermesJob, 'state' | 'enabled'>): string {
  if (!j.enabled || j.state === 'paused') return ht('hermes.wa.paused');
  if (j.state === 'running') return ht('hermes.wa.running');
  if (j.state === 'scheduled') return ht('hermes.wa.scheduled');
  if (j.state === 'completed') return ht('hermes.wa.completed');
  return j.state;
}

export function fmtNum(n: number | undefined | null): string {
  const v = Number(n ?? 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)} ${ht('hermes.fmt.b')}`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} ${ht('hermes.fmt.m')}`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)} ${ht('hermes.fmt.k')}`;
  return String(Math.round(v));
}

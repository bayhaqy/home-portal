// Shared (client + server) types for the Hermes run manager.
// PURE TYPES/CONSTANTS ONLY — never import server modules here; client components import this file.
// Contract documentation: docs/en/HERMES-RUNS.md

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'waiting_input'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'unknown';

export const TERMINAL_STATUSES: readonly RunStatus[] = ['completed', 'failed', 'cancelled', 'interrupted'];
export const isTerminal = (s: RunStatus): boolean => TERMINAL_STATUSES.includes(s);
export const isActive = (s: RunStatus): boolean => !isTerminal(s) && s !== 'unknown';

export type SendMode = 'auto' | 'queue' | 'steer' | 'interrupt';

export interface TodoItem {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
}

interface Base {
  /** Monotonic per run, assigned by the portal. SSE `id:` equals this. */
  seq: number;
  /** ms since epoch */
  ts: number;
  runId: string;
  sessionId: string;
}

export type RunEvent = Base &
  (
    | { type: 'run.started'; model?: string; userText: string }
    | { type: 'run.queued'; position?: number }
    | { type: 'message.delta'; text: string }
    | { type: 'message.interim'; text: string }
    | { type: 'reasoning'; text: string }
    | { type: 'tool.started'; toolCallId: string; tool: string; args?: unknown; preview?: string }
    | { type: 'tool.completed'; toolCallId: string; tool: string; ok: boolean; durationMs?: number; preview?: string; error?: string }
    | { type: 'approval.request'; requestId: string; command?: string; description?: string; choices: string[] }
    | { type: 'approval.settled'; requestId: string; choice?: string }
    | { type: 'clarify.request'; requestId: string; question: string; choices?: string[] }
    | { type: 'clarify.settled'; requestId: string; answer?: string }
    | { type: 'subagent.start'; subagentId: string; parentId?: string; goal?: string }
    | { type: 'subagent.complete'; subagentId: string; status?: string; summary?: string; durationMs?: number }
    | { type: 'todo.update'; items: TodoItem[] }
    | { type: 'run.steered'; accepted: boolean; text: string }
    | { type: 'run.stopping' }
    | { type: 'run.completed'; output: string; usage?: RunUsage; model?: string; pendingSteer?: string }
    | { type: 'run.failed'; error: string }
    | { type: 'run.cancelled'; partial?: boolean }
    | { type: 'run.interrupted'; partial?: boolean }
  );

export type RunEventType = RunEvent['type'];

export interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheTokens?: number;
  costUsd?: number;
}

/** Row shown in lists / feed. */
export interface FeedRun {
  runId: string;
  sessionId: string;
  status: RunStatus;
  title?: string;
  startedAt: number;
  lastEventAt: number;
  lastSeq: number;
  model?: string;
  pendingApproval?: boolean;
  pendingClarify?: boolean;
}

/** Messages on GET /api/hermes/feed (SSE `event:` = type). */
export type FeedMessage =
  | { type: 'snapshot'; runs: FeedRun[] }
  | { type: 'run.status'; run: FeedRun }
  | { type: 'run.done'; run: FeedRun; ok: boolean }
  | { type: 'approval.pending'; run: FeedRun };

export interface StartRunRequest {
  sessionId: string;
  message: string;
  mode?: SendMode;
  model?: string;
  provider?: string;
  /** none | minimal | low | medium | high | xhigh */
  effort?: string;
  images?: { dataUrl: string }[];
  title?: string;
}

export interface StartRunResponse {
  runId: string;
  sessionId: string;
  status: RunStatus;
  /** What actually happened (e.g. 'steer' fell back to 'queue'). */
  mode: Exclude<SendMode, 'auto'>  | 'start';
}

/** Sidebar row (SessionSidebar contract). */
export interface SidebarSession {
  id: string;
  title: string;
  model?: string | null;
  source?: string;
  lastActive?: number;
  pinned?: boolean;
  archived?: boolean;
  messageCount?: number;
}

// ---- additions (run manager backend) --------------------------------------

/** GET /api/hermes/runs/{id}: FeedRun + details. `status` is always present (old UI polls it). */
export interface RunMeta extends FeedRun {
  mode?: 'start' | 'queue' | 'steer' | 'interrupt';
  endedAt?: number;
  error?: string;
  /** Pending approval prompt, if any. */
  approval?: { requestId: string; command?: string; description?: string; choices: string[] };
  /** Pending clarify prompt, if any. */
  clarify?: { requestId: string; question: string; choices?: string[] };
}

export const EFFORT_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;

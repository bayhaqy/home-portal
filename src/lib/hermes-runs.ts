// Typed access to the Hermes run manager (server/hermes-runs.js).
// The manager lives in the server.js process (globalThis.__hermesRuns) so its tailers outlive
// requests and resume after restarts. Route handlers share that process; when the portal is run
// without server.js (e.g. tooling), it is booted lazily from here.
import path from 'node:path';
import { createRequire } from 'node:module';
import type { FeedMessage, FeedRun, RunEvent, RunMeta, SendMode, StartRunResponse } from './hermes-run-types';

export interface StartInput {
  sessionId: string;
  message: string;
  mode?: SendMode;
  model?: string;
  provider?: string;
  effort?: string;
  images?: { dataUrl: string }[];
  title?: string;
  instructions?: string;
  userId?: number | null;
  username?: string | null;
}

export interface RunSubscription {
  unsubscribe(): void;
  /** True when the run is already finished: the replay contained the terminal event. */
  terminal: boolean;
}

export interface HermesRunsApi {
  start(input: StartInput): Promise<StartRunResponse>;
  stop(runId: string): Promise<{ runId: string; status: string }>;
  steer(runId: string, text: string): Promise<{ runId: string; accepted: boolean }>;
  approval(runId: string, a: { choice: string; requestId?: string }): Promise<{ runId: string; choice: string; requestId?: string }>;
  clarify(runId: string, a: { answer: string; requestId?: string }): Promise<{ runId: string; requestId?: string }>;
  getRun(runId: string): RunMeta | null;
  listRuns(o?: { activeOnly?: boolean; sessionId?: string; limit?: number }): FeedRun[];
  subscribe(runId: string, after: number, cb: (ev: RunEvent) => void): RunSubscription | null;
  subscribeFeed(cb: (m: FeedMessage) => void): { snapshot: Extract<FeedMessage, { type: 'snapshot' }>; unsubscribe(): void };
}

/** Error thrown by the manager; `status` is the HTTP status to return. */
export interface RunError extends Error {
  status: number;
  code?: string;
  retryAfter?: number;
}

export function isRunError(e: unknown): e is RunError {
  return e instanceof Error && typeof (e as { status?: unknown }).status === 'number';
}

type G = typeof globalThis & { __hermesRuns?: HermesRunsApi };

export function hermesRuns(): HermesRunsApi {
  const g = globalThis as G;
  if (g.__hermesRuns) return g.__hermesRuns;
  const root = process.cwd();
  // Computed path: keeps the bundler from inlining the CommonJS server module.
  const req = createRequire(path.join(root, 'package.json'));
  const mod = req(path.join(root, 'server', 'hermes-runs.js')) as { boot(): HermesRunsApi };
  return mod.boot();
}

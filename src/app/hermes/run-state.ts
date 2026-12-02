// Pure run-view reducer: folds normalized run events (docs/en/HERMES-RUNS.md) into the
// live overlay shown in the conversation + timeline + plan data. No React here.
import { isTerminal, type RunEvent, type RunStatus, type RunUsage, type TodoItem } from '@/lib/hermes-run-types';
import { summarizeArgs, type Item, type ToolItem } from './lib';
import { ht } from './i18n-helper';

// ---------------------------------------------------------------- clock skew
let skewMs = 0;
/** Server clock minus browser clock, estimated from the HTTP Date header (1 s resolution). */
export function noteServerDate(dateHeader: string | null | undefined, clientNow = Date.now()) {
  if (!dateHeader) return;
  const t = Date.parse(dateHeader);
  if (!Number.isFinite(t)) return;
  const s = t - clientNow;
  // The Date header is truncated to whole seconds: ignore tiny offsets.
  skewMs = Math.abs(s) < 2500 ? 0 : s;
}
export const toClientTime = (serverTs: number): number => serverTs - skewMs;

// ---------------------------------------------------------------- types
export interface Step {
  id: string;
  kind: 'tool' | 'subagent' | 'reasoning' | 'steer' | 'approval' | 'clarify' | 'note';
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
}

export interface SubAgent {
  id: string;
  parentId?: string;
  goal?: string;
  status: 'running' | 'done' | 'failed';
  summary?: string;
  durationMs?: number;
  startedAt: number;
}

export interface PendingApproval {
  requestId: string;
  command?: string;
  description?: string;
  choices: string[];
}
export interface PendingClarify {
  requestId: string;
  question: string;
  choices?: string[];
}

export interface RunView {
  runId: string;
  sessionId: string;
  status: RunStatus;
  queuedPosition?: number;
  model?: string;
  /** text sent to Hermes (may include inlined text files) */
  userText: string;
  /** what the bubble shows (typed text only) */
  userDisplay: string;
  userImages?: string[];
  userFiles?: string[];
  /** client ms */
  startedAt: number;
  /** client ms of the last event */
  lastEventAt: number;
  lastSeq: number;
  items: Item[];
  steps: Step[];
  todos: TodoItem[];
  subagents: SubAgent[];
  pendingApproval?: PendingApproval;
  pendingClarify?: PendingClarify;
  usage?: RunUsage;
  output?: string;
  error?: string;
  endedAt?: number;
  pendingSteer?: string;
  /** terminal event said partial output was kept */
  partial?: boolean;
}

export interface RunStub {
  runId: string;
  sessionId: string;
  status?: RunStatus;
  userText?: string;
  userDisplay?: string;
  userImages?: string[];
  userFiles?: string[];
  model?: string;
  startedAt?: number;
  lastSeq?: number;
}

export function newView(stub: RunStub): RunView {
  const now = Date.now();
  return {
    runId: stub.runId,
    sessionId: stub.sessionId,
    status: stub.status ?? 'running',
    model: stub.model,
    userText: stub.userText ?? '',
    userDisplay: stub.userDisplay ?? stub.userText ?? '',
    userImages: stub.userImages,
    userFiles: stub.userFiles,
    startedAt: stub.startedAt ?? now,
    lastEventAt: stub.startedAt ?? now,
    lastSeq: stub.lastSeq ?? 0,
    items: [],
    steps: [],
    todos: [],
    subagents: [],
  };
}

const MAX_STEPS = 400;
const MAX_ITEMS = 1500;
const MAX_RESULT = 6000;
const trunc = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s);

// ---------------------------------------------------------------- helpers
function closeStreaming(items: Item[]): Item[] {
  let changed = false;
  const out = items.map((it) => {
    if ((it.kind === 'assistant' || it.kind === 'thinking') && it.streaming) {
      changed = true;
      return { ...it, streaming: false };
    }
    return it;
  });
  return changed ? out : items;
}

function closeReasoning(steps: Step[], t: number): Step[] {
  const last = steps[steps.length - 1];
  if (last && last.kind === 'reasoning' && last.status === 'running') {
    const copy = steps.slice();
    copy[copy.length - 1] = { ...last, status: 'done', endedAt: t, durationMs: Math.max(0, t - last.startedAt) };
    return copy;
  }
  return steps;
}

function pushStep(steps: Step[], s: Step): Step[] {
  const next = steps.length >= MAX_STEPS ? steps.slice(steps.length - MAX_STEPS + 1) : steps.slice();
  next.push(s);
  return next;
}

function patchStep(steps: Step[], id: string, patch: Partial<Step>): Step[] | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.id === id) {
      const copy = steps.slice();
      copy[i] = { ...(steps[i] as Step), ...patch };
      return copy;
    }
  }
  return null;
}

/** Index of the assistant item that continues the current text stream (none after a tool/user/card). */
function tailAssistant(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.kind === 'assistant') return i;
    if (it.kind === 'notice') continue;
    return -1;
  }
  return -1;
}

function activeStatus(v: RunView): RunStatus {
  if (v.pendingApproval) return 'waiting_approval';
  if (v.pendingClarify) return 'waiting_input';
  return 'running';
}

function usageOf(u: RunUsage | undefined) {
  if (!u) return undefined;
  return { input: u.inputTokens, output: u.outputTokens, reasoning: u.reasoningTokens, costUsd: u.costUsd };
}

// ---------------------------------------------------------------- reducer
/**
 * Fold one event into the view. Events with seq <= lastSeq are ignored (idempotent
 * replay after reconnect). Unknown event types only advance lastSeq.
 */
export function reduceRun(view: RunView, ev: RunEvent): RunView {
  if (typeof ev.seq === 'number' && ev.seq <= view.lastSeq) return view;
  const t = toClientTime(typeof ev.ts === 'number' ? ev.ts : Date.now());
  const v: RunView = { ...view, lastSeq: typeof ev.seq === 'number' ? ev.seq : view.lastSeq, lastEventAt: Math.max(view.lastEventAt, t) };
  if (isTerminal(v.status)) return v; // late events after a terminal state only advance seq

  const k = `${ev.runId}:${ev.seq}`;
  const nonReasoning = ev.type !== 'reasoning';
  if (nonReasoning) v.steps = closeReasoning(v.steps, t);
  if (v.status === 'queued' || v.status === 'unknown') {
    if (ev.type !== 'run.queued') v.status = activeStatus(v);
  }

  switch (ev.type) {
    case 'run.started': {
      v.status = activeStatus(v);
      v.model = ev.model || v.model;
      if (!v.userText) {
        v.userText = ev.userText ?? '';
        v.userDisplay = v.userDisplay || v.userText;
      }
      v.startedAt = Math.min(v.startedAt, t);
      v.queuedPosition = undefined;
      return v;
    }
    case 'run.queued':
      if (v.status === 'queued' || v.status === 'unknown' || v.status === 'running') v.status = 'queued';
      v.queuedPosition = ev.position;
      return v;
    case 'message.delta': {
      if (!ev.text) return v;
      const items = closeThinkingOnly(v.items);
      const idx = tailAssistant(items);
      const cur = idx >= 0 ? items[idx] : undefined;
      if (cur && cur.kind === 'assistant') {
        const copy = items === v.items ? items.slice() : items;
        copy[idx] = { ...cur, text: cur.text + ev.text, streaming: true };
        v.items = copy;
      } else v.items = capItems([...items, { kind: 'assistant', key: k, text: ev.text, streaming: true, ts: t / 1000 }]);
      return v;
    }
    case 'message.interim': {
      const text = ev.text?.trim();
      if (!text) return v;
      const items = closeStreaming(v.items);
      const idx = tailAssistant(items);
      const cur = idx >= 0 ? items[idx] : undefined;
      if (cur && cur.kind === 'assistant' && (cur.text.trim() === text || cur.text.trim().endsWith(text))) {
        v.items = items;
        return v;
      }
      v.items = capItems([...items, { kind: 'assistant', key: k, text: ev.text, ts: t / 1000 }]);
      return v;
    }
    case 'reasoning': {
      if (!ev.text) return v;
      const last = v.items[v.items.length - 1];
      if (last && last.kind === 'thinking' && last.streaming) {
        const copy = v.items.slice();
        copy[copy.length - 1] = { ...last, text: last.text + ev.text };
        v.items = copy;
      } else v.items = capItems([...closeStreaming(v.items), { kind: 'thinking', key: k, text: ev.text, streaming: true }]);
      const ls = v.steps[v.steps.length - 1];
      if (ls && ls.kind === 'reasoning' && ls.status === 'running') {
        const copy = v.steps.slice();
        copy[copy.length - 1] = { ...ls, detail: trunc(`${ls.detail ?? ''}${ev.text}`, 240) };
        v.steps = copy;
      } else v.steps = pushStep(v.steps, { id: `r-${k}`, kind: 'reasoning', label: ht('hermes.rs.thinking'), detail: trunc(ev.text, 240), status: 'running', startedAt: t });
      return v;
    }
    case 'tool.started': {
      const tool: ToolItem = {
        kind: 'tool',
        key: `t-${ev.toolCallId || k}`,
        name: ev.tool || 'tool',
        args: summarizeArgs(ev.args, ev.preview),
        status: 'running',
        startedAt: t,
      };
      v.items = capItems([...closeStreaming(v.items), tool]);
      v.steps = pushStep(v.steps, { id: `s-${ev.toolCallId || k}`, kind: 'tool', label: ev.tool || 'tool', detail: trunc(summarizeArgs(ev.args, ev.preview), 200), status: 'running', startedAt: t });
      return v;
    }
    case 'tool.completed': {
      const key = `t-${ev.toolCallId}`;
      let hit = false;
      const items = v.items.slice();
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (it && it.kind === 'tool' && (it.key === key || (!ev.toolCallId && it.status === 'running' && it.name === ev.tool))) {
          const result = ev.preview ? ev.preview.slice(0, MAX_RESULT) : !ev.ok && ev.error ? ev.error.slice(0, MAX_RESULT) : it.result;
          const startedAt = it.startedAt ?? t - (ev.durationMs ?? 0);
          items[i] = { ...it, status: ev.ok ? 'done' : 'failed', result, startedAt, endedAt: ev.durationMs !== undefined ? startedAt + ev.durationMs : t };
          hit = true;
          break;
        }
      }
      if (hit) v.items = items;
      const sid = `s-${ev.toolCallId}`;
      const old = v.steps.find((x) => x.id === sid);
      const detail = !ev.ok && ev.error ? trunc(ev.error, 200) : old?.detail;
      const patched = patchStep(v.steps, sid, { status: ev.ok ? 'done' : 'failed', endedAt: t, durationMs: ev.durationMs ?? (old ? Math.max(0, t - old.startedAt) : undefined), detail });
      v.steps = patched ?? pushStep(v.steps, { id: sid, kind: 'tool', label: ev.tool || 'tool', detail, status: ev.ok ? 'done' : 'failed', startedAt: t - (ev.durationMs ?? 0), endedAt: t, durationMs: ev.durationMs });
      return v;
    }
    case 'approval.request': {
      v.pendingApproval = { requestId: ev.requestId, command: ev.command, description: ev.description, choices: ev.choices?.length ? ev.choices : ['deny', 'once'] };
      v.status = 'waiting_approval';
      v.items = capItems([
        ...closeStreaming(v.items),
        { kind: 'approval', key: `a-${ev.requestId}`, runId: ev.runId, requestId: ev.requestId, command: ev.command, description: ev.description, choices: v.pendingApproval.choices },
      ]);
      v.steps = pushStep(v.steps, { id: `ap-${ev.requestId}`, kind: 'approval', label: ht('hermes.rs.wait_appr'), detail: trunc(ev.command || ev.description, 200), status: 'running', startedAt: t });
      return v;
    }
    case 'approval.settled': {
      if (v.pendingApproval?.requestId === ev.requestId || !ev.requestId) v.pendingApproval = undefined;
      v.items = v.items.map((it) => (it.kind === 'approval' && it.requestId === ev.requestId ? { ...it, answered: ev.choice ?? 'ok' } : it));
      v.steps = patchStep(v.steps, `ap-${ev.requestId}`, { status: ev.choice === 'deny' ? 'failed' : 'done', endedAt: t, label: ev.choice === 'deny' ? ht('hermes.rs.appr_denied') : ht('hermes.rs.appr_given') }) ?? v.steps;
      v.status = activeStatus(v);
      return v;
    }
    case 'clarify.request': {
      v.pendingClarify = { requestId: ev.requestId, question: ev.question, choices: ev.choices };
      v.status = 'waiting_input';
      const hasTool = v.items.some((it) => it.kind === 'tool' && it.name.toLowerCase() === 'clarify' && it.status === 'running');
      v.items = hasTool
        ? closeStreaming(v.items)
        : capItems([...closeStreaming(v.items), { kind: 'clarify', key: `c-${ev.requestId}`, runId: ev.runId, requestId: ev.requestId, question: ev.question, choices: ev.choices }]);
      v.steps = pushStep(v.steps, { id: `cl-${ev.requestId}`, kind: 'clarify', label: ht('hermes.rs.wait_ans'), detail: trunc(ev.question, 200), status: 'running', startedAt: t });
      return v;
    }
    case 'clarify.settled': {
      if (v.pendingClarify?.requestId === ev.requestId || !ev.requestId) v.pendingClarify = undefined;
      v.items = v.items.map((it) => (it.kind === 'clarify' && it.requestId === ev.requestId ? { ...it, answered: ev.answer ?? 'ok' } : it));
      v.steps = patchStep(v.steps, `cl-${ev.requestId}`, { status: 'done', endedAt: t, label: ht('hermes.rs.answered') }) ?? v.steps;
      v.status = activeStatus(v);
      return v;
    }
    case 'subagent.start': {
      if (!v.subagents.some((s) => s.id === ev.subagentId)) v.subagents = [...v.subagents, { id: ev.subagentId, parentId: ev.parentId, goal: ev.goal, status: 'running', startedAt: t }];
      v.steps = pushStep(v.steps, { id: `sa-${ev.subagentId}`, kind: 'subagent', label: ht('hermes.rs.sa_start'), detail: trunc(ev.goal, 200), status: 'running', startedAt: t });
      return v;
    }
    case 'subagent.complete': {
      const ok = !ev.status || /^(completed|complete|done|success|ok)$/i.test(ev.status);
      v.subagents = v.subagents.map((s) => (s.id === ev.subagentId ? { ...s, status: ok ? 'done' : 'failed', summary: ev.summary, durationMs: ev.durationMs } : s));
      v.steps = patchStep(v.steps, `sa-${ev.subagentId}`, { status: ok ? 'done' : 'failed', endedAt: t, durationMs: ev.durationMs, label: ok ? ht('hermes.rs.sa_done') : ht('hermes.rs.sa_fail') }) ?? v.steps;
      return v;
    }
    case 'todo.update':
      v.todos = Array.isArray(ev.items) ? ev.items.filter((x) => x && typeof x.text === 'string') : v.todos;
      return v;
    case 'run.steered': {
      v.items = capItems([...v.items, { kind: 'notice', key: k, text: ev.accepted ? ht('hermes.rs.steer_ok', { text: ev.text }) : ht('hermes.rs.steer_no', { text: ev.text }), tone: 'info' }]);
      v.steps = pushStep(v.steps, { id: `st-${k}`, kind: 'steer', label: ev.accepted ? 'Arahan diteruskan' : 'Arahan ditolak', detail: trunc(ev.text, 200), status: ev.accepted ? 'done' : 'failed', startedAt: t, endedAt: t });
      return v;
    }
    case 'run.stopping':
      v.status = 'stopping';
      return v;
    case 'run.completed': {
      v.status = 'completed';
      v.endedAt = t;
      v.usage = ev.usage ?? v.usage;
      v.model = ev.model || v.model;
      v.pendingSteer = ev.pendingSteer || undefined;
      v.output = ev.output;
      v.pendingApproval = undefined;
      v.pendingClarify = undefined;
      let items = closeStreaming(v.items);
      const out = ev.output?.trim() ? ev.output : '';
      const idx = tailAssistant(items);
      const cur = idx >= 0 ? items[idx] : undefined;
      if (cur && cur.kind === 'assistant') {
        items = items === v.items ? items.slice() : items;
        items[idx] = { ...cur, text: out || cur.text };
      } else if (out) items = [...items, { kind: 'assistant', key: k, text: out, ts: t / 1000 }];
      v.items = items;
      if (ev.pendingSteer) {
        v.items = [...v.items, { kind: 'notice', key: `${k}-ps`, text: ht('hermes.rs.steer_pending', { text: ev.pendingSteer }), tone: 'info' }];
      }
      v.steps = finishSteps(v.steps, t);
      return v;
    }
    case 'run.failed':
      v.status = 'failed';
      v.endedAt = t;
      v.error = ev.error || ht('hermes.rs.run_failed');
      v.pendingApproval = undefined;
      v.pendingClarify = undefined;
      v.items = capItems([...failRunning(closeStreaming(v.items)), { kind: 'notice', key: k, text: v.error, tone: 'error' }]);
      v.steps = finishSteps(v.steps, t, true);
      return v;
    case 'run.cancelled':
    case 'run.interrupted':
      v.status = ev.type === 'run.cancelled' ? 'cancelled' : 'interrupted';
      v.endedAt = t;
      v.partial = ev.partial;
      v.pendingApproval = undefined;
      v.pendingClarify = undefined;
      v.items = capItems([
        ...failRunning(closeStreaming(v.items)),
        { kind: 'notice', key: k, text: ev.type === 'run.cancelled' ? ht('hermes.rs.stopped') : ht('hermes.rs.cut'), tone: 'info' },
      ]);
      v.steps = finishSteps(v.steps, t, true);
      return v;
    default:
      return v; // unknown type: ignore (seq already advanced)
  }
}

function closeThinkingOnly(items: Item[]): Item[] {
  const last = items[items.length - 1];
  if (last && last.kind === 'thinking' && last.streaming) {
    const copy = items.slice();
    copy[copy.length - 1] = { ...last, streaming: false };
    return copy;
  }
  return items;
}

function failRunning(items: Item[]): Item[] {
  let changed = false;
  const out = items.map((it) => {
    if (it.kind === 'tool' && it.status === 'running') {
      changed = true;
      return { ...it, status: 'failed' as const, endedAt: Date.now() };
    }
    return it;
  });
  return changed ? out : items;
}

function finishSteps(steps: Step[], t: number, failed = false): Step[] {
  return steps.map((s) => (s.status === 'running' ? { ...s, status: failed ? ('failed' as const) : ('done' as const), endedAt: t, durationMs: s.durationMs ?? Math.max(0, t - s.startedAt) } : s));
}

function capItems(items: Item[]): Item[] {
  return items.length > MAX_ITEMS ? items.slice(items.length - MAX_ITEMS) : items;
}

/** Terminal state reached without a terminal event (run vanished / was reaped). */
export function forceTerminal(view: RunView, status: RunStatus): RunView {
  if (isTerminal(view.status)) return view;
  return {
    ...view,
    status,
    endedAt: Date.now(),
    items: failRunning(closeStreaming(view.items)),
    steps: finishSteps(view.steps, Date.now(), status !== 'completed'),
    pendingApproval: undefined,
    pendingClarify: undefined,
  };
}

/** Status patched from the portal's run list (never moves a terminal view). */
export function patchStatus(view: RunView, status: RunStatus): RunView {
  if (isTerminal(view.status) || view.status === status) return view;
  return { ...view, status };
}

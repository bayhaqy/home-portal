'use client';

// One shared SSE connection (GET /api/hermes/feed) per page, exposed through useSyncExternalStore.
// Also: run notifications (browser Notification + in-app toasts + document.title counter).

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { isActive, type FeedMessage, type FeedRun, type RunStatus } from '@/lib/hermes-run-types';
import { ht } from './i18n-helper';

// ------------------------------------------------------------------ feed store
interface FeedState {
  runs: FeedRun[];
  statusBySession: Record<string, RunStatus>;
  connected: boolean;
  hasSnapshot: boolean;
}

const EMPTY: FeedState = { runs: [], statusBySession: {}, connected: false, hasSnapshot: false };
let state: FeedState = EMPTY;
const listeners = new Set<() => void>();
const runMap = new Map<string, FeedRun>();

const PRIORITY: Partial<Record<RunStatus, number>> = {
  waiting_approval: 6,
  waiting_input: 6,
  running: 5,
  stopping: 4,
  queued: 3,
  failed: 2,
  completed: 1,
};

function derive(connected: boolean, hasSnapshot: boolean): FeedState {
  const runs = [...runMap.values()].sort((a, b) => b.lastEventAt - a.lastEventAt);
  const statusBySession: Record<string, RunStatus> = {};
  const best: Record<string, FeedRun> = {};
  for (const r of runs) {
    const cur = best[r.sessionId];
    const pr = (isActive(r.status) ? 10 : 0) + (PRIORITY[r.status] ?? 0);
    const cp = cur ? (isActive(cur.status) ? 10 : 0) + (PRIORITY[cur.status] ?? 0) : -1;
    if (!cur || pr > cp) best[r.sessionId] = r; // ties keep the most recent (runs sorted desc)
  }
  for (const [sid, r] of Object.entries(best)) statusBySession[sid] = r.status;
  return { runs, statusBySession, connected, hasSnapshot };
}

function commit(connected = state.connected, hasSnapshot = state.hasSnapshot) {
  state = derive(connected, hasSnapshot);
  listeners.forEach((l) => l());
}

function upsert(run: FeedRun) {
  const prev = runMap.get(run.runId);
  if (prev && prev.lastSeq > run.lastSeq && prev.lastEventAt > run.lastEventAt) return;
  runMap.set(run.runId, run);
}

function onMessage(type: FeedMessage['type'], data: string) {
  let j: unknown;
  try {
    j = JSON.parse(data);
  } catch {
    return;
  }
  const o = j as { runs?: FeedRun[]; run?: FeedRun };
  if (type === 'snapshot') {
    runMap.clear();
    for (const r of o.runs ?? []) if (r?.runId) runMap.set(r.runId, r);
    commit(true, true);
  } else if (o.run?.runId) {
    const run = type === 'approval.pending' ? { ...o.run, pendingApproval: true } : o.run;
    upsert(run);
    commit();
  }
}

let es: EventSource | null = null;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let paused = false;

function closeConn() {
  if (es) {
    es.close();
    es = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function connect() {
  if (typeof window === 'undefined' || es || paused || listeners.size === 0) return;
  const src = new EventSource('/api/hermes/feed');
  es = src;
  src.onopen = () => {
    retry = 0;
    commit(true);
  };
  for (const t of ['snapshot', 'run.status', 'run.done', 'approval.pending'] as const) {
    src.addEventListener(t, (e) => onMessage(t, (e as MessageEvent).data));
  }
  src.onerror = () => {
    // Browser would retry blindly; we want backoff and visibility awareness.
    src.close();
    if (es === src) es = null;
    commit(false);
    if (paused || listeners.size === 0) return;
    const delay = Math.min(30_000, 1000 * 2 ** retry++) + Math.random() * 500;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };
}

function onVisibility() {
  if (document.hidden) {
    if (hiddenTimer) clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(() => {
      paused = true;
      closeConn();
      commit(false);
    }, 60_000);
  } else {
    if (hiddenTimer) {
      clearTimeout(hiddenTimer);
      hiddenTimer = null;
    }
    if (paused) {
      paused = false;
      retry = 0;
      connect();
    }
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (listeners.size === 1) {
    paused = false;
    document.addEventListener('visibilitychange', onVisibility);
    if (document.hidden) onVisibility();
    connect();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', onVisibility);
      if (hiddenTimer) clearTimeout(hiddenTimer);
      hiddenTimer = null;
      closeConn();
      state = { ...state, connected: false };
    }
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => EMPTY;

export function useHermesFeed(): { runs: FeedRun[]; statusBySession: Record<string, RunStatus>; connected: boolean } {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return s;
}

// ------------------------------------------------------------------ toasts store
export interface HermesToast {
  id: string;
  title: string;
  body: string;
  sessionId: string;
  kind: 'done' | 'failed' | 'approval' | 'input';
}
const NO_TOASTS: HermesToast[] = [];
let toasts: HermesToast[] = [];
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((l) => l());

export function pushToast(t: HermesToast) {
  toasts = [...toasts.filter((x) => x.id !== t.id), t].slice(-4);
  emitToasts();
  setTimeout(() => dismissToast(t.id), 8000);
}
export function dismissToast(id: string) {
  const n = toasts.filter((x) => x.id !== id);
  if (n.length !== toasts.length) {
    toasts = n;
    emitToasts();
  }
}
export function useHermesToasts(): HermesToast[] {
  return useSyncExternalStore(
    (cb) => {
      toastListeners.add(cb);
      return () => void toastListeners.delete(cb);
    },
    () => toasts,
    () => NO_TOASTS,
  );
}

// ------------------------------------------------------------------ notifications
export const NOTIFY_PREF_KEY = 'hermes.notify';

/** True when the user has not switched notifications off and the browser has granted permission. */
export function notificationsEnabled(): boolean {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    return localStorage.getItem(NOTIFY_PREF_KEY) !== '0';
  } catch {
    return false;
  }
}

export function openSessionEvent(id: string) {
  window.dispatchEvent(new CustomEvent('hermes:open-session', { detail: { id } }));
}

const notified = new Set<string>();
let unread = 0;

function setTitleCount() {
  const base = document.title.replace(/^\(\d+\)\s/, '');
  document.title = unread > 0 ? `(${unread}) ${base}` : base;
}

let focusBound = false;
function bindFocusClear() {
  if (focusBound) return;
  focusBound = true;
  const clear = () => {
    if (document.hidden || unread === 0) return;
    unread = 0;
    setTitleCount();
  };
  window.addEventListener('focus', clear);
  document.addEventListener('visibilitychange', clear);
}

async function showBrowserNotification(title: string, body: string, tag: string, sessionId: string) {
  if (!notificationsEnabled()) return;
  const open = () => {
    try {
      window.focus();
    } catch {
      /* ignore */
    }
    if (!location.pathname.startsWith('/hermes')) {
      location.href = `/hermes?session=${encodeURIComponent(sessionId)}`;
    } else openSessionEvent(sessionId);
  };
  try {
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      n.close();
      open();
    };
  } catch {
    // Android Chrome forbids `new Notification` — go through the service worker.
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.showNotification(title, { body, tag });
    } catch {
      /* no notification possible */
    }
  }
}

function fire(run: FeedRun, kind: HermesToast['kind'], key: string) {
  if (notified.has(key)) return;
  notified.add(key);
  if (notified.size > 500) notified.delete(notified.values().next().value as string);
  const title =
    kind === 'approval' ? ht('hermes.hf.approval') : kind === 'input' ? ht('hermes.hf.input') : kind === 'failed' ? ht('hermes.hf.failed') : ht('hermes.hf.done');
  const body = run.title || ht('hermes.hf.session');
  pushToast({ id: key, title, body, sessionId: run.sessionId, kind });
  void showBrowserNotification(title, body, key, run.sessionId);
  bindFocusClear();
  unread += 1;
  setTitleCount();
}

/** Proactive Workspace message arrived in Main while the owner is elsewhere. */
export function notifyProactive(sessionId: string) {
  const key = `proactive:${Date.now()}`;
  pushToast({ id: key, title: ht('hermes.hf.news'), body: ht('hermes.hf.new_main'), sessionId, kind: 'done' });
  void showBrowserNotification(ht('hermes.hf.news'), ht('hermes.hf.new_main'), key, sessionId);
  bindFocusClear();
  unread += 1;
  setTitleCount();
}

/**
 * Watches feed runs and surfaces completion / approval events for runs the user is not looking at.
 * Never requests notification permission (see NotificationToggle).
 */
export function useRunNotifications(runs: FeedRun[], opts: { currentSessionId: string | null }): void {
  const seen = useRef<Map<string, string> | null>(null);
  const cur = useRef(opts.currentSessionId);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  cur.current = opts.currentSessionId;

  useEffect(() => {
    if (!state.hasSnapshot) return;
    const prev = seen.current;
    const next = new Map<string, string>();
    for (const r of runs) {
      const sig = `${r.status}|${r.pendingApproval ? 'a' : ''}${r.pendingClarify ? 'c' : ''}`;
      next.set(r.runId, sig);
      if (!prev) continue; // first snapshot = baseline, no notifications for history
      if (prev.get(r.runId) === sig) continue;
      const away = document.hidden || r.sessionId !== cur.current;
      if (!away) continue;
      if ((r.title ?? '').startsWith('⏰ Workspace')) continue; // proactive wake-ups: notified via notifyProactive when they say something
      if (r.status === 'completed') fire(r, 'done', `${r.runId}:completed`);
      else if (r.status === 'failed') fire(r, 'failed', `${r.runId}:failed`);
      else if (r.pendingApproval || r.status === 'waiting_approval') fire(r, 'approval', `${r.runId}:approval`);
      else if (r.pendingClarify || r.status === 'waiting_input') fire(r, 'input', `${r.runId}:input`);
    }
    seen.current = next;
  }, [runs]);
}

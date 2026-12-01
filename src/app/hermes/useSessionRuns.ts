'use client';

// Watches the server-side runs of ONE session (docs/HERMES-RUNS.md). Runs live on the
// portal server, so this hook only ever opens/closes its own SSE connections:
// unmounting or switching session never sends stop/abort to the server.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isActive, isTerminal, type FeedRun, type RunEvent, type RunStatus } from '@/lib/hermes-run-types';
import { forceTerminal, newView, noteServerDate, patchStatus, reduceRun, toClientTime, type RunStub, type RunView } from './run-state';
import { parseSse } from './sse';

const KNOWN_STATUS: RunStatus[] = ['queued', 'running', 'waiting_approval', 'waiting_input', 'stopping', 'completed', 'failed', 'cancelled', 'interrupted', 'unknown'];
const asStatus = (s: unknown): RunStatus => (KNOWN_STATUS.includes(s as RunStatus) ? (s as RunStatus) : 'unknown');

const FLUSH_MS = 80;
const MAX_RECONNECT_FAILS = 40;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', done);
      clearTimeout(t);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

const backoff = (n: number) => Math.min(15_000, 1000 * 2 ** Math.min(n, 4));

export interface RunActionResult {
  ok: boolean;
  error?: string;
}

async function post(url: string, body: unknown): Promise<RunActionResult> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    noteServerDate(res.headers.get('date'));
    if (res.ok) return { ok: true };
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: d.error ?? (res.status === 404 ? 'Tugas tidak ditemukan (mungkin sudah selesai).' : res.status === 409 ? 'Status tugas sudah berubah.' : `HTTP ${res.status}`) };
  } catch {
    return { ok: false, error: 'Tidak dapat menghubungi portal.' };
  }
}

export interface SessionRunsOptions {
  onTerminal: (view: RunView) => void;
  onToolStarted?: (tool: string) => void;
  onAuthLost?: () => void;
}

export function useSessionRuns(sessionId: string | null, feedRuns: FeedRun[], opts: SessionRunsOptions) {
  const store = useRef(new Map<string, RunView>());
  const conns = useRef(new Map<string, AbortController>());
  const notified = useRef(new Set<string>());
  const sessionRef = useRef(sessionId);
  const optsRef = useRef(opts);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ver, setVer] = useState(0);

  useEffect(() => {
    optsRef.current = opts;
  });
  useEffect(() => {
    sessionRef.current = sessionId;
  }, [sessionId]);

  const flush = useCallback((now = false) => {
    if (now) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      setVer((v) => v + 1);
      return;
    }
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setVer((v) => v + 1);
    }, FLUSH_MS);
  }, []);

  const finish = useCallback((v: RunView) => {
    if (notified.current.has(v.runId)) return;
    notified.current.add(v.runId);
    optsRef.current.onTerminal(v);
  }, []);

  const update = useCallback(
    (runId: string, fn: (v: RunView) => RunView, urgent = false) => {
      const cur = store.current.get(runId);
      if (!cur) return;
      const next = fn(cur);
      if (next === cur) return;
      store.current.set(runId, next);
      const becameDone = !isTerminal(cur.status) && (isTerminal(next.status) || (next.status === 'unknown' && cur.status !== 'unknown'));
      if (becameDone) finish(next);
      flush(urgent || becameDone || next.status !== cur.status);
    },
    [finish, flush],
  );

  // ---- one connection per watched run
  const pump = useCallback(
    async (runId: string) => {
      if (conns.current.has(runId)) return;
      const ac = new AbortController();
      conns.current.set(runId, ac);
      let fails = 0;
      let emptyEnds = 0;
      try {
        while (!ac.signal.aborted) {
          const view = store.current.get(runId);
          if (!view || isTerminal(view.status) || view.status === 'unknown') return;
          let gotEvent = false;
          let failed = false;
          try {
            const res = await fetch(`/api/hermes/runs/${encodeURIComponent(runId)}/events?after=${view.lastSeq}`, {
              signal: ac.signal,
              cache: 'no-store',
              headers: { accept: 'text/event-stream' },
            });
            noteServerDate(res.headers.get('date'));
            if (res.status === 404) {
              update(runId, (v) => forceTerminal(v, 'unknown'), true);
              if (store.current.get(runId)?.status === 'unknown') finish(store.current.get(runId) as RunView);
              return;
            }
            if (res.status === 401 || res.status === 403) {
              optsRef.current.onAuthLost?.();
              return;
            }
            if (!res.ok || !res.body) throw new Error(`http ${res.status}`);
            const reader = res.body.getReader();
            const dec = new TextDecoder();
            let buf = '';
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              const { frames, rest } = parseSse(buf);
              buf = rest;
              for (const f of frames) {
                let ev: RunEvent;
                try {
                  ev = JSON.parse(f.data) as RunEvent;
                } catch {
                  continue;
                }
                if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') continue;
                if (typeof ev.seq !== 'number' && f.id && Number.isFinite(Number(f.id))) (ev as { seq: number }).seq = Number(f.id);
                gotEvent = true;
                if (ev.type === 'tool.started') optsRef.current.onToolStarted?.(ev.tool);
                update(runId, (v) => reduceRun(v, ev));
              }
              const now = store.current.get(runId);
              if (!now || isTerminal(now.status)) return;
            }
          } catch {
            if (ac.signal.aborted) return;
            failed = true;
          }
          if (ac.signal.aborted) return;
          if (failed) fails++;
          else if (gotEvent) {
            fails = 0;
            emptyEnds = 0;
          } else emptyEnds++;

          // Stream closed without a terminal event and nothing new: ask the run's real state.
          if (emptyEnds >= 3 || fails >= MAX_RECONNECT_FAILS) {
            try {
              const r = await fetch(`/api/hermes/runs/${encodeURIComponent(runId)}`, { cache: 'no-store', signal: ac.signal });
              if (r.status === 404) {
                update(runId, (v) => forceTerminal(v, 'unknown'), true);
                return;
              }
              if (r.ok) {
                const d = (await r.json().catch(() => ({}))) as { status?: string };
                const st = asStatus(d.status);
                if (isTerminal(st)) {
                  update(runId, (v) => forceTerminal(v, st), true);
                  return;
                }
                emptyEnds = 0;
                if (fails >= MAX_RECONNECT_FAILS) fails = MAX_RECONNECT_FAILS - 5;
              }
            } catch {
              if (ac.signal.aborted) return;
            }
          }
          await sleep(backoff(fails || emptyEnds), ac.signal);
        }
      } finally {
        if (conns.current.get(runId) === ac) conns.current.delete(runId);
      }
    },
    [update, finish],
  );

  const ensure = useCallback(
    (stub: RunStub) => {
      const cur = store.current.get(stub.runId);
      if (cur) {
        if (stub.status) update(stub.runId, (v) => patchStatus(v, stub.status as RunStatus));
      } else {
        store.current.set(stub.runId, newView(stub));
        flush(true);
      }
      const v = store.current.get(stub.runId);
      if (v && !isTerminal(v.status) && v.status !== 'unknown') void pump(stub.runId);
    },
    [flush, pump, update],
  );

  /** Register a run this page just started (so it shows instantly) and watch it. */
  const register = useCallback(
    (stub: RunStub) => {
      if (stub.sessionId !== sessionRef.current) {
        // The page moved on; the run keeps going server-side and shows up when its session is opened.
        return;
      }
      ensure(stub);
    },
    [ensure],
  );

  // ---- session switch: drop connections/views of other sessions, attach to this one's active runs
  useEffect(() => {
    for (const [id, v] of store.current) {
      if (v.sessionId !== sessionId) {
        conns.current.get(id)?.abort(); // local connection only
        conns.current.delete(id);
        store.current.delete(id);
        notified.current.delete(id);
      }
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    flush(true);
    if (!sessionId) return;
    const ac = new AbortController();
    for (const v of store.current.values()) if (isActive(v.status)) void pump(v.runId);
    (async () => {
      try {
        const res = await fetch('/api/hermes/runs?active=1', { cache: 'no-store', signal: ac.signal });
        noteServerDate(res.headers.get('date'));
        if (!res.ok) return;
        const d = (await res.json().catch(() => ({}))) as { runs?: FeedRun[] };
        if (ac.signal.aborted || sessionRef.current !== sessionId) return;
        for (const r of d.runs ?? []) {
          if (r.sessionId !== sessionId) continue;
          ensure({ runId: r.runId, sessionId, status: asStatus(r.status), startedAt: toClientTime(r.startedAt), model: r.model, lastSeq: 0 });
        }
      } catch {
        /* the feed effect below covers a failed one-shot */
      }
    })();
    return () => ac.abort();
  }, [sessionId, ensure, flush, pump]);

  // ---- feed: runs that appear for this session later (started elsewhere / queued -> running)
  useEffect(() => {
    if (!sessionId) return;
    for (const r of feedRuns) {
      if (r.sessionId !== sessionId || !isActive(r.status)) continue;
      const cur = store.current.get(r.runId);
      // queued -> running has no run event: follow the feed's status
      if (!cur || cur.status === 'queued') ensure({ runId: r.runId, sessionId, status: r.status, startedAt: toClientTime(r.startedAt), model: r.model, lastSeq: 0 });
    }
  }, [feedRuns, sessionId, ensure]);

  // ---- unmount: close local connections only
  useEffect(() => {
    const connections = conns.current;
    return () => {
      for (const ac of connections.values()) ac.abort();
      connections.clear();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  // Tab became visible again: make sure every unfinished run is being watched.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      for (const v of store.current.values()) if (isActive(v.status)) void pump(v.runId);
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onVis);
    };
  }, [pump]);

  const views = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
      Array.from(store.current.values())
        .filter((v) => v.sessionId === sessionId)
        .sort((a, b) => a.startedAt - b.startedAt),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ver, sessionId],
  );

  const stop = useCallback(
    async (runId: string) => {
      update(runId, (v) => patchStatus(v, 'stopping'), true);
      const r = await post(`/api/hermes/runs/${encodeURIComponent(runId)}/stop`, {});
      if (!r.ok) update(runId, (v) => (v.status === 'stopping' ? { ...v, status: 'running' } : v), true);
      return r;
    },
    [update],
  );
  const steer = useCallback((runId: string, text: string) => post(`/api/hermes/runs/${encodeURIComponent(runId)}/steer`, { text }), []);
  const approve = useCallback((runId: string, requestId: string, choice: string) => post(`/api/hermes/runs/${encodeURIComponent(runId)}/approval`, { choice, requestId }), []);
  const clarify = useCallback((runId: string, requestId: string, answer: string) => post(`/api/hermes/runs/${encodeURIComponent(runId)}/clarify`, { answer, requestId }), []);

  return { views, register, stop, steer, approve, clarify };
}

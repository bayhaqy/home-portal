'use client';

// Polls the compact workspace status (GET /api/hermes/workspace) while the page is visible:
// 30 s normally, 8 s while the proactive run is active. Raises a toast / browser notification when the
// unread proactive counter grows while the owner is not looking at Main.
import { useCallback, useEffect, useRef, useState } from 'react';
import { notifyProactive } from './useHermesFeed';
import { ws, type WorkspaceStatus } from './workspace-api';

export function useWorkspaceStatus(opts: { currentSessionId: string | null }) {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const cur = useRef(opts.currentSessionId);
  useEffect(() => {
    cur.current = opts.currentSessionId;
  }, [opts.currentSessionId]);
  const prevUnread = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const s = await ws<WorkspaceStatus>('');
      if (!alive.current) return;
      const prev = prevUnread.current;
      prevUnread.current = s.unread;
      if (prev !== null && s.unread > prev && s.mainSessionId && (document.hidden || cur.current !== s.mainSessionId)) {
        notifyProactive(s.mainSessionId);
      }
      setStatus(s);
      return s;
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    let stop = false;
    const loop = async () => {
      if (stop) return;
      let next = 30_000;
      if (!document.hidden) {
        const s = await load();
        if (s?.running) next = 8_000;
      } else next = 60_000;
      if (!stop) timer.current = setTimeout(() => void loop(), next);
    };
    void loop();
    const onVis = () => {
      if (!document.hidden) {
        if (timer.current) clearTimeout(timer.current);
        void loop();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop = true;
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  const markRead = useCallback(async () => {
    setStatus((s) => (s ? { ...s, unread: 0 } : s));
    prevUnread.current = 0;
    try {
      await ws('/read', { method: 'POST', body: {} });
    } catch {
      /* best effort */
    }
  }, []);

  return { status, refresh: load, markRead };
}

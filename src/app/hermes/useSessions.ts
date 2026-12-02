'use client';

// Session list + management actions (rename/delete/pin/archive/fork/export) for the sidebar.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SidebarSession } from '@/lib/hermes-run-types';
import type { Session } from './lib';
import { ht } from './i18n-helper';

type RawSession = Session & { pinned?: boolean | number | null; archived?: boolean | number | null };

export function toSidebar(s: RawSession): SidebarSession {
  return {
    id: s.id,
    title: (s.title || s.preview || ht('hermes.ss.untitled')).toString(),
    model: s.model ?? null,
    source: s.source,
    lastActive: s.last_active ?? s.started_at ?? undefined,
    pinned: !!s.pinned,
    archived: !!s.archived,
    messageCount: s.message_count,
  };
}

async function call(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof d.error === 'string' ? d.error : ht('hermes.ss.fail', { status: res.status }));
  return d;
}

export function useSessions(onChanged?: (list: RawSession[]) => void) {
  const [sessions, setSessions] = useState<RawSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [allSources, setAllSources] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const cb = useRef(onChanged);
  useEffect(() => {
    cb.current = onChanged;
  });
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (allSources) qs.set('all', '1');
      if (showArchived) qs.set('archived', '1');
      const res = await fetch(`/api/hermes/sessions${qs.size ? `?${qs}` : ''}`, { cache: 'no-store' });
      const d = (await res.json().catch(() => ({}))) as { data?: RawSession[] };
      if (res.ok && id === reqId.current) {
        const list = d.data ?? [];
        setSessions(list);
        cb.current?.(list);
      }
    } catch {
      /* keep the previous list */
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [allSources, showArchived]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load();
  }, [load]);

  const rename = useCallback(
    async (id: string, title: string) => {
      await call(`/api/hermes/sessions/${encodeURIComponent(id)}`, 'PATCH', { title: title.trim() });
      void load();
    },
    [load],
  );
  const remove = useCallback(
    async (id: string) => {
      await call(`/api/hermes/sessions/${encodeURIComponent(id)}`, 'DELETE');
      void load();
    },
    [load],
  );
  /** Bulk delete (after the undo window). Resolves with the ids that failed; reloads the list once. */
  const removeMany = useCallback(
    async (ids: string[]): Promise<string[]> => {
      const res = await Promise.allSettled(ids.map((id) => call(`/api/hermes/sessions/${encodeURIComponent(id)}`, 'DELETE')));
      void load();
      return ids.filter((_, i) => res[i]?.status === 'rejected');
    },
    [load],
  );
  const pin = useCallback(
    async (id: string, pinned: boolean) => {
      await call(`/api/hermes/sessions/${encodeURIComponent(id)}`, 'PATCH', { pinned });
      void load();
    },
    [load],
  );
  const archive = useCallback(
    async (id: string, archived: boolean) => {
      await call(`/api/hermes/sessions/${encodeURIComponent(id)}`, 'PATCH', { archived });
      void load();
    },
    [load],
  );
  /** Returns the child session id. */
  const fork = useCallback(
    async (id: string, beforeMessageId?: number): Promise<string | null> => {
      const d = await call(`/api/hermes/sessions/${encodeURIComponent(id)}/fork`, 'POST', beforeMessageId ? { beforeMessageId } : {});
      void load();
      const s = d.session as { id?: string } | undefined;
      return s?.id ?? null;
    },
    [load],
  );
  const exportSession = useCallback((id: string, format: 'md' | 'json') => {
    const a = document.createElement('a');
    a.href = `/api/hermes/sessions/${encodeURIComponent(id)}/export?format=${format}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  return { sessions, loading, allSources, setAllSources, showArchived, setShowArchived, load, rename, remove, removeMany, pin, archive, fork, exportSession };
}

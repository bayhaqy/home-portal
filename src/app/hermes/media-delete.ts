// Shared logic for deleting media from the Hermes "Berkas" / "Galeri" tabs: which items can really be
// deleted from the server, the DELETE calls, and the selection / long-press hooks.
import { useCallback, useRef, useState } from 'react';
import { isLocalPath } from './media';

export const DELETE_WARNING = 'Berkas dihapus dari laptop server dan tidak bisa dikembalikan.';

export type DelTarget = { type: 'hermes'; path: string } | { type: 'camera'; id: number };

/** Local file path behind a media reference, or null for data: URIs, remote https and anything else. */
export function hermesPathOf(ref: string): string | null {
  const r = ref.trim();
  if (isLocalPath(r)) return r;
  const m = /^\/api\/hermes\/media\?path=([^&]+)/.exec(r);
  if (m) {
    try {
      return decodeURIComponent(m[1] ?? '');
    } catch {
      return null;
    }
  }
  return null;
}

export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1).replace('.', ',')} GB` : `${Math.round(mb)} MB`;
}

/** Delete one item on the server. 404 counts as "already gone". */
export async function deleteTarget(t: DelTarget): Promise<{ ok: boolean; freed: number; outside?: boolean }> {
  const url = t.type === 'camera' ? `/api/camera/events/${t.id}` : `/api/hermes/media?path=${encodeURIComponent(t.path)}`;
  try {
    const res = await fetch(url, { method: 'DELETE', cache: 'no-store' });
    if (res.status === 404) return { ok: true, freed: 0 };
    if (res.status === 403) {
      const o = (await res.clone().json().catch(() => null)) as { outside?: boolean } | null;
      return { ok: false, freed: 0, outside: !!o?.outside };
    }
    if (!res.ok) return { ok: false, freed: 0 };
    const j = (await res.json().catch(() => null)) as { freed?: number } | null;
    return { ok: true, freed: typeof j?.freed === 'number' ? j.freed : 0 };
  } catch {
    return { ok: false, freed: 0 };
  }
}

export interface DelItem {
  key: string;
  del: DelTarget | null;
}
export interface DelResult {
  /** keys to drop from the view (deleted, already gone, or hidden) */
  removed: string[];
  deleted: number;
  hidden: number;
  failed: number;
  /** failed because the file lives outside Hermes' own folders (not deletable from the portal) */
  outside: number;
  freed: number;
}

/** Delete the deletable items (4 at a time) and "hide" the rest (session-local, nothing on disk). */
export async function removeItems(items: DelItem[]): Promise<DelResult> {
  const out: DelResult = { removed: [], deleted: 0, hidden: 0, failed: 0, outside: 0, freed: 0 };
  const real = items.filter((i) => i.del);
  for (const i of items) {
    if (!i.del) {
      out.removed.push(i.key);
      out.hidden++;
    }
  }
  let next = 0;
  const worker = async () => {
    while (next < real.length) {
      const i = real[next++]!;
      const r = await deleteTarget(i.del!);
      if (r.ok) {
        out.removed.push(i.key);
        out.deleted++;
        out.freed += r.freed;
      } else {
        out.failed++;
        if (r.outside) out.outside++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, real.length) }, worker));
  return out;
}

/** Selection mode state: `on` is separate from the set so "Pilih" can be active with 0 chosen. */
export function useSelection() {
  const [on, setOn] = useState(false);
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const enter = useCallback((key?: string) => {
    setOn(true);
    if (key) setSel((s) => new Set(s).add(key));
  }, []);
  const exit = useCallback(() => {
    setOn(false);
    setSel(new Set());
  }, []);
  const toggle = useCallback(
    (key: string) =>
      setSel((s) => {
        const n = new Set(s);
        if (n.has(key)) n.delete(key);
        else n.add(key);
        return n;
      }),
    [],
  );
  const setAll = useCallback((keys: string[]) => setSel(new Set(keys)), []);
  const drop = useCallback(
    (keys: string[]) =>
      setSel((s) => {
        const n = new Set(s);
        keys.forEach((k) => n.delete(k));
        return n;
      }),
    [],
  );
  return { on, sel, enter, exit, toggle, setAll, drop };
}

/** Touch long-press (500 ms). Returns pointer handlers + `consumed()` to swallow the click that follows. */
export function useLongPress(cb: () => void, ms = 500) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const origin = useRef({ x: 0, y: 0 });
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      fired.current = false;
      origin.current = { x: e.clientX, y: e.clientY };
      clear();
      timer.current = setTimeout(() => {
        fired.current = true;
        cb();
        try {
          navigator.vibrate?.(15);
        } catch {
          /* optional */
        }
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (timer.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      if (fired.current) e.preventDefault(); // no OS menu after a long-press
    },
    consumed: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}

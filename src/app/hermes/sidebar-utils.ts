// Pure helpers for SessionSidebar (kept separate so they can be unit-tested with plain node).
import type { SidebarSession } from '@/lib/hermes-run-types';

export type SidebarGroupLabel = 'Disematkan' | 'Hari ini' | 'Kemarin' | '7 hari terakhir' | 'Lebih lama' | 'Arsip';
const ORDER: SidebarGroupLabel[] = ['Disematkan', 'Hari ini', 'Kemarin', '7 hari terakhir', 'Lebih lama', 'Arsip'];
const TZ = 'Asia/Jakarta';

/** Hermes gives seconds; tolerate milliseconds too. */
export function toMs(ts?: number | null): number {
  if (!ts) return 0;
  return ts > 1e12 ? ts : ts * 1000;
}

function dayKey(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
}

export function groupSidebarSessions(
  list: SidebarSession[],
  opts: { showArchived: boolean; now?: number },
): { label: SidebarGroupLabel; sessions: SidebarSession[] }[] {
  const now = opts.now ?? Date.now();
  const today = dayKey(now);
  const yesterday = dayKey(now - 86400_000);
  const g: Record<SidebarGroupLabel, SidebarSession[]> = {
    Disematkan: [],
    'Hari ini': [],
    Kemarin: [],
    '7 hari terakhir': [],
    'Lebih lama': [],
    Arsip: [],
  };
  const sorted = [...list].sort((a, b) => toMs(b.lastActive) - toMs(a.lastActive));
  for (const s of sorted) {
    if (s.archived) {
      if (opts.showArchived) g.Arsip.push(s);
      continue;
    }
    if (s.pinned) {
      g.Disematkan.push(s);
      continue;
    }
    const ms = toMs(s.lastActive);
    const k = dayKey(ms);
    if (k === today) g['Hari ini'].push(s);
    else if (k === yesterday) g.Kemarin.push(s);
    else if (now - ms < 7 * 86400_000) g['7 hari terakhir'].push(s);
    else g['Lebih lama'].push(s);
  }
  return ORDER.filter((l) => g[l].length).map((label) => ({ label, sessions: g[label] }));
}

export function filterSessions(list: SidebarSession[], q: string): SidebarSession[] {
  const n = q.trim().toLowerCase();
  if (!n) return list;
  return list.filter((s) => (s.title || '').toLowerCase().includes(n));
}

export function relTimeMs(ms: number, now = Date.now()): string {
  if (!ms) return '';
  const diff = (now - ms) / 1000;
  if (diff < 45) return 'baru saja';
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))} mnt lalu`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} hari lalu`;
  return new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: TZ });
}

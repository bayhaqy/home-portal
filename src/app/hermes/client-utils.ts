// Small browser-side helpers for HermesClient (storage, credential pre-check).

export function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
export function lsSet(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage blocked */
  }
}

export const LS = {
  panelHidden: 'hermes-panel-hidden',
  panelTab: 'hermes-panel-tab',
  panelWidth: 'hermes-panel-w',
  sidebar: 'hermes-sidebar-collapsed',
  model: 'hermes-model',
  locks: 'hermes-model-locks',
  unread: 'hermes-unread',
};

export function readLocks(): Record<string, string> {
  try {
    const o = JSON.parse(lsGet(LS.locks) ?? '{}') as unknown;
    return o && typeof o === 'object' ? (o as Record<string, string>) : {};
  } catch {
    return {};
  }
}
export function writeLocks(m: Record<string, string>) {
  const keys = Object.keys(m);
  const trimmed = keys.length > 200 ? Object.fromEntries(keys.slice(-200).map((k) => [k, m[k] ?? ''])) : m;
  lsSet(LS.locks, JSON.stringify(trimmed));
}

export function readUnread(): Record<string, boolean> {
  try {
    const a = JSON.parse(lsGet(LS.unread) ?? '[]') as unknown;
    return Array.isArray(a) ? Object.fromEntries((a as unknown[]).filter((x): x is string => typeof x === 'string').map((x) => [x, true])) : {};
  } catch {
    return {};
  }
}
export function writeUnread(m: Record<string, boolean>) {
  lsSet(LS.unread, JSON.stringify(Object.keys(m).filter((k) => m[k]).slice(-100)));
}

export async function postJson(url: string, body: unknown, method = 'POST'): Promise<{ ok: boolean; status: number; headers: Headers; data: Record<string, unknown> }> {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, headers: res.headers, data };
}

export function strHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const MARKER_SEEN_KEY = 'hermes-cred-markers';
export function markerSeen(id: string): boolean {
  try {
    const arr = JSON.parse(sessionStorage.getItem(MARKER_SEEN_KEY) ?? '[]') as unknown;
    return Array.isArray(arr) && arr.includes(id);
  } catch {
    return false;
  }
}
export function markMarkerSeen(id: string) {
  try {
    const arr = JSON.parse(sessionStorage.getItem(MARKER_SEEN_KEY) ?? '[]') as unknown;
    const list = Array.isArray(arr) ? (arr as string[]).filter((x) => typeof x === 'string') : [];
    if (!list.includes(id)) list.push(id);
    sessionStorage.setItem(MARKER_SEEN_KEY, JSON.stringify(list.slice(-100)));
  } catch {
    /* storage blocked */
  }
}

export interface CredCheck {
  found: boolean;
  site: { origin: string | null; hint: string };
  hermes: { status: string; match: boolean };
  bitwarden: { status: string; match: boolean | null; shared: boolean | null };
}

export async function checkCredential(site: string): Promise<CredCheck | null> {
  try {
    const res = await fetch(`/api/hermes/credentials/check?site=${encodeURIComponent(site)}`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    return (await res.json()) as CredCheck;
  } catch {
    return null;
  }
}

export const STARTERS: { title: string; text: string }[] = [
  { title: 'Putar musik di YouTube', text: 'Buka YouTube dan putar playlist lagu pop Indonesia terbaru.' },
  { title: 'Cek kesehatan laptop', text: 'Cek penggunaan CPU, RAM, dan sisa disk di laptop ini, lalu beri ringkasan singkat.' },
  { title: 'Ringkas berita', text: 'Ringkas 5 berita teknologi terpenting hari ini beserta sumbernya.' },
  { title: 'Bersihkan file sementara', text: 'Buat skrip PowerShell yang aman untuk membersihkan folder Temp, tampilkan dulu sebelum dijalankan.' },
];

// Body parsing for create/edit (not a route).
import type { RawItem, Folder } from '@/lib/bitwarden';
import { validBwId } from '@/lib/bitwarden';

export interface ItemPatch {
  type?: 'login' | 'note';
  name?: string;
  folderId?: string | null;
  favorite?: boolean;
  notes?: string | null;
  username?: string | null;
  password?: string | null;
  totp?: string | null;
  /** string = new/changed URI; {keep:n} = keep existing URI #n unchanged (the browser only sees a sanitized form). */
  uris?: (string | { keep: number })[];
}

/**
 * Validate a create/edit body. A key that is ABSENT means "unchanged" (edit),
 * so secrets the browser never received are kept server-side.
 */
export function parsePatch(b: Record<string, unknown>, folders: Folder[], creating: boolean): ItemPatch | string {
  const p: ItemPatch = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  const optStr = (k: string, max: number): string | null | undefined | false => {
    if (!has(k)) return undefined;
    const v = b[k];
    if (v === null) return null;
    if (typeof v !== 'string' || v.length > max) return false;
    return v === '' ? null : v;
  };
  if (creating) {
    if (b.type !== 'login' && b.type !== 'note') return 'Jenis item tidak valid.';
    p.type = b.type;
  }
  if (creating || has('name')) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 200 || /[\r\n\0]/.test(name)) return 'Nama wajib diisi (maks. 200 karakter, satu baris).';
    p.name = name;
  }
  if (has('folderId')) {
    const f = b.folderId;
    if (f === null || f === '') p.folderId = null;
    else if (typeof f === 'string' && validBwId(f) && folders.some((x) => x.id === f)) p.folderId = f;
    else return 'Folder tidak valid.';
  }
  if (has('favorite')) p.favorite = b.favorite === true;
  const checks: [keyof ItemPatch, number, string][] = [
    ['notes', 10_000, 'Catatan terlalu panjang.'],
    ['username', 500, 'Username terlalu panjang.'],
    ['password', 1_000, 'Password terlalu panjang.'],
    ['totp', 1_000, 'Kunci TOTP terlalu panjang.'],
  ];
  for (const [k, max, msg] of checks) {
    const v = optStr(k, max);
    if (v === false) return msg;
    if (v !== undefined) (p as Record<string, unknown>)[k] = v;
  }
  if (has('uris')) {
    if (!Array.isArray(b.uris) || b.uris.length > 20) return 'Daftar URI tidak valid (maks. 20).';
    const uris: (string | { keep: number })[] = [];
    for (const u of b.uris) {
      if (u && typeof u === 'object' && Number.isInteger((u as { keep?: unknown }).keep)) {
        const n = (u as { keep: number }).keep;
        if (n < 0 || n > 99) return 'URI tidak valid.';
        uris.push({ keep: n });
        continue;
      }
      if (typeof u !== 'string' || u.length > 2000 || /[\r\n\0]/.test(u)) return 'URI tidak valid.';
      if (u.trim()) uris.push(u.trim());
    }
    p.uris = uris;
  }
  return p;
}

export function applyPatch(obj: RawItem | Record<string, unknown>, p: ItemPatch, kind: 'login' | 'note' | string): void {
  const o = obj as Record<string, unknown>;
  if (p.name !== undefined) o.name = p.name;
  if (p.folderId !== undefined) o.folderId = p.folderId;
  if (p.favorite !== undefined) o.favorite = p.favorite;
  if (p.notes !== undefined) o.notes = p.notes;
  if (kind === 'login') {
    const login = (o.login && typeof o.login === 'object' ? o.login : {}) as Record<string, unknown>;
    if (p.username !== undefined) login.username = p.username;
    if (p.password !== undefined) login.password = p.password;
    if (p.totp !== undefined) login.totp = p.totp;
    if (p.uris !== undefined) {
      const prev = Array.isArray(login.uris) ? (login.uris as { uri?: string | null; match?: number | null }[]) : [];
      // Keep the match setting of URIs that are unchanged.
      const next: { match: number | null; uri: string }[] = [];
      for (const u of p.uris) {
        if (typeof u === 'string') next.push({ match: null, uri: u });
        else {
          const old = prev[u.keep];
          if (old && typeof old.uri === 'string') next.push({ match: old.match ?? null, uri: old.uri });
        }
      }
      login.uris = next;
    }
    o.login = login;
  }
}

// Bitwarden -> Hermes vault sharing.
//
// A Bitwarden item the owner chooses is COPIED into Hermes' own encrypted
// vault through the existing bridge (hermes-vault.ts: secrets over the Python
// child's stdin only), so Hermes' browser_vault tool can fill it server-side
// and the model never sees the secret. The portal DB keeps only a mapping
// (bitwarden id -> hermes handle + bitwarden revisionDate at last sync), no
// secrets. Hermes' vault has no in-place update: re-sync = add new + remove
// old (vaultReplace), so the handle changes and the mapping is updated.
import { getDb } from './db';
import type { RawItem } from './bitwarden';
import { kindOf } from './bitwarden';
import { parseVaultBody, vaultAdd, vaultRemove, vaultReplace, type VaultAddInput, type VaultItem } from './hermes-vault';

export interface HermesLink {
  bwId: string;
  hermesId: string;
  kind: string;
  label: string;
  origin: string | null;
  bwRevision: string | null;
  syncedAt: string;
  sharedBy: string | null;
}

let tableReady = false;

function db() {
  const d = getDb();
  if (!tableReady) {
    d.exec(`CREATE TABLE IF NOT EXISTS vault_hermes_links (
      bw_id TEXT PRIMARY KEY,
      hermes_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      origin TEXT,
      bw_revision TEXT,
      synced_at TEXT NOT NULL,
      shared_by TEXT
    )`);
    tableReady = true;
  }
  return d;
}

// node:sqlite rows are null-prototype objects -> map to plain objects.
function toLink(r: Record<string, unknown>): HermesLink {
  return {
    bwId: String(r.bw_id),
    hermesId: String(r.hermes_id),
    kind: String(r.kind),
    label: String(r.label),
    origin: r.origin == null ? null : String(r.origin),
    bwRevision: r.bw_revision == null ? null : String(r.bw_revision),
    syncedAt: String(r.synced_at),
    sharedBy: r.shared_by == null ? null : String(r.shared_by),
  };
}

export function listLinks(): HermesLink[] {
  try {
    return (db().prepare('SELECT * FROM vault_hermes_links ORDER BY label COLLATE NOCASE').all() as Record<string, unknown>[]).map(toLink);
  } catch {
    return [];
  }
}

export function getLink(bwId: string): HermesLink | null {
  const r = db().prepare('SELECT * FROM vault_hermes_links WHERE bw_id = ?').get(bwId) as Record<string, unknown> | undefined;
  return r ? toLink(r) : null;
}

export function sharedIds(): Set<string> {
  return new Set(listLinks().map((l) => l.bwId));
}

function saveLink(l: HermesLink): void {
  db()
    .prepare(
      `INSERT INTO vault_hermes_links (bw_id, hermes_id, kind, label, origin, bw_revision, synced_at, shared_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(bw_id) DO UPDATE SET hermes_id = excluded.hermes_id, kind = excluded.kind, label = excluded.label,
         origin = excluded.origin, bw_revision = excluded.bw_revision, synced_at = excluded.synced_at, shared_by = excluded.shared_by`,
    )
    .run(l.bwId, l.hermesId, l.kind, l.label, l.origin, l.bwRevision, l.syncedAt, l.sharedBy);
}

function deleteLink(bwId: string): void {
  db().prepare('DELETE FROM vault_hermes_links WHERE bw_id = ?').run(bwId);
}

/** http(s) origins of a login item's URIs (candidates for the Hermes origin). */
export function loginOrigins(it: RawItem): string[] {
  const out: string[] = [];
  for (const u of it.login?.uris ?? []) {
    const raw = (u?.uri ?? '').trim();
    if (!raw) continue;
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !out.includes(url.origin)) out.push(url.origin);
    } catch {
      /* not a web URI */
    }
  }
  return out;
}

export function hermesKindFor(it: RawItem): 'login' | 'payment' | 'address' | null {
  const k = kindOf(it.type);
  return k === 'login' ? 'login' : k === 'card' ? 'payment' : k === 'identity' ? 'address' : null;
}

function identifierType(id: string): 'email' | 'username' | 'phone' {
  if (/^[^\s@]+@[^\s@]+$/.test(id)) return 'email';
  if (/^\+?[\d\s().-]{6,}$/.test(id)) return 'phone';
  return 'username';
}

/**
 * Build the Hermes vault input from a decrypted Bitwarden item, validated with
 * the same parser the Hermes vault API uses. Returns an Indonesian error string on failure.
 */
export function buildHermesInput(it: RawItem, originIn: string | null): VaultAddInput | string {
  const kind = hermesKindFor(it);
  if (!kind) return 'Jenis item ini tidak bisa dipakai Hermes (hanya login, kartu, identitas/alamat).';
  const label = (it.name || 'Item').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 80) || 'Item';
  let origin = originIn?.trim() || '';
  if (!origin && kind === 'login') origin = loginOrigins(it)[0] ?? '';
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  let secret: Record<string, string>;
  if (kind === 'login') {
    const username = s(it.login?.username).trim();
    if (!username) return 'Item ini tidak punya username.';
    if (!s(it.login?.password)) return 'Item ini tidak punya password.';
    secret = {
      identifier_type: identifierType(username),
      identifier: username,
      password: s(it.login?.password),
      ...(s(it.login?.totp).trim() ? { otp_secret: s(it.login?.totp).trim() } : {}),
    };
  } else if (kind === 'payment') {
    const c = it.card ?? null;
    let year = s(c?.expYear).trim();
    if (/^\d{2}$/.test(year)) year = `20${year}`;
    const month = s(c?.expMonth).trim();
    secret = {
      card_number: s(c?.number).replace(/\s+/g, ''),
      cardholder_name: s(c?.cardholderName).trim(),
      exp_month: /^\d$/.test(month) ? `0${month}` : month,
      exp_year: year,
      cvc: s(c?.code).trim(),
    };
  } else {
    const i = it.identity ?? {};
    secret = {
      address_line1: s(i.address1).trim(),
      address_line2: [s(i.address2).trim(), s(i.address3).trim()].filter(Boolean).join(', '),
      city: s(i.city).trim(),
      state: s(i.state).trim(),
      postal_code: s(i.postalCode).trim(),
      country: s(i.country).trim(),
    };
  }
  return parseVaultBody({ kind, label, origin, secret });
}

function nowIso(): string {
  return new Date().toISOString();
}

export async function shareItem(
  it: RawItem,
  origin: string | null,
  actor: string,
): Promise<{ link: HermesLink; replaced: boolean } | { error: string }> {
  const input = buildHermesInput(it, origin);
  if (typeof input === 'string') return { error: input };
  const existing = getLink(it.id);
  let r: { item: VaultItem } | { error: string };
  let replaced = false;
  if (existing) {
    r = await vaultReplace(existing.hermesId, input);
    if ('error' in r && r.error === 'not_found') r = await vaultAdd(input);
    else replaced = !('error' in r);
  } else {
    r = await vaultAdd(input);
  }
  if ('error' in r) return { error: r.error };
  const link: HermesLink = {
    bwId: it.id,
    hermesId: r.item.id,
    kind: input.kind,
    label: input.label,
    origin: input.origin,
    bwRevision: typeof it.revisionDate === 'string' ? it.revisionDate : null,
    syncedAt: nowIso(),
    sharedBy: actor,
  };
  saveLink(link);
  return { link, replaced };
}

/** Re-copy the current Bitwarden values (keeps the chosen origin). */
export async function resyncItem(it: RawItem, actor: string): Promise<{ link: HermesLink } | { error: string }> {
  const existing = getLink(it.id);
  if (!existing) return { error: 'Item ini belum dibagikan ke Hermes.' };
  const r = await shareItem(it, existing.origin, actor);
  return 'error' in r ? r : { link: r.link };
}

export async function revokeLink(bwId: string): Promise<{ link: HermesLink; removed: boolean } | { error: string }> {
  const existing = getLink(bwId);
  if (!existing) return { error: 'Item ini tidak dibagikan ke Hermes.' };
  const r = await vaultRemove(existing.hermesId);
  if ('error' in r) return { error: r.error };
  deleteLink(bwId);
  return { link: existing, removed: r.removed };
}

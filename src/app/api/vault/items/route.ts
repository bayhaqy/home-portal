import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { createItem, itemTemplate, listItems, toMeta } from '@/lib/bitwarden';
import { listLinks } from '@/lib/vault-hermes';
import { NO_STORE, auditName, bwErrorResponse, readJson, requireWriteAuth, vaultAudit, vaultGuard } from '../_shared';
import { applyPatch, parsePatch } from '../_items';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/vault/items[?refresh=1] — METADATA ONLY (no passwords/notes/card numbers). */
export async function GET(req: NextRequest) {
  const g = vaultGuard(req);
  if (g.res) return g.res;
  try {
    const { items, folders } = await listItems(req.nextUrl.searchParams.get('refresh') === '1');
    const links = listLinks();
    const shared = new Set(links.map((l) => l.bwId));
    const rev = new Map(links.map((l) => [l.bwId, l.bwRevision]));
    const meta = items
      .map((it) => {
        const m = toMeta(it, folders, shared);
        return { ...m, needsSync: m.sharedWithHermes ? rev.get(m.id) !== m.revisionDate : false };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'id', { sensitivity: 'base' }));
    return NextResponse.json(
      { items: meta, folders: folders.map((f) => ({ id: f.id ?? null, name: String(f.name) })) },
      { headers: NO_STORE },
    );
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

/** POST /api/vault/items — create a login or secure note (encoded JSON via stdin). */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const step = requireWriteAuth(req, g.user);
  if (step) return step;
  const body = await readJson(req);
  try {
    const { folders } = await listItems();
    const patch = parsePatch(body, folders, true, reqT(req));
    if (typeof patch === 'string') return NextResponse.json({ error: patch }, { status: 400 });
    const obj = await itemTemplate();
    // Overwrite every template sample value.
    Object.assign(obj, {
      organizationId: null,
      collectionIds: null,
      folderId: null,
      name: '',
      notes: null,
      favorite: false,
      fields: [],
      login: null,
      secureNote: null,
      card: null,
      identity: null,
      reprompt: 0,
    });
    if (patch.type === 'login') {
      obj.type = 1;
      obj.login = { uris: [], username: null, password: null, totp: null };
    } else {
      obj.type = 2;
      obj.secureNote = { type: 0 };
    }
    applyPatch(obj, patch, patch.type ?? 'note');
    const created = await createItem(obj);
    vaultAudit(req, g.user, 'vault.create', `name="${auditName(created.name)}" type=${patch.type}`);
    return NextResponse.json({ id: created.id }, { status: 201 });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

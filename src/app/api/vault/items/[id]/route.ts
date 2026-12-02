import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { deleteItem, editItem, getItem, kindOf, listItems, validBwId } from '@/lib/bitwarden';
import { getLink, resyncItem, revokeLink } from '@/lib/vault-hermes';
import { auditName, bwErrorResponse, readJson, requireStepUp, requireWriteAuth, vaultAudit, vaultGuard } from '../../_shared';
import { applyPatch, parsePatch } from '../../_items';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * PUT /api/vault/items/:id — edit. Only keys present in the body change;
 * absent keys (e.g. a password the browser never saw) are kept as-is.
 * Login + secure note fields; for card/identity only name/folder/favorite/notes.
 * If the item is shared with Hermes it is re-synced automatically.
 */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validBwId(id)) return NextResponse.json({ error: reqT(req)('vault.err.bad_id') }, { status: 400 });
  const step = requireWriteAuth(req, g.user);
  if (step) return step;
  const body = await readJson(req);
  delete body.type;
  try {
    const { folders } = await listItems();
    const patch = parsePatch(body, folders, false, reqT(req));
    if (typeof patch === 'string') return NextResponse.json({ error: patch }, { status: 400 });
    const current = structuredClone(await getItem(id, true));
    const kind = kindOf(current.type);
    if (kind !== 'login' && (patch.username !== undefined || patch.password !== undefined || patch.totp !== undefined || patch.uris !== undefined)) {
      return NextResponse.json({ error: reqT(req)('vault.err.login_only') }, { status: 400 });
    }
    applyPatch(current, patch, kind);
    const updated = await editItem(id, current);
    const changed = Object.keys(patch).join(',');
    vaultAudit(req, g.user, 'vault.update', `name="${auditName(updated.name)}" fields=${changed || '-'}`);
    let hermes: { resynced: boolean; error?: string } | null = null;
    if (getLink(id)) {
      const r = await resyncItem(updated, g.user.username);
      if ('error' in r) {
        hermes = { resynced: false, error: r.error };
      } else {
        hermes = { resynced: true };
        vaultAudit(req, g.user, 'vault.hermes.resync', `name="${auditName(updated.name)}" handle=${r.link.hermesId} auto=1`, 'warning');
      }
    }
    return NextResponse.json({ ok: true, hermes });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

/** DELETE /api/vault/items/:id — move to Bitwarden trash; also removes the Hermes copy if shared. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validBwId(id)) return NextResponse.json({ error: reqT(req)('vault.err.bad_id') }, { status: 400 });
  const step = requireStepUp(req, g.user);
  if (step) return step;
  try {
    const it = await getItem(id);
    await deleteItem(id);
    vaultAudit(req, g.user, 'vault.delete', `name="${auditName(it.name)}" trash=1`, 'warning');
    let hermesRevoked = false;
    let hermesError: string | undefined;
    if (getLink(id)) {
      const r = await revokeLink(id);
      if ('error' in r) hermesError = r.error;
      else {
        hermesRevoked = true;
        vaultAudit(req, g.user, 'vault.hermes.revoke', `name="${auditName(it.name)}" handle=${r.link.hermesId} auto=1`, 'warning');
      }
    }
    return NextResponse.json({ ok: true, hermesRevoked, hermesError });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

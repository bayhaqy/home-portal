import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { getItem, isUnlocked, listItems, validBwId } from '@/lib/bitwarden';
import { vaultList, type VaultItem } from '@/lib/hermes-vault';
import { listLinks, loginOrigins, revokeLink, shareItem, resyncItem, getLink, hermesKindFor } from '@/lib/vault-hermes';
import { NO_STORE, auditName, bwErrorResponse, readJson, requireStepUp, requireWriteAuth, vaultAudit, vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/vault/hermes — items shared with Hermes (mapping table, no secrets)
 * + Hermes-only vault items. needsSync / missingInBitwarden are only known
 * while Bitwarden is unlocked (else null).
 */
export async function GET(req: NextRequest) {
  const g = vaultGuard(req);
  if (g.res) return g.res;
  const links = listLinks();
  let current: Map<string, string | null> | null = null;
  if (isUnlocked()) {
    try {
      const { items } = await listItems();
      current = new Map(items.map((i) => [i.id, typeof i.revisionDate === 'string' ? i.revisionDate : null]));
    } catch {
      current = null;
    }
  }
  const hv = await vaultList();
  const hermesItems: VaultItem[] | null = 'error' in hv ? null : hv.items;
  const hermesIds = new Set((hermesItems ?? []).map((i) => i.id));
  const linkedHermes = new Set(links.map((l) => l.hermesId));
  const out = links.map((l) => ({
    ...l,
    needsSync: current ? (current.has(l.bwId) ? current.get(l.bwId) !== l.bwRevision : null) : null,
    missingInBitwarden: current ? !current.has(l.bwId) : null,
    missingInHermes: hermesItems ? !hermesIds.has(l.hermesId) : null,
  }));
  return NextResponse.json(
    {
      unlocked: isUnlocked(),
      links: out,
      hermesOnly: (hermesItems ?? []).filter((i) => !linkedHermes.has(i.id)),
      hermesError: 'error' in hv ? hv.error : null,
    },
    { headers: NO_STORE },
  );
}

/**
 * POST /api/vault/hermes {action:'share'|'resync'|'revoke'|'origins', id, origin?}
 *  - origins: candidate http(s) origins for an item (no secrets)
 *  - share:   copy the Bitwarden item into Hermes' own vault (secret via stdin only)
 *  - resync:  replace the Hermes copy with current Bitwarden values (handle changes)
 *  - revoke:  remove the Hermes copy (works while Bitwarden is locked)
 */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const action = typeof body.action === 'string' ? body.action : '';
  const id = typeof body.id === 'string' ? body.id : '';
  if (!validBwId(id)) return NextResponse.json({ error: reqT(req)('vault.err.bad_id') }, { status: 400 });
  try {
    if (action === 'origins') {
      const it = await getItem(id);
      return NextResponse.json({ origins: loginOrigins(it), kind: hermesKindFor(it), link: getLink(id) }, { headers: NO_STORE });
    }
    // Revoke (removal) keeps the TOTP step-up; share/resync only need the same-session unlock.
    const step = action === 'revoke' ? requireStepUp(req, g.user) : requireWriteAuth(req, g.user);
    if (step) return step;
    if (action === 'revoke') {
      const r = await revokeLink(id);
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
      vaultAudit(req, g.user, 'vault.hermes.revoke', `name="${auditName(r.link.label)}" handle=${r.link.hermesId}`, 'warning');
      return NextResponse.json({ ok: true, removed: r.removed });
    }
    if (action === 'share' || action === 'resync') {
      const it = await getItem(id, true);
      if (action === 'resync') {
        const r = await resyncItem(it, g.user.username);
        if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
        vaultAudit(req, g.user, 'vault.hermes.resync', `name="${auditName(it.name)}" handle=${r.link.hermesId}`, 'warning');
        return NextResponse.json({ ok: true, link: r.link });
      }
      const origin = typeof body.origin === 'string' ? body.origin.slice(0, 500) : null;
      const r = await shareItem(it, origin, g.user.username);
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
      vaultAudit(
        req,
        g.user,
        'vault.hermes.share',
        `name="${auditName(it.name)}" kind=${r.link.kind} origin=${r.link.origin ?? '-'} handle=${r.link.hermesId}`,
        'warning',
      );
      return NextResponse.json({ ok: true, link: r.link });
    }
    return NextResponse.json({ error: reqT(req)('vault.err.bad_action') }, { status: 400 });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

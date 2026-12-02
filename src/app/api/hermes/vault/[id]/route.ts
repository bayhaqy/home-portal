import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, requireVaultMfa } from '@/lib/hermes';
import { parseVaultBody, validVaultId, vaultRemove, vaultReplace } from '@/lib/hermes-vault';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * PUT /api/hermes/vault/:id — replace an item (Hermes' vault has no in-place
 * update: a new item is added and the old one removed, so the handle changes).
 */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validVaultId(id)) return NextResponse.json({ error: tr('hermes.api.bad_id') }, { status: 400 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const mfa = await requireVaultMfa(req, g.user, body?.code);
  if (mfa) return mfa;
  const input = parseVaultBody(body);
  if (typeof input === 'string') return NextResponse.json({ error: input }, { status: 400 });
  const r = await vaultReplace(id, input);
  if ('error' in r) {
    return NextResponse.json(
      { error: r.error === 'not_found' ? tr('hermes.api.item_nf') : r.error },
      { status: r.error === 'not_found' ? 404 : 400 },
    );
  }
  hermesAudit(req, g.user, 'hermes.vault.update', `name="${r.item.label}" kind=${r.item.kind} old=${id} new=${r.item.id}`, 'warning');
  return NextResponse.json({ item: r.item });
}

/** DELETE /api/hermes/vault/:id {code} */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const { id } = await params;
  if (!validVaultId(id)) return NextResponse.json({ error: tr('hermes.api.bad_id') }, { status: 400 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const mfa = await requireVaultMfa(req, g.user, body?.code);
  if (mfa) return mfa;
  const label = typeof body?.label === 'string' ? body.label.slice(0, 80) : '';
  const r = await vaultRemove(id);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 502 });
  if (!r.removed) return NextResponse.json({ error: tr('hermes.api.item_nf') }, { status: 404 });
  hermesAudit(req, g.user, 'hermes.vault.delete', `name="${label || '-'}" handle=${id}`, 'warning');
  return NextResponse.json({ removed: true });
}

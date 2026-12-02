import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard, requireVaultMfa } from '@/lib/hermes';
import { parseVaultBody, vaultAdd, vaultList } from '@/lib/hermes-vault';
import { unlockedBySameSession } from '../../vault/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/hermes/vault — metadata only (never secret values). */
export async function GET(req: NextRequest) {
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const r = await vaultList();
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ items: r.items, mfaEnabled: Number(g.user.mfa_enabled) === 1 });
}

/**
 * POST /api/hermes/vault {kind,label,origin,secret,code?} — add an item to Hermes' vault.
 * No TOTP while Bitwarden is unlocked by this same portal session (that unlock
 * already required master password + TOTP); otherwise one fresh portal TOTP.
 */
export async function POST(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (Number(g.user.mfa_enabled) !== 1) {
    return NextResponse.json({ error: tr('hermes.api.mfa_vault'), code: 'mfa_required' }, { status: 403 });
  }
  const mfa = unlockedBySameSession(g.user) ? null : await requireVaultMfa(req, g.user, body?.code);
  if (mfa) return mfa;
  const input = parseVaultBody(body);
  if (typeof input === 'string') return NextResponse.json({ error: input }, { status: 400 });
  const r = await vaultAdd(input);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  hermesAudit(req, g.user, 'hermes.vault.create', `name="${r.item.label}" kind=${r.item.kind} origin=${r.item.origin ?? '-'} handle=${r.item.id}`, 'warning');
  return NextResponse.json({ item: r.item }, { status: 201 });
}

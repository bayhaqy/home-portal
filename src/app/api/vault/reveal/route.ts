import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { fieldValue, getItem, getTotp, validBwId, validRevealField } from '@/lib/bitwarden';
import { NO_STORE, auditName, bwErrorResponse, readJson, requireStepUp, vaultAudit, vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/vault/reveal {id, field, purpose: 'show'|'copy'} -> {value}
 * One value per call; needs a portal TOTP verified within the last 5 minutes.
 * Audited with item name + field only (never the value).
 */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const id = typeof body.id === 'string' ? body.id : '';
  const field = typeof body.field === 'string' ? body.field : '';
  const purpose = body.purpose === 'copy' ? 'copy' : 'show';
  if (!validBwId(id) || !validRevealField(field)) {
    return NextResponse.json({ error: reqT(req)('vault.err.bad_request') }, { status: 400 });
  }
  const step = requireStepUp(req, g.user);
  if (step) return step;
  try {
    const it = await getItem(id);
    let value: string | null;
    if (field === 'totp') {
      if (!it.login?.totp) return NextResponse.json({ error: reqT(req)('vault.err.no_totp') }, { status: 404 });
      value = await getTotp(id);
    } else {
      value = fieldValue(it, field);
    }
    if (value === null) return NextResponse.json({ error: reqT(req)('vault.err.empty_field') }, { status: 404, headers: NO_STORE });
    vaultAudit(req, g.user, 'vault.reveal', `name="${auditName(it.name)}" field=${field} via=${purpose}`);
    return NextResponse.json({ value, ...(field === 'totp' ? { period: 30 } : {}) }, { headers: NO_STORE });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

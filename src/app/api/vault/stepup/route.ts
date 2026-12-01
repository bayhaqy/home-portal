import { NextRequest, NextResponse } from 'next/server';
import { STEP_UP_MS } from '@/lib/bitwarden';
import { NO_STORE, readJson, vaultGuard, verifyPortalTotp } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/vault/stepup {code} — verify a portal TOTP; opens a 5-minute window for reveal/write actions. */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const r = verifyPortalTotp(req, g.user, body.code);
  if (r) return r;
  return NextResponse.json({ ok: true, stepUpMsLeft: STEP_UP_MS }, { headers: NO_STORE });
}

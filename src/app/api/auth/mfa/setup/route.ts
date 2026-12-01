import { NextRequest, NextResponse } from 'next/server';
import { getUserById, setUserMfa } from '@/lib/db';
import { generateMfaSecret, buildOtpauthUrl } from '@/lib/mfa';
import { qrSvgDataUrl } from '@/lib/qr';
import { logAudit, auditCtx } from '@/lib/audit';
import { guard } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export async function POST(req: NextRequest) {
  const g = guard(req, { allowMfaPending: true });
  if (g.res) return g.res;
  const user = g.user;

  // Never replace the secret of an account that already has MFA on (that
  // would silently disable it). Disable first, with a valid code.
  const full = getUserById(user.id);
  if (full?.mfa_enabled) {
    return NextResponse.json(
      { error: reqT(req)('api.mfa_already_on') },
      { status: 409 },
    );
  }

  const secret = generateMfaSecret();
  setUserMfa(user.id, secret, false);
  logAudit({ userId: user.id, username: user.username, action: 'auth.mfa.setup', ...auditCtx(req) });
  const otpauthUrl = buildOtpauthUrl(secret, user.username);
  let qr: string | null = null;
  try {
    qr = qrSvgDataUrl(otpauthUrl);
  } catch {
    qr = null; // UI falls back to the manual secret
  }
  return NextResponse.json({ secret, otpauthUrl, qr });
}

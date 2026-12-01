import { NextRequest, NextResponse } from 'next/server';
import { getUserById, setUserMfa, deleteSessionsForUser } from '@/lib/db';
import { verifyMfaToken } from '@/lib/mfa';
import { verifyPassword } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';
import { checkLock, recordFailure, clearFailures, normKey } from '@/lib/rate-limit';
import { guard, tooMany } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export async function POST(req: NextRequest) {
  const g = guard(req, { allowMfaPending: true });
  if (g.res) return g.res;
  const user = g.user;
  const ctx = auditCtx(req);
  const t = reqT(req);

  const key = normKey('mfa', String(user.id));
  const lock = checkLock(key);
  if (lock.locked) {
    return tooMany(t('api.too_many_codes'), lock.retryAfterSeconds);
  }

  const body = await req.json().catch(() => null);
  const token = typeof body?.token === 'string' ? body.token : '';
  const action = body?.action === 'disable' ? 'disable' : 'enable';

  const full = getUserById(user.id);
  if (!full || !full.mfa_secret) {
    return NextResponse.json({ error: t('api.mfa_no_setup') }, { status: 400 });
  }
  if (action === 'enable' && full.mfa_enabled) {
    return NextResponse.json({ error: t('api.mfa_is_on') }, { status: 400 });
  }
  if (action === 'disable' && !full.mfa_enabled) {
    return NextResponse.json({ error: t('api.mfa_is_off') }, { status: 400 });
  }
  // MFA is mandatory, so "disable" means "reset": the account drops back into
  // the restricted enrollment state. That would let a hijacked session (plus
  // one shoulder-surfed code) bind the attacker's authenticator, so it also
  // needs the current password.
  const password = typeof body?.password === 'string' ? body.password.slice(0, 256) : '';
  const passwordOk = action === 'enable' || (!!password && verifyPassword(password, full.password_hash));
  if (!passwordOk || !verifyMfaToken(full.mfa_secret, token, `u${user.id}`)) {
    const r = recordFailure(key, 5);
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'auth.mfa.failed',
      detail: action === 'disable'
        ? `wrong ${passwordOk ? 'code' : 'password'} while resetting MFA`
        : 'wrong code while enabling MFA',
      severity: 'warning',
      ...ctx,
    });
    if (r.justLocked) return tooMany(t('api.too_many_codes'), r.retryAfterSeconds);
    return NextResponse.json(
      { error: action === 'disable' ? t('api.mfa_bad_reset') : t('api.mfa_bad_code') },
      { status: 401 },
    );
  }
  clearFailures(key);

  let revoked = 0;
  if (action === 'enable') {
    setUserMfa(user.id, full.mfa_secret, true);
  } else {
    setUserMfa(user.id, null, false);
    revoked = deleteSessionsForUser(user.id, user.sessionToken);
  }
  logAudit({
    userId: user.id,
    username: user.username,
    action: action === 'enable' ? 'auth.mfa.enabled' : 'auth.mfa.disabled',
    detail: revoked ? `${revoked} other sessions revoked` : undefined,
    severity: action === 'disable' ? 'warning' : 'info',
    ...ctx,
  });
  return NextResponse.json({ ok: true });
}

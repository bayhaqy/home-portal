import { NextRequest, NextResponse } from 'next/server';
import { getUserById, setUserPassword, deleteSessionsForUser } from '@/lib/db';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { logAudit, auditCtx } from '@/lib/audit';
import { validatePassword } from '@/lib/password-policy';
import { checkLock, recordFailure, clearFailures, normKey } from '@/lib/rate-limit';
import { guard, tooMany } from '@/lib/security';
import { reqT } from '@/lib/i18n/core';

export async function POST(req: NextRequest) {
  const g = guard(req);
  if (g.res) return g.res;
  const user = g.user;
  const ctx = auditCtx(req);
  const t = reqT(req);

  const key = normKey('pwd', String(user.id));
  const lock = checkLock(key);
  if (lock.locked) {
    return tooMany(t('api.too_many'), lock.retryAfterSeconds);
  }

  const body = await req.json().catch(() => null);
  const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

  const policy = validatePassword(newPassword, user.username, t);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });

  const full = getUserById(user.id);
  if (!full || !verifyPassword(currentPassword, full.password_hash)) {
    const r = recordFailure(key, 5);
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'auth.password.failed',
      detail: 'old password wrong',
      severity: 'warning',
      ...ctx,
    });
    if (r.justLocked) return tooMany(t('api.too_many'), r.retryAfterSeconds);
    return NextResponse.json({ error: t('api.pw_wrong') }, { status: 401 });
  }
  if (verifyPassword(newPassword, full.password_hash)) {
    return NextResponse.json({ error: t('api.pw_same') }, { status: 400 });
  }

  clearFailures(key);
  setUserPassword(user.id, hashPassword(newPassword));
  const revoked = deleteSessionsForUser(user.id, user.sessionToken);
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'auth.password.changed',
    detail: `${revoked} other sessions revoked`,
    ...ctx,
  });
  return NextResponse.json({ ok: true, revokedSessions: revoked });
}

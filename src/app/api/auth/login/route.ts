import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { getUserByUsername, createSession, deleteExpiredSessions } from '@/lib/db';
import {
  verifyPassword,
  generateSessionToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieOptions,
} from '@/lib/auth';
import { verifyMfaToken } from '@/lib/mfa';
import { logAudit, auditCtx, maybePruneAudit } from '@/lib/audit';
import { checkLock, recordFailure, clearFailures, normKey, pruneRateLimits } from '@/lib/rate-limit';
import { tooMany } from '@/lib/security';
import { captchaEnabled, isDirectLoopback, verifyCaptcha } from '@/lib/captcha';
import { reqT } from '@/lib/i18n/core';

const IP_LIMIT = 10; // failures / 15 min per IP
const USER_IP_LIMIT = 5; // failures / 15 min per (username, IP)
// Per-username lock across all IPs. Higher than the per-(user,IP) limit so a
// stranger cannot lock the owner out with 5 wrong passwords from one IP
// (lockout abuse), while a distributed guess run is still stopped.
const USER_LIMIT = 20;

// Compared against when the user does not exist, so response time does not
// reveal which usernames are real.
let dummyHash: string | null = null;
function getDummyHash(): string {
  return (dummyHash ??= bcrypt.hashSync('not-a-real-password-' + Math.random(), 10));
}

export async function POST(req: NextRequest) {
  const t = reqT(req);
  const ctx = auditCtx(req);
  const ipKey = normKey('ip', ctx.ip ?? 'unknown');

  const body = await req.json().catch(() => null);
  const username = typeof body?.username === 'string' ? body.username.trim().slice(0, 64) : '';
  const password = typeof body?.password === 'string' ? body.password.slice(0, 256) : '';
  const totp = typeof body?.totp === 'string' ? body.totp : undefined;
  const userKey = normKey('user', username || '(empty)');
  const userIpKey = normKey('userip', `${(ctx.ip ?? 'unknown').slice(0, 45)}|${(username || '(empty)').slice(0, 17)}`);

  // Already locked? Answer without touching passwords at all.
  const lock = [checkLock(ipKey), checkLock(userIpKey), checkLock(userKey)].find((l) => l.locked);
  if (lock) {
    return tooMany(t('api.too_many_failed', { min: Math.ceil(lock.retryAfterSeconds / 60) }), lock.retryAfterSeconds);
  }

  function fail(
    error: string,
    why: string,
    user?: { id: number; username: string },
  ): NextResponse {
    logAudit({
      userId: user?.id ?? null,
      username: user?.username ?? (username || null),
      action: 'auth.login.failed',
      detail: why,
      severity: 'warning',
      ...ctx,
    });
    const a = recordFailure(ipKey, IP_LIMIT);
    const c = recordFailure(userIpKey, USER_IP_LIMIT);
    const b = recordFailure(userKey, USER_LIMIT);
    const tripped = a.justLocked ? a : c.justLocked ? c : b.justLocked ? b : null;
    if (tripped) {
      logAudit({
        userId: user?.id ?? null,
        username: user?.username ?? (username || null),
        action: 'auth.login.locked',
        detail: `${a.justLocked ? 'IP' : c.justLocked ? 'username+IP' : 'username'} dikunci ${Math.ceil(tripped.retryAfterSeconds / 60)} menit setelah percobaan gagal berulang`,
        severity: 'warning',
        ...ctx,
      });
      return tooMany(t('api.too_many_failed', { min: Math.ceil(tripped.retryAfterSeconds / 60) }), tripped.retryAfterSeconds);
    }
    return NextResponse.json({ error }, { status: 401 });
  }

  // Turnstile (every login) BEFORE any password work. Direct loopback skips it. Also required on the MFA step (else sending a totp would bypass it).
  if (captchaEnabled() && !isDirectLoopback(req.headers)) {
    const cr = await verifyCaptcha(body?.captchaToken, ctx.ip);
    if (cr === 'unavailable') {
      logAudit({ username: username || null, action: 'security.captcha.unavailable', detail: 'Turnstile siteverify tidak terjangkau; login dilanjutkan (fail-open)', severity: 'warning', ...ctx });
    } else if (cr === 'invalid') {
      logAudit({ username: username || null, action: 'security.captcha.failed', detail: 'token CAPTCHA tidak valid atau kosong', severity: 'warning', ...ctx });
      return NextResponse.json({ error: t('api.captcha_failed'), captchaFailed: true }, { status: 400 });
    }
  }

  const found = getUserByUsername(username);
  const user = found && !found.disabled ? found : undefined;
  // Always run one bcrypt comparison (real or dummy hash).
  const passwordOk = verifyPassword(password, user ? user.password_hash : getDummyHash());

  if (!user || !passwordOk) {
    return fail('Invalid credentials', user ? 'wrong password' : 'unknown or disabled user', user);
  }

  if (user.mfa_enabled) {
    if (!totp) return NextResponse.json({ mfaRequired: true });
    if (!user.mfa_secret || !verifyMfaToken(user.mfa_secret, totp, `u${user.id}`)) {
      return fail('Invalid authenticator code', 'wrong authenticator code', user);
    }
  }

  clearFailures(ipKey);
  clearFailures(userIpKey);
  clearFailures(userKey);
  deleteExpiredSessions();
  pruneRateLimits();
  maybePruneAudit();

  // Fresh random token on every login (never reuse a pre-login cookie).
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000).toISOString();
  createSession(user.id, token, expiresAt, { ip: ctx.ip, userAgent: ctx.userAgent });
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'auth.login',
    detail: `role ${user.role}${user.mfa_enabled ? ', MFA' : ', TANPA MFA -> wajib daftar MFA (sesi terbatas)'}`,
    severity: user.mfa_enabled ? 'info' : 'warning',
    ...ctx,
  });

  // MFA is mandatory: without it the session is restricted to MFA enrollment.
  const mfaEnrollmentRequired = Number(user.mfa_enabled) !== 1;
  const res = NextResponse.json({ ok: true, username: user.username, role: user.role, mfaEnrollmentRequired });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(req.headers));
  return res;
}

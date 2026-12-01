import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserFromCookie, isMfaPending, type UserRow } from './auth';
import { logAudit, auditCtx } from './audit';
import { canAccess, type Permission } from './rbac';
import { reqT } from './i18n/core';

type Guard = { user: UserRow; res?: undefined } | { user?: undefined; res: NextResponse };

/**
 * Authn + authz for API routes.
 *  - no/invalid session -> 401
 *  - missing permission (or adminOnly) -> 403 + audit security.forbidden
 */
export function guard(
  req: NextRequest,
  opts: { perm?: Permission; adminOnly?: boolean; allowMfaPending?: boolean } = {},
): Guard {
  const user = getSessionUserFromCookie(req.headers.get('cookie'), { allowMfaPending: true });
  if (!user) return { res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  // MFA is mandatory: a user without MFA may only use the enrollment routes.
  if (isMfaPending(user) && !opts.allowMfaPending) {
    return {
      res: NextResponse.json(
        { error: reqT(req)('api.mfa_enrollment_required'), code: 'mfa_enrollment_required' },
        { status: 403 },
      ),
    };
  }
  const allowed =
    (!opts.adminOnly || user.role === 'admin') && (!opts.perm || canAccess(user.role, opts.perm));
  if (!allowed) {
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'security.forbidden',
      detail: `${req.method} ${req.nextUrl.pathname} (role ${user.role})`,
      severity: 'warning',
      ...auditCtx(req),
    });
    return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  return { user };
}

export function tooMany(message: string, retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: message, retryAfterSeconds },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  );
}

/** Strip secrets from a user row before returning it to a client. */
export function publicUser<T extends { mfa_secret?: unknown; password_hash?: unknown }>(
  u: T,
): Omit<T, 'mfa_secret' | 'password_hash'> {
  const { mfa_secret: _s, password_hash: _p, ...rest } = u;
  void _s;
  void _p;
  return rest;
}

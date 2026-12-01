import { NextRequest, NextResponse } from 'next/server';
import { verifyAccessJwt } from '@/lib/access';
import { getUserByEmail, createSession, deleteExpiredSessions } from '@/lib/db';
import {
  generateSessionToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieOptions,
} from '@/lib/auth';
import { logAudit, clientIp, auditCtx } from '@/lib/audit';

/**
 * Cloudflare Access auto-login. Cloudflare forwards the
 * Cf-Access-Jwt-Assertion header on every request once an Access application
 * protects this hostname. This route verifies the JWT, maps the Access email
 * to a home-app user, creates a session and redirects on.
 * Inert until CLOUDFLARE_ACCESS_TEAM_DOMAIN + CLOUDFLARE_ACCESS_AUD are set.
 */
export async function GET(req: NextRequest) {
  const rawNext = req.nextUrl.searchParams.get('next') || '/';
  const next =
    rawNext.startsWith('/') && !rawNext.startsWith('//') && !/[\\\r\n]/.test(rawNext)
      ? rawNext
      : '/';
  const loginUrl = new URL('/login', req.url);

  const assertion = req.headers.get('cf-access-jwt-assertion');
  if (!assertion) return NextResponse.redirect(loginUrl);

  // Portal MFA is mandatory. An Access login skips the portal's TOTP step, so
  // it is only honoured when the owner has declared that the Access policy
  // itself enforces MFA (e.g. IdP with MFA / hardware key) by setting
  // CLOUDFLARE_ACCESS_TRUSTED_MFA=1. Otherwise: normal password + TOTP login.
  if (process.env.CLOUDFLARE_ACCESS_TRUSTED_MFA !== '1') {
    return NextResponse.redirect(loginUrl);
  }

  const verified = await verifyAccessJwt(assertion);
  if (!verified) {
    logAudit({ action: 'auth.login.access.failed', detail: 'Invalid Access JWT', ip: clientIp(req.headers) });
    return NextResponse.redirect(loginUrl);
  }

  const user = getUserByEmail(verified.email);
  if (!user || user.disabled) {
    logAudit({
      action: 'auth.login.access.failed',
      detail: `No home user mapped to ${verified.email}`,
      ip: clientIp(req.headers),
    });
    return NextResponse.redirect(loginUrl);
  }

  deleteExpiredSessions();
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000).toISOString();
  createSession(user.id, token, expiresAt, { ip: clientIp(req.headers), userAgent: req.headers.get('user-agent') });
  logAudit({
    userId: user.id,
    username: user.username,
    action: 'auth.login.access',
    detail: `Cloudflare Access (${verified.email})`,
    ...auditCtx(req),
  });

  const res = NextResponse.redirect(new URL(next, req.url));
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(req.headers));
  return res;
}

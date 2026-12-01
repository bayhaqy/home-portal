import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import {
  getSession,
  getUserById,
  deleteSession,
  touchSession,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TRUST_MS,
} from './db';

export const SESSION_COOKIE = 'home_session';
/** Absolute session lifetime (12h) and idle timeout (2h). */
export const SESSION_MAX_AGE_SECONDS = 12 * 3600;
export const SESSION_IDLE_TIMEOUT_SECONDS = SESSION_IDLE_TIMEOUT_MS / 1000;
const TOUCH_INTERVAL_MS = 60_000;

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface UserRow {
  id: number;
  username: string;
  role: UserRole;
  email: string | null;
  mfa_enabled: number;
  disabled: number;
  created_at: string;
  /**
   * DB key of the session this user was resolved from ('h:' + sha256 of the
   * cookie). A stable per-session id; never send to clients.
   */
  sessionToken?: string;
}

export function hashPassword(pw: string): string {
  return bcrypt.hashSync(pw, 10);
}

export function verifyPassword(pw: string, hash: string): boolean {
  return bcrypt.compareSync(pw, hash);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function parseCookies(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    try {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      /* malformed cookie */
    }
  }
  return out;
}

/**
 * MFA is mandatory for every account. A user without MFA enabled can sign in
 * with the password only into a restricted "enrollment" state that reaches
 * just /settings (MFA setup/verify), /api/auth/mfa/*, /api/auth/me and
 * /api/auth/logout. Such a session is only good for this long after login.
 */
export const MFA_ENROLL_WINDOW_MS = 30 * 60 * 1000;

export function isMfaPending(user: Pick<UserRow, 'mfa_enabled'>): boolean {
  return Number(user.mfa_enabled) !== 1;
}

/**
 * Resolve the session user. By default a user WITHOUT MFA is treated as not
 * logged in (null), so every page / API that uses this helper is closed to
 * them. Only the enrollment flow passes { allowMfaPending: true }.
 */
export function getSessionUserFromCookie(
  cookieHeader: string | null,
  opts: { allowMfaPending?: boolean } = {},
): UserRow | null {
  if (!cookieHeader) return null;
  // Accept either a full Cookie header ("home_session=TOKEN; ...") or a bare
  // token value. Server components pass cookieStore.get('home_session')?.value
  // (the bare token); API routes pass req.headers.get('cookie') (the header).
  let token: string | undefined;
  if (cookieHeader.includes('=')) {
    token = parseCookies(cookieHeader)[SESSION_COOKIE];
  } else {
    token = cookieHeader.trim();
  }
  if (!token) return null;
  // getSession() hashes the cookie; session.token is the DB key from here on.
  const session = getSession(token);
  if (!session) return null;
  const key = session.token;
  const now = Date.now();
  if (new Date(session.expires_at).getTime() < now) {
    deleteSession(key);
    return null;
  }
  // Idle timeout. The row is DELETED (not just rejected) so the WS servers'
  // periodic re-check turns false as well. A row without last_seen is legacy
  // (pre-v2) and treated as idle-expired.
  const lastSeen = session.last_seen ? new Date(session.last_seen).getTime() : 0;
  const trusted = Number(session.trusted) === 1;
  if (!(now - lastSeen <= (trusted ? SESSION_TRUST_MS : SESSION_IDLE_TIMEOUT_MS))) {
    deleteSession(key);
    return null;
  }
  const user = getUserById(session.user_id);
  if (!user || user.disabled) return null;
  if (isMfaPending(user)) {
    if (!opts.allowMfaPending) return null;
    const created = session.created_at ? new Date(session.created_at).getTime() : 0;
    if (!(now - created <= MFA_ENROLL_WINDOW_MS)) {
      deleteSession(key);
      return null;
    }
  }
  if (now - lastSeen > TOUCH_INTERVAL_MS) {
    try {
      touchSession(key, new Date(now).toISOString());
    } catch {
      /* best-effort */
    }
  }
  return {
    sessionToken: key,
    id: user.id,
    username: user.username,
    role: user.role,
    email: user.email,
    mfa_enabled: user.mfa_enabled,
    disabled: user.disabled,
    created_at: user.created_at,
  };
}

/** Stable, non-secret id for a session (from its DB key; used by the sessions API). */
export function sessionPublicId(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 24);
}

/** Request over HTTPS as seen at the edge (Cloudflare Tunnel terminates TLS). */
export function isHttpsRequest(headers: { get(name: string): string | null }): boolean {
  const proto = headers.get('x-forwarded-proto');
  if (proto && proto.split(',')[0]?.trim().toLowerCase() === 'https') return true;
  const visitor = headers.get('cf-visitor');
  return !!visitor && /"scheme"\s*:\s*"https"/i.test(visitor);
}

export function sessionCookieOptions(headers: { get(name: string): string | null }, maxAge = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
    secure: isHttpsRequest(headers),
  };
}

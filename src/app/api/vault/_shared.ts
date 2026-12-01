// Shared helpers for /api/vault/** (not a route: no route.ts here).
import { NextRequest, NextResponse } from 'next/server';
import type { UserRow } from '@/lib/auth';
import { guard } from '@/lib/security';
import { logAudit, auditCtx, type AuditSeverity } from '@/lib/audit';
import { isOriginAllowed } from '@/lib/origin';
import { getUserById } from '@/lib/db';
import { verifyMfaToken } from '@/lib/mfa';
import { checkLock, recordFailure, clearFailures, normKey } from '@/lib/rate-limit';
import crypto from 'node:crypto';
import { BwError, hasStepUp, isUnlocked, markStepUp, unlockedBy } from '@/lib/bitwarden';

export const NO_STORE = { 'Cache-Control': 'no-store' };

type G = { user: UserRow; res?: undefined } | { user?: undefined; res: NextResponse };

/** Admin + permission 'vault' + MFA enabled; same-origin for mutating calls. */
export function vaultGuard(req: NextRequest, opts: { mutating?: boolean } = {}): G {
  const g = guard(req, { perm: 'vault', adminOnly: true });
  if (g.res) return g;
  const user = g.user;
  if (opts.mutating && !isOriginAllowed(req.headers)) {
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'security.csrf.blocked',
      detail: `${req.method} ${req.nextUrl.pathname}`,
      category: 'security',
      severity: 'warning',
      ...auditCtx(req),
    });
    return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  if (Number(user.mfa_enabled) !== 1) {
    return {
      res: NextResponse.json(
        { error: 'Aktifkan MFA (Settings) terlebih dahulu untuk memakai Vault.', code: 'mfa_required' },
        { status: 403 },
      ),
    };
  }
  return { user };
}

export function vaultAudit(
  req: NextRequest,
  user: UserRow,
  action: string,
  detail: string,
  severity: AuditSeverity = 'info',
): void {
  logAudit({ userId: user.id, username: user.username, action, detail, category: 'vault', severity, ...auditCtx(req) });
}

/** One lockout bucket per user for every vault secret failure (TOTP + master password). */
export function failKey(userId: number): string {
  return normKey('bw-vault', String(userId));
}

export const FAIL_LIMIT = 5;

export function lockedResponse(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(retryAfterSeconds / 60)} menit.`, code: 'rate_limited' },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  );
}

/**
 * Verify a fresh portal TOTP (replay-protected, failures count toward the
 * per-user lockout). On success the step-up window (5 min) is (re)started.
 * Returns null when OK, else the response to send.
 */
export function verifyPortalTotp(req: NextRequest, user: UserRow, code: unknown): NextResponse | null {
  const row = getUserById(user.id);
  if (!row || Number(row.mfa_enabled) !== 1 || !row.mfa_secret) {
    return NextResponse.json({ error: 'Aktifkan MFA terlebih dahulu.', code: 'mfa_required' }, { status: 403 });
  }
  const key = failKey(user.id);
  const lock = checkLock(key);
  if (lock.locked) return lockedResponse(lock.retryAfterSeconds);
  const token = typeof code === 'string' ? code : '';
  if (!verifyMfaToken(row.mfa_secret, token, `bw-vault:${user.id}`)) {
    const st = recordFailure(key, FAIL_LIMIT);
    vaultAudit(req, user, 'vault.mfa.failed', 'invalid TOTP code', 'warning');
    if (st.locked) return lockedResponse(st.retryAfterSeconds);
    return NextResponse.json({ error: 'Kode MFA salah atau sudah dipakai.', code: 'mfa_invalid' }, { status: 401 });
  }
  clearFailures(key);
  markStepUp(user.id, user.sessionToken);
  return null;
}

/** Sensitive actions need a portal TOTP verified within the last 5 minutes. */
export function requireStepUp(user: UserRow): NextResponse | null {
  if (hasStepUp(user.id, user.sessionToken)) return null;
  return NextResponse.json(
    { error: 'Masukkan kode MFA untuk melanjutkan.', code: 'stepup_required' },
    { status: 403, headers: NO_STORE },
  );
}

const BW_SAFE: Record<string, string> = {
  locked: 'Vault terkunci.',
  unauthenticated: 'Bitwarden belum login di PC ini.',
  not_found: 'Item tidak ditemukan.',
  not_installed: 'Bitwarden CLI tidak tersedia di server.',
};

export function bwErrorResponse(e: unknown): NextResponse {
  if (e instanceof BwError) {
    const status =
      e.code === 'locked' ? 423 : e.code === 'unauthenticated' ? 409 : e.code === 'not_found' ? 404 : e.code === 'not_installed' ? 503 : 502;
    console.error('[vault]', e.code ?? 'error', e.message);
    const msg = BW_SAFE[e.code ?? ''] ?? 'Terjadi kesalahan pada Vault.';
    return NextResponse.json({ error: msg, code: e.code }, { status, headers: NO_STORE });
  }
  console.error('[vault] unexpected', e instanceof Error ? e.message : 'error');
  return NextResponse.json({ error: 'Terjadi kesalahan pada Vault.' }, { status: 500, headers: NO_STORE });
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  const b = (await req.json().catch(() => null)) as unknown;
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

/** Short, single-line, quote-free item name for audit details. */
export function auditName(name: unknown): string {
  return String(name ?? '').replace(/[\r\n"]+/g, ' ').slice(0, 80);
}

// ------------------------------------------------- unlock-session binding
// Bitwarden is unlocked with master password + a fresh portal TOTP. While it
// stays unlocked for the SAME portal user + login session, writes (create,
// edit, share/resync to Hermes, save-to-Hermes) need no further TOTP. Reveal/
// copy of secrets and deletes keep the 5-minute step-up (requireStepUp).

const UG = globalThis as unknown as { __bwUnlockSession?: string | null };

function sessionHash(user: UserRow): string {
  const h = crypto.createHash('sha256').update(user.sessionToken ?? '').digest('hex').slice(0, 32);
  return `${user.id}:${h}`;
}

/** Called by /api/vault/unlock after a successful unlock. */
export function markUnlockSession(user: UserRow): void {
  UG.__bwUnlockSession = sessionHash(user);
}

/** Bitwarden is unlocked right now, and it was this user + this login session that unlocked it. */
export function unlockedBySameSession(user: UserRow): boolean {
  if (!isUnlocked()) return false;
  const by = unlockedBy();
  return !!by && by.id === user.id && UG.__bwUnlockSession === sessionHash(user);
}

/**
 * Gate for vault WRITES (create/edit/share/resync). No TOTP when Bitwarden was
 * unlocked by this same session; when it is locked the Bitwarden call itself
 * fails with code 'locked' (the unlock is the prompt); otherwise (unlocked by
 * another session) fall back to the 5-minute step-up.
 */
export function requireWriteAuth(user: UserRow): NextResponse | null {
  if (!isUnlocked()) return null;
  if (unlockedBySameSession(user)) return null;
  return requireStepUp(user);
}

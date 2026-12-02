import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { getStatus, unlock } from '@/lib/bitwarden';
import { checkLock, recordFailure, clearFailures } from '@/lib/rate-limit';
import { FAIL_LIMIT, NO_STORE, failKey, lockedResponse, markUnlockSession, readJson, vaultAudit, vaultGuard, verifyPortalTotp } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/vault/unlock {password, totp}
 * Requires a fresh portal TOTP, then runs `bw unlock --passwordenv` with the
 * master password ONLY in that child's env. The password is never logged or stored.
 */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  const user = g.user;
  const body = await readJson(req);
  const password = typeof body.password === 'string' ? body.password : '';
  // Drop the reference from the parsed body asap.
  delete body.password;
  const lock = checkLock(failKey(user.id));
  if (lock.locked) return lockedResponse(req, lock.retryAfterSeconds);
  if (!password || password.length > 1024) {
    return NextResponse.json({ error: reqT(req)('vault.err.master_required') }, { status: 400 });
  }
  let status;
  try {
    status = await getStatus(true);
  } catch (e) {
    console.error('[vault.unlock]', e instanceof Error ? e.message : 'error');
    const msg = reqT(req)('vault.err.status_unreadable');
    return NextResponse.json({ error: msg }, { status: 503 });
  }
  if (status.status === 'unauthenticated') {
    return NextResponse.json({ error: reqT(req)('vault.err.unauthenticated'), code: 'unauthenticated' }, { status: 409 });
  }
  const totpRes = verifyPortalTotp(req, user, body.totp);
  if (totpRes) return totpRes;

  const r = await unlock(password, { id: user.id, username: user.username });
  if (!r.ok) {
    if (r.reason === 'busy') return NextResponse.json({ error: reqT(req)('vault.err.busy') }, { status: 429 });
    if (r.reason === 'bad_password') {
      const st = recordFailure(failKey(user.id), FAIL_LIMIT);
      vaultAudit(req, user, 'vault.unlock.failed', 'wrong master password', 'warning');
      if (st.locked) return lockedResponse(req, st.retryAfterSeconds);
      return NextResponse.json({ error: reqT(req)('vault.err.unlock_bad') }, { status: 401 });
    }
    vaultAudit(req, user, 'vault.unlock.failed', `cli error`, 'warning');
    console.error('[vault.unlock] cli failure');
    return NextResponse.json({ error: reqT(req)('vault.err.unlock_failed') }, { status: 502 });
  }
  clearFailures(failKey(user.id));
  markUnlockSession(user);
  vaultAudit(req, user, 'vault.unlock', `account=${status.userEmail ?? '-'}`);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}

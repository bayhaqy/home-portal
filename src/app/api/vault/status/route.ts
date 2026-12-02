import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { getStatus, idleMsLeft, stepUpMsLeft, BwError } from '@/lib/bitwarden';
import { NO_STORE, unlockedBySameSession, vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/vault/status — lock state. Does NOT count as vault activity. */
export async function GET(req: NextRequest) {
  const g = vaultGuard(req);
  if (g.res) return g.res;
  const force = req.nextUrl.searchParams.get('force') === '1';
  try {
    const s = await getStatus(force);
    return NextResponse.json(
      {
        status: s.status,
        userEmail: s.userEmail,
        serverUrl: s.serverUrl,
        lastSync: s.lastSync,
        idleMsLeft: idleMsLeft(),
        stepUpMsLeft: stepUpMsLeft(g.user.id, g.user.sessionToken),
        // writes need no extra TOTP while this is true
        unlockedByYou: unlockedBySameSession(g.user),
      },
      { headers: NO_STORE },
    );
  } catch (e) {
    console.error('[vault.status]', e instanceof Error ? e.message : 'error');
    const msg = reqT(req)('vault.err.status_unreadable');
    const code = e instanceof BwError ? e.code : 'failed';
    return NextResponse.json({ status: 'error', error: msg, code }, { headers: NO_STORE });
  }
}

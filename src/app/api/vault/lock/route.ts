import { NextRequest, NextResponse } from 'next/server';
import { lockVault } from '@/lib/bitwarden';
import { clientIp } from '@/lib/audit';
import { vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/vault/lock — `bw lock` + drop the in-memory session key. */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  await lockVault('manual', { id: g.user.id, username: g.user.username }, clientIp(req.headers));
  return NextResponse.json({ ok: true });
}

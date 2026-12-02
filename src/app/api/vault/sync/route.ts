import { NextRequest, NextResponse } from 'next/server';
import { syncVault } from '@/lib/bitwarden';
import { bwErrorResponse, vaultGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/vault/sync — `bw sync` (pull changes made in other Bitwarden apps). */
export async function POST(req: NextRequest) {
  const g = vaultGuard(req, { mutating: true });
  if (g.res) return g.res;
  try {
    await syncVault();
    return NextResponse.json({ ok: true });
  } catch (e) {
    return bwErrorResponse(e, req);
  }
}

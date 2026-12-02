import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraGuard, readJson } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/camera/faces/watch {sid, on} (heartbeat every ~10 s while the overlay is on).
 * Server source only: recognition runs while at least one live viewer asked for the overlay and
 * stops about 20 s after the last heartbeat. Nothing is stored.
 */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const ok = camera().faces.watch(String(body.sid ?? ''), body.on === true);
  if (!ok) return NextResponse.json({ error: reqT(req)('camera.err.bad_sid') }, { status: 400 });
  return NextResponse.json({ ok: true });
}

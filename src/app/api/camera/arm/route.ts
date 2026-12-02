import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, readJson } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/camera/arm {armed:boolean} -> status. Armed = auto-record on motion (camera stays on). */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  if (typeof body.armed !== 'boolean') return NextResponse.json({ error: reqT(req)('camera.err.armed_bool') }, { status: 400 });
  const status = camera().setArmed(body.armed);
  cameraAudit(req, g.user, body.armed ? 'camera.arm' : 'camera.disarm', body.armed ? 'Kamera diaktifkan (Armed)' : 'Kamera dinonaktifkan (Disarm)', body.armed ? 'warning' : 'info');
  return NextResponse.json(status);
}

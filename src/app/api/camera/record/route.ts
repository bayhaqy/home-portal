import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, readJson } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/camera/record {action:'start'|'stop'} — manual recording of the server webcam. */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  const cam = camera();
  if (body.action === 'start') {
    const r = cam.startManual();
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
    cameraAudit(req, g.user, 'camera.record.start', `event=${r.id} manual`);
    return NextResponse.json({ ...r, status: cam.status() });
  }
  if (body.action === 'stop') {
    const r = cam.stopManual();
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
    cameraAudit(req, g.user, 'camera.record.stop', `event=${r.id} manual`);
    return NextResponse.json({ ...r, status: cam.status() });
  }
  return NextResponse.json({ error: reqT(req)('camera.err.rec_action') }, { status: 400 });
}

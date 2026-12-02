import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, NO_STORE } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 600 * 1024;

/**
 * POST /api/camera/faces/frame?sid=<hex16-32>[&armed=1]  body: one small JPEG (~480-640 px wide)
 * Browser ("Perangkat ini") source: returns {w,h,faces:[{id,x,y,w,h,name,known,unknown,pending}]}.
 * The frame is analysed in memory and dropped: it is never stored, logged or audited. Rate-limited
 * (one at a time, >= 450 ms apart); a busy server answers {busy:true,faces:[]}.
 * Armed + a newly confirmed unknown person is audited (ids/counts only) and raises the agent signal.
 */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const len = Number(req.headers.get('content-length'));
  if (Number.isFinite(len) && len > MAX_BYTES) return NextResponse.json({ error: reqT(req)('camera.err.image_big') }, { status: 413 });
  const jpeg = Buffer.from(await req.arrayBuffer());
  const armed = req.nextUrl.searchParams.get('armed') === '1';
  const r = await camera().faces.recognizeDevice({ userId: g.user.id, sid: req.nextUrl.searchParams.get('sid') ?? '', jpeg, armed });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
  if (r.newUnknown) cameraAudit(req, g.user, 'camera.face.unknown', `source=browser unknown=${r.newUnknown}`, 'warning');
  return NextResponse.json({ busy: r.busy ?? false, w: r.w, h: r.h, faces: r.faces ?? [], people: r.people ?? [] }, { headers: NO_STORE });
}

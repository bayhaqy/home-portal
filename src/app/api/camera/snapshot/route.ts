import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard } from '@/lib/camera';

import { reqT } from '@/lib/i18n/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/camera/snapshot -> {event}. Saves one frame of the server webcam to the library. */
export async function POST(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const r = await camera().snapshot();
  if (!r.ok || !r.event) return NextResponse.json({ error: r.error || reqT(req)('camera.err.snapshot') }, { status: 503 });
  cameraAudit(req, g.user, 'camera.snapshot', `event=${r.event.id} source=server`);
  return NextResponse.json({ event: r.event });
}

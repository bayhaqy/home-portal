import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraGuard, NO_STORE } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/camera/status[?devices=1] -> status (+ DirectShow video/audio devices on request). */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const cam = camera();
  const out: Record<string, unknown> = { ...cam.status() };
  if (req.nextUrl.searchParams.get('devices') === '1') {
    out.devices = await cam.listDevices();
    out.audioDevices = await cam.listAudioDevices();
  }
  return NextResponse.json(out, { headers: NO_STORE });
}

import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraGuard, NO_STORE } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/camera/heatmap?days=7 -> 16x9 grid summed from the motion events' heat cells. */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  return NextResponse.json(camera().heatmap(Number(req.nextUrl.searchParams.get('days')) || 7), { headers: NO_STORE });
}

import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraGuard, NO_STORE } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/camera/events?day=YYYY-MM-DD&type=&source=&person=&unknown=1&before=<id>&limit= -> {events, hasMore, days} */
export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  const sp = req.nextUrl.searchParams;
  const cam = camera();
  const before = Number(sp.get('before'));
  const out = cam.listEvents({
    day: sp.get('day') || undefined,
    type: sp.get('type') || undefined,
    source: sp.get('source') || undefined,
    person: sp.get('person') || undefined,
    unknown: sp.get('unknown') === '1' ? true : undefined,
    before: Number.isInteger(before) && before > 0 ? before : undefined,
    limit: Number(sp.get('limit')) || undefined,
  });
  return NextResponse.json({ ...out, days: before ? undefined : cam.listDays(31) }, { headers: NO_STORE });
}

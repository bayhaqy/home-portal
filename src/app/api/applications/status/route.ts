import { NextRequest, NextResponse } from 'next/server';
import { checkStatuses } from '@/lib/apps';
import { guard } from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = guard(req);
  if (g.res) return g.res;
  const force = req.nextUrl.searchParams.get('force') === '1';
  return NextResponse.json({ statuses: await checkStatuses(force) });
}

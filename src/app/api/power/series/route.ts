import { NextRequest, NextResponse } from 'next/server';
import { power } from '@/lib/power';
import { reqT } from '@/lib/i18n/core';
import { NO_STORE, deviceParam, powerFail, powerGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = powerGuard(req);
  if (g.res) return g.res;
  try {
    const { c, db } = power();
    const s = c.wattSeries(db, { range: req.nextUrl.searchParams.get('range') ?? '24h', device: deviceParam(req) });
    if (!s) return NextResponse.json({ error: reqT(req)('power.err.bad_request') }, { status: 400, headers: NO_STORE });
    return NextResponse.json(s, { headers: NO_STORE });
  } catch (err) {
    return powerFail(req, err);
  }
}

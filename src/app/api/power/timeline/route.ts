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
    const sp = req.nextUrl.searchParams;
    const view = sp.get('view') ?? 'day';
    // WIB "now" supplies the default year/month
    const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
    const year = Number(sp.get('year') ?? nowWib.getUTCFullYear());
    const month = Number(sp.get('month') ?? nowWib.getUTCMonth() + 1);
    const ok =
      (view === 'day' || view === 'month' || view === 'year') &&
      Number.isInteger(year) && year >= 2000 && year <= 2100 &&
      Number.isInteger(month) && month >= 1 && month <= 12;
    if (!ok) return NextResponse.json({ error: reqT(req)('power.err.bad_request') }, { status: 400, headers: NO_STORE });
    const { c, db } = power();
    return NextResponse.json(c.timeline(db, { view, year, month, device: deviceParam(req) }), { headers: NO_STORE });
  } catch (err) {
    return powerFail(req, err);
  }
}

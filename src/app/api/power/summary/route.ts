import { NextRequest, NextResponse } from 'next/server';
import { power } from '@/lib/power';
import { NO_STORE, deviceParam, powerFail, powerGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = powerGuard(req);
  if (g.res) return g.res;
  try {
    const { c, db } = power();
    return NextResponse.json(c.summary(db, { device: deviceParam(req) }), { headers: NO_STORE });
  } catch (err) {
    return powerFail(req, err);
  }
}

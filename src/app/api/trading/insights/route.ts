import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { getFundamental, getNews } from '@/lib/trading-insights';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });
  const symbol = (req.nextUrl.searchParams.get('symbol') ?? '').toUpperCase();
  if (!/^[A-Z0-9_]{3,20}$/.test(symbol)) return NextResponse.json({ error: 'symbol tidak valid' }, { status: 400 });
  const [fundamental, news] = await Promise.all([getFundamental(symbol), getNews(symbol)]);
  return NextResponse.json({ symbol, fundamental, news });
}
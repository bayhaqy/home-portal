// src/app/api/trading/klines/route.ts
// Klines for a single symbol/timeframe (manual-asset chart on the Posisi tab).
// query: symbol (ASSET_USDT), tf (5m|15m|1h|4h|1d|1w, default 1h), limit (<=1000).
import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { fetchKlines, tfMs } from '@/lib/trading/klines';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const sp = new URL(req.url).searchParams;
  const symbol = (sp.get('symbol') ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,12}_USDT$/.test(symbol) && symbol !== 'USDT') {
    return NextResponse.json({ error: 'Simbol tidak valid' }, { status: 400 });
  }
  const tf = (sp.get('tf') ?? '1h').toLowerCase();
  if (!tfMs(tf)) return NextResponse.json({ error: 'Timeframe tidak valid' }, { status: 400 });
  const limit = Math.min(1000, Math.max(50, Number(sp.get('limit') ?? '500') || 500));

  const { bars, source } = await fetchKlines(symbol, tf, limit);
  return NextResponse.json(
    { symbol, tf, source, candles: bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })) },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}

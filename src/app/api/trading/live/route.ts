// src/app/api/trading/live/route.ts
// Near-real-time position feed for the Trading page.
// Reads open positions from the robot state file and prices each symbol
// Live positions enriched with public market data (MARKET_DATA_BASE_URL).
import { NextResponse, NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { fetchKlines as fetchBars, fetchTicker24h } from '@/lib/trading/klines';
import { TRADING_DIR } from '@/lib/trading';
import { getUsdIdr, readAnalysisNotes } from '@/lib/trading-insights';
import { promises as fs } from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Live positions enriched with public market data.


interface TickerInfo {
  last: number;
  change24hPct: number | null;
  high24h: number | null;
  low24h: number | null;
}


async function fetchTicker(symbol: string): Promise<TickerInfo | null> {
  const t = await fetchTicker24h(symbol);
  if (!t) return null;
  return { last: t.lastPrice, change24hPct: t.priceChangePercent, high24h: t.highPrice, low24h: t.lowPrice };
}

interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
const KLINE_INTERVALS = ['5m', '15m', '1h', '4h', '1d', '1w'];

async function fetchKlines(symbol: string, interval: string): Promise<Candle[]> {
  const { bars } = await fetchBars(symbol, interval, 500);
  return bars;
}
// Tiny in-memory cache so several open tabs do not multiply exchange calls.
const cacheByTf = new Map<string, { at: number; body: Record<string, unknown> }>();
const CACHE_MS = 2000;

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });
  const tfParam = new URL(req.url).searchParams.get('tf');
  const tf = tfParam && KLINE_INTERVALS.includes(tfParam) ? tfParam : '1h';
  const now = Date.now();
  const cached = cacheByTf.get(tf);
  if (cached && now - cached.at < CACHE_MS) {
    return NextResponse.json(cached.body);
  }

  const dir = TRADING_DIR;
  let positionsRaw: Record<string, Record<string, unknown>> = {};
  let equity: number | null = null;
  let openOrders: number | null = null;
  let positionsUpdatedWib: string | null = null;
  try {
    const txt = await fs.readFile(path.join(dir, 'state', 'open_positions.json'), 'utf8');
    const parsed = JSON.parse(txt); positionsRaw = parsed?.positions ?? parsed; positionsUpdatedWib = parsed?.updated_wib ?? null;
  } catch {
    positionsRaw = {};
  }
  try {
    const hb = JSON.parse(
      await fs.readFile(path.join(dir, 'state', 'heartbeat.json'), 'utf8'),
    );
    equity = hb.equity_usdt != null ? num(hb.equity_usdt) : null;
    openOrders = hb.open_orders != null ? num(hb.open_orders) : null;
  } catch {
    /* heartbeat optional */
  }

  const symbols = Object.keys(positionsRaw);
  let snapshotAtWib: string | null = null;
  const snapshotPrices: Record<string, number> = {};
  try {
    const snap = JSON.parse(await fs.readFile(path.join(dir, 'state', 'market_snapshot.json'), 'utf8'));
    snapshotAtWib = snap?.generated_at_wib ?? null;
    for (const [sym, pair] of Object.entries(snap?.pairs ?? {})) {
      const lp = (pair as { last_price?: unknown })?.last_price;
      if (typeof lp === 'number') snapshotPrices[sym] = lp;
    }
  } catch {
    /* snapshot optional */
  }
  const tickers = await Promise.all(symbols.map((s) => fetchTicker(s)));
  const klinesList = await Promise.all(symbols.map((s) => fetchKlines(s, tf)));

  const positions = symbols.map((symbol, i) => {
    const p = positionsRaw[symbol] ?? {};
    const qty = num(p.qty);
    const entry = num(p.avg_entry);
    const sl = num(p.stop_loss);
    const tp1 = num(p.take_profit_1);
    const tp2 = num(p.take_profit_2);
    const tick = tickers[i];
      const klines = klinesList[i] ?? [];
      const snapshotPrice = snapshotPrices[symbol] ?? null;
    const last = tick ? tick.last : null;
    const pnlUsdt = last != null ? qty * (last - entry) : null;
    const pnlPct = last != null && entry > 0 ? ((last - entry) / entry) * 100 : null;
    const dist = (target: number) =>
      last != null && last > 0 ? ((target - last) / last) * 100 : null;
    return {
      symbol,
      qty,
      entry,
      sl,
      tp1,
      tp2,
              openedWib: p.opened_wib ?? null,
        tpPlaced: p.tp_placed ?? null,
        bounce: p.bounce ?? null,
        breaches: p.breaches ?? null,
        notionalUsdt: qty * entry,
        slFromEntryPct: entry > 0 ? ((sl - entry) / entry) * 100 : null,
        tp1FromEntryPct: entry > 0 ? ((tp1 - entry) / entry) * 100 : null,
        tp2FromEntryPct: entry > 0 ? ((tp2 - entry) / entry) * 100 : null,
        snapshotPrice,
        snapshotPnlUsdt: snapshotPrice !== null ? (snapshotPrice - entry) * qty : null,
        klines,
      last,
      change24hPct: tick?.change24hPct ?? null,
      high24h: tick?.high24h ?? null,
      low24h: tick?.low24h ?? null,
      pnlUsdt,
      pnlPct,
      toSlPct: dist(sl),
      toTp1Pct: dist(tp1),
      toTp2Pct: dist(tp2),
    };
  });

  const [usdIdr, analysisNotes] = await Promise.all([getUsdIdr(), readAnalysisNotes()]);
  const body = {
    ts: new Date().toISOString(),
    equity,
    openOrders,
    tf,
    positionsUpdatedWib,
    snapshotAtWib,
    positions,
    usdIdr,
    analysisNotes,
  };
  cacheByTf.set(tf, { at: now, body });
  return NextResponse.json(body);
}

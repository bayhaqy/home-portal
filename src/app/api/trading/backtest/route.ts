import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { fetchKlines, TIMEFRAMES, type Bar } from '@/lib/trading/klines';
import { sma, rsi } from '@/lib/trading/indicators';

export const dynamic = 'force-dynamic';

/**
 * Example-strategy backtest over public market data.
 *
 * The strategy is a textbook moving-average crossover (long only) with an
 * optional RSI filter and fixed percentage stop-loss / take-profit. It is
 * shipped as a neutral example so users can sanity-check the dashboard and
 * the market-data feed; it is not investment advice and encodes no
 * proprietary rules. Signals use closed bars only and fills happen at the
 * next bar open, so there is no lookahead. When a bar touches both the
 * stop and the target, the stop is assumed to fill first.
 */

interface Trade {
  entryT: number; exitT: number; entry: number; exit: number;
  qty: number; pnlUsd: number; pnlPct: number; reason: 'signal' | 'sl' | 'tp' | 'end';
}

function numParam(sp: URLSearchParams, key: string, def: number, min: number, max: number): number {
  const v = Number(sp.get(key));
  if (!Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, v));
}

function runBacktest(bars: Bar[], p: {
  fast: number; slow: number; rsiPeriod: number; rsiMax: number;
  slPct: number; tpPct: number; allocPct: number; feeBps: number;
  slippageBps: number; equity: number;
}) {
  const closes = bars.map((b) => b.c);
  const fastMa = sma(closes, p.fast);
  const slowMa = sma(closes, p.slow);
  const rsiVals = p.rsiMax > 0 ? rsi(closes, p.rsiPeriod) : null;
  const fee = p.feeBps / 10000;
  const slip = p.slippageBps / 10000;
  let equity = p.equity;
  let peak = equity;
  let maxDd = 0;
  let barsInMarket = 0;
  const trades: Trade[] = [];
  const curve: { t: number; equity: number }[] = [];
  let pos: { entry: number; qty: number; entryT: number; sl: number; tp: number; notional: number } | null = null;
  let pendingEntry = false;

  const closePos = (t: number, price: number, reason: Trade['reason']) => {
    if (!pos) return;
    const exit = price * (1 - slip);
    const proceeds = exit * pos.qty;
    const pnl = proceeds - proceeds * fee - pos.notional;
    equity += pnl;
    trades.push({ entryT: pos.entryT, exitT: t, entry: pos.entry, exit, qty: pos.qty, pnlUsd: pnl, pnlPct: pos.notional > 0 ? (pnl / pos.notional) * 100 : 0, reason });
    pos = null;
  };

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (pendingEntry && !pos) {
      const entry = b.o * (1 + slip);
      const notional = equity * (p.allocPct / 100);
      const qty = notional / entry;
      pos = { entry, qty, entryT: b.t, sl: entry * (1 - p.slPct / 100), tp: entry * (1 + p.tpPct / 100), notional: notional + notional * fee };
      pendingEntry = false;
    }
    if (pos) {
      barsInMarket++;
      if (b.l <= pos.sl) closePos(b.t, pos.sl, 'sl');
      else if (b.h >= pos.tp) closePos(b.t, pos.tp, 'tp');
    }
    const f0 = fastMa[i - 1], s0 = slowMa[i - 1], f1 = fastMa[i], s1 = slowMa[i];
    if (f0 != null && s0 != null && f1 != null && s1 != null) {
      if (!pos && !pendingEntry && f0 <= s0 && f1 > s1) {
        const r = rsiVals ? rsiVals[i] : null;
        if (!rsiVals || (r != null && r <= p.rsiMax)) pendingEntry = true;
      } else if (pos && f0 >= s0 && f1 < s1) {
        closePos(b.t, b.c, 'signal');
      }
    }
    const mark = pos ? equity + (b.c * pos.qty - pos.notional) : equity;
    if (mark > peak) peak = mark;
    if (peak > 0) maxDd = Math.max(maxDd, ((peak - mark) / peak) * 100);
    curve.push({ t: b.t, equity: mark });
  }
  if (pos && bars.length > 0) closePos(bars[bars.length - 1].t, bars[bars.length - 1].c, 'end');
  if (curve.length > 0) curve[curve.length - 1] = { t: curve[curve.length - 1].t, equity };
  return { trades, curve, finalEquity: equity, maxDrawdownPct: maxDd, exposurePct: bars.length ? (barsInMarket / bars.length) * 100 : 0 };
}

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const sp = req.nextUrl.searchParams;
  const symbol = (sp.get('symbol') ?? 'BTCUSDT').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 20) || 'BTCUSDT';
  const intervalRaw = sp.get('interval') ?? '1h';
  const interval = intervalRaw in TIMEFRAMES ? intervalRaw : '1h';
  const barsWanted = Math.round(numParam(sp, 'bars', 500, 60, 1000));
  const params = {
    fast: Math.round(numParam(sp, 'fast', 10, 2, 100)),
    slow: Math.round(numParam(sp, 'slow', 30, 3, 200)),
    rsiPeriod: Math.round(numParam(sp, 'rsiPeriod', 14, 2, 50)),
    rsiMax: numParam(sp, 'rsiMax', 0, 0, 100),
    slPct: numParam(sp, 'slPct', 2, 0.1, 50),
    tpPct: numParam(sp, 'tpPct', 4, 0.1, 100),
    allocPct: numParam(sp, 'allocPct', 20, 1, 100),
    feeBps: numParam(sp, 'feeBps', 10, 0, 200),
    slippageBps: numParam(sp, 'slippageBps', 5, 0, 200),
    equity: numParam(sp, 'equity', 10000, 100, 10000000),
  };
  if (params.fast >= params.slow) params.fast = Math.max(2, params.slow - 1);

  const { bars, source } = await fetchKlines(symbol, interval, barsWanted);
  if (bars.length < params.slow + 5) {
    return NextResponse.json({ ok: false, error: 'not_enough_data', symbol, interval, bars: bars.length, source }, { status: 422 });
  }

  const r = runBacktest(bars, params);
  const wins = r.trades.filter((t) => t.pnlUsd > 0);
  const losses = r.trades.filter((t) => t.pnlUsd <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnlUsd, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnlUsd, 0));
  const totalReturnPct = ((r.finalEquity - params.equity) / params.equity) * 100;
  const spanMs = bars.length > 1 ? bars[bars.length - 1].t - bars[0].t : 0;
  const years = spanMs / (365.25 * 24 * 3600 * 1000);
  const cagrPct = years > 0.05 && r.finalEquity > 0 ? (Math.pow(r.finalEquity / params.equity, 1 / years) - 1) * 100 : null;
  const buyHoldReturnPct = bars[0].o > 0 ? ((bars[bars.length - 1].c - bars[0].o) / bars[0].o) * 100 : null;

  return NextResponse.json({
    ok: true,
    symbol,
    interval,
    bars: bars.length,
    source,
    params,
    metrics: {
      trades: r.trades.length,
      winRatePct: r.trades.length ? (wins.length / r.trades.length) * 100 : null,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      expectancyUsd: r.trades.length ? r.trades.reduce((a, t) => a + t.pnlUsd, 0) / r.trades.length : null,
      totalReturnPct,
      maxDrawdownPct: r.maxDrawdownPct,
      cagrPct,
      exposurePct: r.exposurePct,
      buyHoldReturnPct,
      finalEquity: r.finalEquity,
    },
    equityCurve: r.curve,
    trades: r.trades.slice(-200),
    candles: bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c })),
  });
}

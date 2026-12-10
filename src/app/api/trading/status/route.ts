import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { loadTradingData } from '@/lib/trading';
import { getUsdIdr } from '@/lib/trading-insights';
import { stateMtimes } from '@/lib/trading-sync';

export const dynamic = 'force-dynamic';

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * Compact status for the sticky strip: bot heartbeat freshness, open
 * positions, aggregate open stop-risk (computed from the position data
 * itself), equity and market mood. All values come from the bot state
 * files in TRADING_DIR; nothing here encodes a trading rule.
 */
export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const data = await loadTradingData();
  const mtimes = await stateMtimes(['heartbeat.json']);
  const now = Date.now();
  const hbMtime = mtimes['heartbeat.json'] ?? null;

  const snapshot = (data.snapshot ?? {}) as Record<string, unknown>;
  const market = (snapshot.market_snapshot ?? {}) as Record<string, unknown>;
  const riskLimits = (snapshot.risk_limits ?? {}) as Record<string, unknown>;

  let equityUsd = num(snapshot.total_equity_usd) ?? num(snapshot.equity_usd);
  if (equityUsd == null) equityUsd = data.equitySeries?.endEquity ?? null;

  let stopRiskUsd = 0;
  for (const raw of Object.values(data.positions ?? {})) {
    const p = raw as unknown as Record<string, unknown>;
    const entry = num(p.entry_price) ?? num(p.entry) ?? num(p.avg_entry_price);
    const sl = num(p.sl_price) ?? num(p.stop_loss) ?? num(p.sl);
    const qty = num(p.qty) ?? num(p.quantity) ?? num(p.amount);
    if (entry == null || sl == null || qty == null) continue;
    const side = String(p.side ?? p.direction ?? 'long').toLowerCase();
    const perUnit = side.includes('short') ? sl - entry : entry - sl;
    if (perUnit > 0) stopRiskUsd += perUnit * Math.abs(qty);
  }
  const stopRiskPct = equityUsd && equityUsd > 0 ? (stopRiskUsd / equityUsd) * 100 : null;

  const fgRaw = (market.fear_greed ?? snapshot.fear_greed) as Record<string, unknown> | number | undefined;
  const fearGreed = typeof fgRaw === 'number' ? fgRaw : num(fgRaw?.value);
  const regimeRaw = market.regime ?? snapshot.market_regime ?? data.strategy?.market_regime;
  const regime = typeof regimeRaw === 'string' ? regimeRaw.slice(0, 40) : null;
  const maxPositions = num(riskLimits.max_concurrent_positions) ?? num(riskLimits.max_positions);
  const dailyDrawdownLimitPct = num(riskLimits.max_daily_drawdown_pct);
  const usdIdr = await getUsdIdr();

  return NextResponse.json({
    serverTimeMs: now,
    heartbeat: {
      lastCycleWib: data.heartbeat?.last_cycle_wib ?? null,
      mtimeMs: hbMtime,
      ageMs: hbMtime ? now - hbMtime : null,
    },
    stopRisk: { usd: stopRiskUsd, pct: stopRiskPct, dailyDrawdownLimitPct },
    positions: { open: Object.keys(data.positions ?? {}).length, max: maxPositions },
    equity: { usd: equityUsd, idr: equityUsd != null ? equityUsd * (usdIdr?.rate ?? 0) : null, rate: usdIdr?.rate ?? null },
    fearGreed,
    regime,
  });
}

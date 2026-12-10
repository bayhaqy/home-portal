// src/app/api/trading/equity/route.ts
// FX-aware equity series for the Equity tab (Stage 5).
//
// Sources: the bot state folder/state/equity_history.json (primary snapshot series),
// data/trading.db transactions (external flows + trade-close markers),
// Frankfurter USD/IDR (backfill rate + FX attribution). The bot state folder is READ-ONLY.
import { NextResponse, type NextRequest } from 'next/server';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { TRADING_DIR, num } from '@/lib/trading';
import { getTradingDb, type TxRow } from '@/lib/trading-db';
import { syncTransactions, stateMtimes } from '@/lib/trading-sync';
import { getUsdIdr } from '@/lib/trading-insights';
import { buildEquitySeries, wibMs, type EquityHistoryRow } from '@/lib/trading/equity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HISTORY_FILE = 'equity_history.json';

async function readHistory(): Promise<EquityHistoryRow[]> {
  try {
    const raw = await fs.readFile(path.join(TRADING_DIR, 'state', HISTORY_FILE), 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown;
    return Array.isArray(parsed) ? (parsed as EquityHistoryRow[]) : [];
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const usdIdr = await getUsdIdr();
  const rate = usdIdr?.rate ?? null;

  // Keep the tx DB fresh (throttled, non-fatal) so flows/markers are current.
  try {
    await syncTransactions({ rate });
  } catch {
    /* read what we have */
  }

  const [rows, mtimes] = await Promise.all([readHistory(), stateMtimes([HISTORY_FILE])]);
  const db = getTradingDb();
  const txs = db.prepare('SELECT * FROM transactions').all() as unknown as TxRow[];

  const series = buildEquitySeries({
    rows,
    txs,
    dailyRate: rate,
    rateSourceLabel: usdIdr?.source ?? null,
    historyMtimeMs: mtimes[HISTORY_FILE] ?? null,
    prehistory: null, // no dashed baseline segment: equity_history starts 2026-12-05
  });

  // Sanity: start-of-window anchor for context (first history row).
  const firstRow = rows
    .map((r) => ({ t: wibMs(String(r.at_wib ?? '')), eq: num(r.equity_usdt) }))
    .filter((x) => x.t > 0 && x.eq !== null)
    .sort((a, b) => a.t - b.t)[0];

  return NextResponse.json(
    {
      ...series,
      usdIdr: {
        rate,
        source: usdIdr?.source ?? null,
        fetchedAt: usdIdr?.fetchedAt ?? null,
        stale: usdIdr?.stale ?? false,
      },
      windowStart: firstRow ? { t: firstRow.t, equityUsd: firstRow.eq } : null,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}

import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { getUsdIdr } from '@/lib/trading-insights';
import { stateMtimes, syncTransactions } from '@/lib/trading-sync';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Freshness probe for the Trading page. Returns the mtimes of the the bot state folder
 * state files the page depends on plus a server clock and a cheap ETag. The
 * client hook polls this every 15 s and refetches the affected panels when a
 * watched mtime moves — no full page reload, no router.refresh dependency.
 */

const WATCHED = [
  'trade_ledger.json',
  'exchange_history.json',
  'heartbeat.json',
  'open_positions.json',
  'account_snapshot.json',
  'equity_history.json',
  'effective_config.json',
  'config_history.jsonl',
  'daily_strategy.json',
];

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const mtimes = await stateMtimes(WATCHED);

  // Opportunistic, throttled ledger→DB sync so the transactions view stays
  // fresh without a background daemon. Errors are non-fatal here.
  let sync: { ran: boolean; inserted: number; total: number } | null = null;
  try {
    const usdIdr = await getUsdIdr();
    const r = await syncTransactions({ rate: usdIdr?.rate ?? null });
    sync = { ran: r.ran, inserted: r.inserted, total: r.total };
  } catch {
    sync = null;
  }

  const nowMs = Date.now();
  const etagSrc = JSON.stringify(mtimes) + '|' + sync?.total;
  const etag = '"' + Buffer.from(etagSrc).toString('base64').slice(0, 32) + '"';

  const res = NextResponse.json(
    {
      serverTimeMs: nowMs,
      serverTimeWib: new Date(nowMs).toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }),
      mtimes,
      sync,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0', ETag: etag } },
  );
  return res;
}

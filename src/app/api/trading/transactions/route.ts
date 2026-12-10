import { NextResponse, type NextRequest } from 'next/server';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { getUsdIdr } from '@/lib/trading-insights';
import { syncTransactions } from '@/lib/trading-sync';
import { getTradingDb, type TxRow } from '@/lib/trading-db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Paginated, filtered transactions from data/trading.db.
 * query: preset(today|7d|30d|90d|all, default 30d) symbol type result(all|profit|loss) q page
 */

const PAGE_SIZE = 50;

const PRESET_DAYS: Record<string, number> = { today: 0, '7d': 7, '30d': 30, '90d': 90, all: -1 };

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const sp = req.nextUrl.searchParams;
  const preset = (sp.get('preset') ?? '30d').toLowerCase();
  const symbol = (sp.get('symbol') ?? '').trim().toUpperCase();
  const type = (sp.get('type') ?? '').trim().toLowerCase();
  const result = (sp.get('result') ?? 'all').toLowerCase();
  const q = (sp.get('q') ?? '').trim();
  const page = Math.max(1, Math.floor(Number(sp.get('page') ?? '1')) || 1);

  const usdIdr = await getUsdIdr();
  const rate = usdIdr?.rate ?? null;

  // Keep the DB fresh before reading (throttled, non-fatal).
  try {
    await syncTransactions({ rate });
  } catch {
    /* read what we have */
  }

  const db = getTradingDb();
  const where: string[] = [];
  const args: (string | number)[] = [];

  // time preset
  if (preset !== 'all') {
    const days = PRESET_DAYS[preset] ?? 30;
    const from = new Date();
    if (days === 0) {
      from.setHours(0, 0, 0, 0); // today (local server time)
    } else {
      from.setTime(from.getTime() - days * 86400e3);
    }
    where.push('ts_ms >= ?');
    args.push(from.getTime());
  }
  if (symbol && symbol !== 'ALL') {
    where.push('symbol = ?');
    args.push(symbol);
  }
  if (type && type !== 'all') {
    where.push('type = ?');
    args.push(type);
  }
  if (result === 'profit') where.push('pnl_usd IS NOT NULL AND pnl_usd > 0');
  else if (result === 'loss') where.push('pnl_usd IS NOT NULL AND pnl_usd < 0');
  if (q) {
    where.push('(symbol LIKE ? OR type LIKE ? OR raw_json LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM transactions ${whereSql}`).get(...args) as { n: number }
  ).n;

  const rows = (
    db
      .prepare(
        `SELECT * FROM transactions ${whereSql} ORDER BY ts_ms DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE) as unknown as (TxRow & { raw_json?: string })[]
  ).map((r) => {
    let label: string | null = null;
    if (r.raw_json) {
      try {
        const raw = JSON.parse(r.raw_json) as { _label?: string };
        if (raw._label) label = raw._label;
      } catch {
        /* ignore */
      }
    }
    const { raw_json: _drop, ...rest } = r;
    void _drop;
    return { ...rest, label };
  });

  // Filter-independent facets (for the dropdowns).
  const symbols = (
    db.prepare('SELECT DISTINCT symbol FROM transactions WHERE symbol IS NOT NULL ORDER BY symbol').all() as {
      symbol: string;
    }[]
  ).map((r) => r.symbol);
  const types = (
    db.prepare('SELECT DISTINCT type FROM transactions ORDER BY type').all() as { type: string }[]
  ).map((r) => r.type);
  const distinctSources = (
    db.prepare('SELECT DISTINCT source FROM transactions').all() as { source: string }[]
  ).map((r) => r.source);

  // Summary for the ACTIVE filter (all matching rows, not just this page).
  const agg = db
    .prepare(
      `SELECT
         COUNT(*) AS count,
         COALESCE(SUM(pnl_usd), 0) AS pnl_usd,
         SUM(CASE WHEN pnl_usd > 0 THEN 1 ELSE 0 END) AS wins,
         SUM(CASE WHEN pnl_usd < 0 THEN 1 ELSE 0 END) AS losses,
         SUM(fee) AS fees,
         COUNT(fee) AS fee_rows
       FROM transactions ${whereSql}`,
    )
    .get(...args) as { count: number; pnl_usd: number; wins: number; losses: number; fees: number | null; fee_rows: number };

  const decided = (agg.wins ?? 0) + (agg.losses ?? 0);
  const summary = {
    count: agg.count ?? 0,
    pnlUsd: agg.pnl_usd ?? 0,
    pnlIdr: rate ? (agg.pnl_usd ?? 0) * rate : null,
    winRate: decided > 0 ? (agg.wins ?? 0) / decided : null,
    fees: agg.fee_rows > 0 ? (agg.fees ?? 0) : null,
  };

  return NextResponse.json(
    {
      rows,
      total,
      page,
      pageSize: PAGE_SIZE,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      symbols,
      types,
      summary,
      usdIdr: usdIdr ? { rate, source: usdIdr.source, fetchedAt: usdIdr.fetchedAt, stale: usdIdr.stale } : null,
      sources: distinctSources,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}

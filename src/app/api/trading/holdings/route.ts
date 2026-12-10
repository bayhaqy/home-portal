// src/app/api/trading/holdings/route.ts
// Exchange holdings ("Saldo Exchange") for the Posisi tab, Stage 4.
//
// Reads the bot state folder/state/account_snapshot.json (balances + prices_usdt +
// min_notional + usd_idr) and classifies every asset with balance > 0:
//   cash             — USDT and IDR balances
//   managed          — symbol in open_positions.json AND qty within 0.1%
//   managed_mismatch — symbol in open_positions.json but qty differs by > 0.1%
//   manual           — not in open_positions.json, value >= min_notional
//   dust             — value < min_notional (collapsed in the UI)
//
// Values are USDT (qty * prices_usdt) and Rp (x usd_idr). The bot state folder is READ-ONLY.
import { NextResponse, type NextRequest } from 'next/server';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { TRADING_DIR, num } from '@/lib/trading';
import { stateMtimes } from '@/lib/trading-sync';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MISMATCH_TOLERANCE = 0.001; // 0.1%

type Class = 'cash' | 'managed' | 'managed_mismatch' | 'manual' | 'dust';

interface Holding {
  asset: string;
  symbol: string; // ASSET_USDT (or the asset for cash)
  qty: number;
  free: number;
  locked: number;
  priceUsdt: number | null;
  valueUsdt: number | null;
  valueIdr: number | null;
  minNotional: number | null;
  classification: Class;
  managedQty: number | null; // open_positions qty when applicable
  qtyDiffPct: number | null;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(path.join(TRADING_DIR, 'state', file), 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, '')) as T;
  } catch {
    return null;
  }
}

interface Snapshot {
  generated_wib?: string;
  balances?: { asset?: string; free?: unknown; locked?: unknown }[];
  prices_usdt?: Record<string, unknown>;
  min_notional?: Record<string, unknown>;
  usd_idr?: unknown;
}

interface OpenPositions {
  positions?: Record<string, { qty?: unknown }>;
  updated_wib?: string;
}

export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  const [snap, openPos, mtimes] = await Promise.all([
    readJson<Snapshot>('account_snapshot.json'),
    readJson<OpenPositions>('open_positions.json'),
    stateMtimes(['account_snapshot.json', 'open_positions.json']),
  ]);

  if (!snap || !Array.isArray(snap.balances)) {
    return NextResponse.json({
      available: false,
      reason: 'waiting_snapshot',
      generatedWib: null,
      snapshotMtimeMs: mtimes['account_snapshot.json'] ?? null,
      openPositionsMtimeMs: mtimes['open_positions.json'] ?? null,
      usdIdr: null,
      holdings: [],
      summary: null,
    });
  }

  const prices = (snap.prices_usdt ?? {}) as Record<string, unknown>;
  const minNotional = (snap.min_notional ?? {}) as Record<string, unknown>;
  const usdIdr = num(snap.usd_idr);

  const positions = openPos?.positions ?? {};
  const managedQtyBySymbol: Record<string, number> = {};
  for (const [sym, p] of Object.entries(positions)) {
    const q = num(p?.qty);
    if (q !== null) managedQtyBySymbol[sym] = q;
  }

  const holdings: Holding[] = [];
  for (const b of snap.balances) {
    const asset = String(b.asset ?? '').trim().toUpperCase();
    const free = num(b.free) ?? 0;
    const locked = num(b.locked) ?? 0;
    const qty = free + locked;
    if (!asset || !(qty > 0)) continue;

    const isCash = asset === 'USDT' || asset === 'IDR';
    const symbol = isCash ? asset : `${asset}_USDT`;
    let priceUsdt: number | null;
    if (asset === 'USDT') priceUsdt = 1;
    else if (asset === 'IDR') priceUsdt = usdIdr && usdIdr > 0 ? 1 / usdIdr : null;
    else priceUsdt = num(prices[symbol]);

    const valueUsdt = priceUsdt !== null ? qty * priceUsdt : null;
    const valueIdr = valueUsdt !== null && usdIdr ? valueUsdt * usdIdr : asset === 'IDR' ? qty : null;
    const minN = isCash ? null : num(minNotional[symbol]);

    let classification: Class;
    let managedQty: number | null = null;
    let qtyDiffPct: number | null = null;
    if (isCash) {
      classification = 'cash';
    } else if (symbol in managedQtyBySymbol) {
      managedQty = managedQtyBySymbol[symbol];
      const denom = Math.max(Math.abs(managedQty), Math.abs(qty));
      qtyDiffPct = denom > 0 ? (Math.abs(managedQty - qty) / denom) * 100 : 0;
      classification = qtyDiffPct <= MISMATCH_TOLERANCE * 100 ? 'managed' : 'managed_mismatch';
    } else if (minN !== null && valueUsdt !== null && valueUsdt < minN) {
      classification = 'dust';
    } else if (minN === null && valueUsdt !== null && valueUsdt < 5) {
      // No min_notional entry -> fall back to the common $5 floor.
      classification = 'dust';
    } else {
      classification = 'manual';
    }

    holdings.push({
      asset,
      symbol,
      qty,
      free,
      locked,
      priceUsdt,
      valueUsdt,
      valueIdr,
      minNotional: minN,
      classification,
      managedQty,
      qtyDiffPct,
    });
  }

  // ---- sort: cash first, then managed, mismatch, manual by value desc, dust last ----
  const rank: Record<Class, number> = { cash: 0, managed: 1, managed_mismatch: 2, manual: 3, dust: 4 };
  holdings.sort((a, b) => {
    if (rank[a.classification] !== rank[b.classification]) return rank[a.classification] - rank[b.classification];
    return (b.valueUsdt ?? 0) - (a.valueUsdt ?? 0);
  });

  const sum = (rows: Holding[]) => rows.reduce((acc, h) => acc + (h.valueUsdt ?? 0), 0);
  const byClass = (c: Class) => holdings.filter((h) => h.classification === c);

  const totalUsdt = sum(holdings);
  const dust = byClass('dust');

  const summary = {
    totalUsdt,
    totalIdr: usdIdr ? totalUsdt * usdIdr : null,
    cashUsdt: sum(byClass('cash')),
    managedUsdt: sum([...byClass('managed'), ...byClass('managed_mismatch')]),
    manualUsdt: sum(byClass('manual')),
    dustUsdt: sum(dust),
    dustCount: dust.length,
    cashCount: byClass('cash').length,
    managedCount: byClass('managed').length,
    mismatchCount: byClass('managed_mismatch').length,
    manualCount: byClass('manual').length,
    counts: holdings.length,
  };

  return NextResponse.json(
    {
      available: true,
      generatedWib: typeof snap.generated_wib === 'string' ? snap.generated_wib : null,
      snapshotMtimeMs: mtimes['account_snapshot.json'] ?? null,
      openPositionsMtimeMs: mtimes['open_positions.json'] ?? null,
      usdIdr,
      managedQtyBySymbol,
      holdings,
      summary,
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}

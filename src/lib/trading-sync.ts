import { promises as fs } from 'fs';
import path from 'path';
import { TRADING_DIR } from './trading';
import { getTradingDb, type TxType, type TxSource } from './trading-db';
import { num } from './trading';

/**
 * Idempotent sync of bot state files (TRADING_DIR/state) into data/trading.db.
 *
 * Throttled: a sync only runs when a source file's mtime moved since the last
 * run, or at most once per THROTTLE_MS. Called opportunistically from the
 * state / transactions API routes so the DB stays fresh without a daemon.
 *
 * the bot state folder state is READ-ONLY here; we never write to it.
 */

const STATE_DIR = path.join(TRADING_DIR, 'state');
const LEDGER_FILE = 'trade_ledger.json';
const EXCHANGE_FILE = 'exchange_history.json';

const THROTTLE_MS = 4000;

let lastRunMs = 0;
let inFlight: Promise<SyncResult> | null = null;
let lastMtimes: Record<string, number | null> = {};

export interface SyncResult {
  ran: boolean;
  reason: string;
  inserted: number;
  total: number;
  ledgerMtimeMs: number | null;
  exchangeMtimeMs: number | null;
  sources: TxSource[];
}

/** mtime in ms, or null when the file does not exist. */
async function mtimeMs(file: string): Promise<number | null> {
  try {
    const st = await fs.stat(path.join(STATE_DIR, file));
    return Math.floor(st.mtimeMs);
  } catch {
    return null;
  }
}

async function readJsonArray(file: string): Promise<Record<string, unknown>[]> {
  try {
    const txt = await fs.readFile(path.join(STATE_DIR, file), 'utf8');
    const parsed = JSON.parse(txt);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

interface ExchangeHistory {
  exported_wib?: string;
  trades?: Record<string, unknown>[];
  deposits?: Record<string, unknown>[];
  withdrawals?: Record<string, unknown>[];
}

/**
 * Read exchange_history.json. NOTE: it is an OBJECT `{trades, deposits,
 * withdrawals}`, not a flat array — reading it with readJsonArray (array-only)
 * silently yields [] and NOTHING from the exchange ever lands in the DB.
 */
async function readExchangeHistory(): Promise<ExchangeHistory | null> {
  try {
    const txt = await fs.readFile(path.join(STATE_DIR, EXCHANGE_FILE), 'utf8');
    const parsed = JSON.parse(txt);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as ExchangeHistory;
    if (Array.isArray(parsed)) return { trades: parsed as Record<string, unknown>[] };
    return null;
  } catch {
    return null;
  }
}

/** epoch ms → 'YYYY-MM-DD HH:mm:ss' in WIB (UTC+7). */
function msToWib(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms + 7 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** 'dd Mon' style WIB strings → epoch ms. Accepts 'YYYY-MM-DD HH:mm:ss [WIB]'. */
function wibToMs(v: unknown): number {
  if (typeof v !== 'string') return 0;
  const cleaned = v.replace(/\s*WIB\s*$/i, '').trim();
  const iso = cleaned.replace(' ', 'T') + '+07:00';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/** exit reason → normalised type. Fallback: manual_trade for unknown exits. */
function reasonToType(reason: unknown): TxType {
  const r = String(reason ?? '').toUpperCase();
  if (r.includes('DUST')) return 'dust_writeoff';
  if (r.includes('TP1')) return 'tp1';
  if (r.includes('TP2')) return 'tp2';
  if (r.includes('STOP') || r.includes('SL')) return 'sl';
  if (r.includes('BREAKEVEN') || r.includes('BE')) return 'be';
  return 'manual_trade';
}

/** Normalise a WIB timestamp string so cosmetic drift (trailing ' WIB',
 *  surrounding spaces, seconds formatting) can't change the identity of a row. */
function normWib(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\s*WIB\s*$/i, '').trim();
}

/** Normalise a numeric-ish ledger field to a stable string. */
function normNum(v: unknown): string {
  const n = num(v);
  if (n === null) return String(v ?? '');
  // 8 dp is finer than any exchange tick; kills "0.096" vs "0.09600000" drift.
  return n.toFixed(8);
}

/**
 * Build the deterministic UNIQUE key pieces for a ledger row.
 *
 * Content-based, NOT index-based: the earlier key included the array index plus
 * raw timestamp strings, so any ledger reorder or a ' WIB' suffix drift rewrote
 * the key and duplicated the row. Here the identity is the trade's own content
 * (symbol + open + close + entry + exit + qty + pnl + reason), and an occurrence
 * counter disambiguates genuinely identical rows within the same ledger.
 */
function ledgerKeys(row: Record<string, unknown>, occurrence: number): { order_id: string; trade_id: string } {
  const stable = [
    String(row.symbol ?? ''),
    normWib(row.opened_wib),
    normWib(row.closed_wib),
    normNum(row.entry),
    normNum(row.exit),
    normNum(row.qty),
    normNum(row.pnl_usdt),
    String(row.reason ?? '').toUpperCase(),
    occurrence,
  ].join('|');
  return { order_id: 'LEDGER', trade_id: stable };
}

async function upsertLedgerRows(rate: number | null): Promise<number> {
  const rows = await readJsonArray(LEDGER_FILE);
  const db = getTradingDb();
  const stmt = db.prepare(
    `INSERT INTO transactions
       (ts_ms, ts_wib, symbol, side, type, qty, price, fee, fee_asset, pnl_usd, pnl_idr, source, order_id, trade_id, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ledger', ?, ?, ?)
     ON CONFLICT(source, order_id, trade_id, type) DO UPDATE SET
       ts_ms=excluded.ts_ms, ts_wib=excluded.ts_wib, symbol=excluded.symbol, side=excluded.side,
       qty=excluded.qty, price=excluded.price, pnl_usd=excluded.pnl_usd, pnl_idr=excluded.pnl_idr,
       raw_json=excluded.raw_json`,
  );
  let inserted = 0;
  const liveTradeIds: string[] = [];
  // Occurrence counter: identical content rows within one ledger get 1,2,3…
  const seen = new Map<string, number>();
  rows.forEach((row) => {
    const base = [
      String(row.symbol ?? ''),
      normWib(row.opened_wib),
      normWib(row.closed_wib),
      normNum(row.entry),
      normNum(row.exit),
      normNum(row.qty),
      normNum(row.pnl_usdt),
      String(row.reason ?? '').toUpperCase(),
    ].join('|');
    const occ = (seen.get(base) ?? 0) + 1;
    seen.set(base, occ);

    const keys = ledgerKeys(row, occ);
    liveTradeIds.push(keys.trade_id);
    const type = reasonToType(row.reason);
    const tsWib = (row.closed_wib ?? row.opened_wib ?? '') as string;
    const tsMs = wibToMs(tsWib);
    const symbol = (row.symbol as string) ?? null;
    const qty = num(row.qty);
    const exitPx = num(row.exit);
    const pnlUsd = num(row.pnl_usdt);
    const pnlIdr = pnlUsd !== null && rate ? pnlUsd * rate : null;
    const raw = JSON.stringify({ ...row, _rate: rate });
    const res = stmt.run(
      tsMs,
      normWib(tsWib),
      symbol,
      'sell',
      type,
      qty,
      exitPx,
      null,
      null,
      pnlUsd,
      pnlIdr,
      keys.order_id,
      keys.trade_id,
      raw,
    );
    if (res.changes > 0) inserted += 1;
  });

  // Reconcile: drop ledger-sourced rows that no longer map to a live entry
  // (e.g. duplicates written by the old index-based key, or removed entries).
  const placeholders = liveTradeIds.map(() => '?').join(',');
  if (liveTradeIds.length > 0) {
    const del = db
      .prepare(`DELETE FROM transactions WHERE source='ledger' AND trade_id NOT IN (${placeholders})`)
      .run(...liveTradeIds);
    if (del.changes > 0) inserted -= del.changes;
  } else {
    db.prepare(`DELETE FROM transactions WHERE source='ledger'`).run();
  }
  return inserted;
}

/**
 * Ingest exchange fills, deposits and withdrawals from exchange_history.json.
 *
 * Exchange rows use `time_ms` (not `ts_ms`/`time_wib`), `side` is BUY/SELL, and
 * many SELL rows carry `price: 0` (the export omits exit price) — we keep 0 and
 * let the UI render "—". USDT_IDR fills are conversions; IDR deposits are
 * deposits. Fills without a ledger counterpart are treated as external.
 */
/**
 * Decide which exchange SELL fills correspond to a bot-managed ledger exit.
 *
 * The ledger (trade_ledger.json) carries NO order_id/trade_id — only
 * symbol/qty/entry/exit/reason — so the brief's "match by order_id" cannot be
 * done literally. Neither can time matching: exchange fill times are offset
 * from the ledger's closed_wib by varying amounts, so matching by
 * to +1431 min across the current export), so a time window either misses or
 * cross-matches. What IS stable is the traded QUANTITY per symbol: a bot exit
 * sells (within rounding) exactly the qty recorded in the ledger, while manual
 * fills have no ledger counterpart and stay external/manual rows.
 *
 * So: greedily match each exchange SELL to an unused ledger row with the same
 * symbol and a qty within QTY_TOL. Returns the set of matched exchange keys
 * `${order_id}|${trade_id}`.
 */
const QTY_TOL = 0.02; // 2% relative tolerance (ledger rounds qty to 8dp)

function matchBotSells(
  ledger: Record<string, unknown>[],
  trades: Record<string, unknown>[],
): Set<string> {
  const ledgerRows = ledger
    .map((r) => ({ symbol: String(r.symbol ?? ''), qty: num(r.qty) }))
    .filter((r) => r.symbol && r.qty !== null);
  const used = new Set<number>();
  const matched = new Set<string>();
  for (const t of trades) {
    if (String(t.side ?? '').toUpperCase() !== 'SELL') continue;
    const sym = String(t.symbol ?? '');
    const qty = num(t.qty);
    if (!sym || qty === null) continue;
    let pick = -1;
    for (let i = 0; i < ledgerRows.length; i += 1) {
      if (used.has(i)) continue;
      const lr = ledgerRows[i];
      if (lr.symbol !== sym || lr.qty === null) continue;
      const denom = Math.max(Math.abs(lr.qty), Math.abs(qty));
      if (denom > 0 && Math.abs(lr.qty - qty) / denom <= QTY_TOL) {
        pick = i;
        break;
      }
    }
    if (pick >= 0) {
      used.add(pick);
      const orderId = String(t.order_id ?? t.orderId ?? '');
      const tradeId = String(t.trade_id ?? t.tradeId ?? orderId);
      matched.add(`${orderId}|${tradeId}`);
    }
  }
  return matched;
}

async function upsertExchangeRows(rate: number | null): Promise<number> {
  const hist = await readExchangeHistory();
  if (!hist) return 0;
  const trades = Array.isArray(hist.trades) ? hist.trades : [];
  const deposits = Array.isArray(hist.deposits) ? hist.deposits : [];
  const withdrawals = Array.isArray(hist.withdrawals) ? hist.withdrawals : [];
  if (trades.length === 0 && deposits.length === 0 && withdrawals.length === 0) return 0;

  // Which exchange SELL fills map to a bot exit recorded in the ledger.
  const ledgerRows = await readJsonArray(LEDGER_FILE);
  const botKeys = matchBotSells(ledgerRows, trades);

  const db = getTradingDb();
  const stmt = db.prepare(
    `INSERT INTO transactions
       (ts_ms, ts_wib, symbol, side, type, qty, price, fee, fee_asset, pnl_usd, pnl_idr, source, order_id, trade_id, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'exchange', ?, ?, ?)
     ON CONFLICT(source, order_id, trade_id, type) DO UPDATE SET
       ts_ms=excluded.ts_ms, ts_wib=excluded.ts_wib, symbol=excluded.symbol, side=excluded.side,
       qty=excluded.qty, price=excluded.price, fee=excluded.fee, pnl_usd=excluded.pnl_usd,
       pnl_idr=excluded.pnl_idr, raw_json=excluded.raw_json`,
  );
  let inserted = 0;
  const liveKeys: string[] = []; // order_id|trade_id|type
  const push = (key: string) => liveKeys.push(key);

  for (const row of trades) {
    const sym = (row.symbol as string) ?? null;
    const side = (row.side as string) ?? null;
    const tsMs = num(row.time_ms) ?? num(row.ts_ms) ?? wibToMs(row.time_wib ?? row.ts_wib);
    const orderId = String(row.order_id ?? row.orderId ?? '');
    const tradeId = String(row.trade_id ?? row.tradeId ?? orderId);
    const type: TxType = sym === 'USDT_IDR' ? 'conversion' : 'manual_trade';
    const qty = num(row.qty);
    const price = num(row.price);
    const isBot = botKeys.has(`${orderId}|${tradeId}`);
      const label = isBot ? 'bot' : undefined;
    const raw = JSON.stringify({ ...row, _rate: rate, _label: label });
    stmt.run(
      tsMs,
      msToWib(tsMs),
      sym,
      side,
      type,
      qty,
      price,
      num(row.fee),
      (row.fee_asset as string) ?? null,
      null,
      null,
      orderId,
      tradeId,
      raw,
    );
    push(`${orderId}|${tradeId}|${type}`);
    inserted += 1;
  }

  for (const row of deposits) {
    const asset = (row.asset as string) ?? 'IDR';
    const tsMs = num(row.time_ms) ?? num(row.ts_ms) ?? 0;
    const amount = num(row.amount);
    const orderId = String(row.tx_id ?? row.order_id ?? `DEP${tsMs}`);
    const tradeId = orderId;
    stmt.run(
      tsMs,
      msToWib(tsMs),
      asset,
      'deposit',
      'deposit',
      amount,
      null,
      null,
      null,
      null,
      null,
      orderId,
      tradeId,
      JSON.stringify({ ...row, _rate: rate }),
    );
    push(`${orderId}|${tradeId}|deposit`);
    inserted += 1;
  }

  for (const row of withdrawals) {
    const asset = (row.asset as string) ?? 'IDR';
    const tsMs = num(row.time_ms) ?? num(row.ts_ms) ?? 0;
    const amount = num(row.amount);
    const orderId = String(row.tx_id ?? row.order_id ?? `WD${tsMs}`);
    const tradeId = orderId;
    stmt.run(
      tsMs,
      msToWib(tsMs),
      asset,
      'withdrawal',
      'withdrawal',
      amount,
      null,
      null,
      null,
      null,
      null,
      orderId,
      tradeId,
      JSON.stringify({ ...row, _rate: rate }),
    );
    push(`${orderId}|${tradeId}|withdrawal`);
    inserted += 1;
  }

  // Reconcile: drop exchange-sourced rows no longer present in the export.
  if (liveKeys.length > 0) {
    const rowsNow = db.prepare(`SELECT id, order_id, trade_id, type FROM transactions WHERE source='exchange'`).all() as {
      id: number;
      order_id: string | null;
      trade_id: string | null;
      type: string;
    }[];
    const live = new Set(liveKeys);
    const del = db.prepare('DELETE FROM transactions WHERE id = ?');
    for (const r of rowsNow) {
      if (!live.has(`${r.order_id ?? ''}|${r.trade_id ?? ''}|${r.type}`)) del.run(r.id);
    }
  }
  return inserted;
}

/**
 * Run a sync, throttled and single-flight. `force` bypasses the mtime gate
 * (still throttled) — used by the state route when it wants a fresh picture.
 */
export async function syncTransactions(
  opts: { rate?: number | null; force?: boolean } = {},
): Promise<SyncResult> {
  const now = Date.now();
  const [ledM, exM] = await Promise.all([mtimeMs(LEDGER_FILE), mtimeMs(EXCHANGE_FILE)]);

  const mtimeChanged =
    ledM !== lastMtimes[LEDGER_FILE] || exM !== lastMtimes[EXCHANGE_FILE];
  const dueThrottle = now - lastRunMs >= THROTTLE_MS;

  if (!opts.force && !mtimeChanged && !dueThrottle) {
    const db = getTradingDb();
    const total = (db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;
    return {
      ran: false,
      reason: 'throttled',
      inserted: 0,
      total,
      ledgerMtimeMs: ledM,
      exchangeMtimeMs: exM,
      sources: [],
    };
  }

  if (inFlight) return inFlight;

  inFlight = (async (): Promise<SyncResult> => {
    const rate = opts.rate ?? null;
    let inserted = 0;
    inserted += await upsertLedgerRows(rate);
    inserted += await upsertExchangeRows(rate);

    const db = getTradingDb();
    const total = (db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;
    lastRunMs = Date.now();
    lastMtimes = { [LEDGER_FILE]: ledM, [EXCHANGE_FILE]: exM };
    const sources: TxSource[] = ['ledger'];
    if (exM !== null) sources.push('exchange');
    return {
      ran: true,
      reason: mtimeChanged ? 'mtime-changed' : 'throttle',
      inserted,
      total,
      ledgerMtimeMs: ledM,
      exchangeMtimeMs: exM,
      sources,
    };
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/** Expose source file mtimes for the state route (no sync side effects). */
export async function stateMtimes(files: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  await Promise.all(
    files.map(async (f) => {
      out[f] = await mtimeMs(f);
    }),
  );
  return out;
}

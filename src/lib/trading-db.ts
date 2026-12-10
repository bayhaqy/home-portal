import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Trading transaction store (data/trading.db).
 *
 * Separate from home.db (users/sessions/audit). Holds one normalised row per
 * trading event so the Riwayat view can filter/paginate/search server-side
 * instead of slicing the raw trade_ledger.json in memory.
 *
 * Lazy singleton for the same reason as src/lib/db.ts: `next build` evaluates
 * route modules in parallel workers, and opening + CREATE TABLE from several
 * workers at once races ("database is locked"). We only open on first use.
 */

export type TxType =
  | 'entry'
  | 'tp1'
  | 'tp2'
  | 'sl'
  | 'be'
  | 'dust_writeoff'
  | 'deposit'
  | 'withdrawal'
  | 'conversion'
  | 'manual_trade';

export type TxSource = 'ledger' | 'exchange';

export interface TxRow {
  id: number;
  ts_ms: number;
  ts_wib: string;
  symbol: string | null;
  side: string | null;
  type: TxType;
  qty: number | null;
  price: number | null;
  fee: number | null;
  fee_asset: string | null;
  pnl_usd: number | null;
  pnl_idr: number | null;
  source: TxSource;
  order_id: string | null;
  trade_id: string | null;
  raw_json: string | null;
}

let dbInstance: DatabaseSync | null = null;

export function getTradingDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dataDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'trading.db'));
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY,
    ts_ms INTEGER,
    ts_wib TEXT,
    symbol TEXT,
    side TEXT,
    type TEXT,
    qty REAL,
    price REAL,
    fee REAL,
    fee_asset TEXT,
    pnl_usd REAL,
    pnl_idr REAL,
    source TEXT,
    order_id TEXT,
    trade_id TEXT,
    raw_json TEXT,
    UNIQUE(source, order_id, trade_id, type)
  );
  CREATE INDEX IF NOT EXISTS idx_tx_ts ON transactions(ts_ms);
  CREATE INDEX IF NOT EXISTS idx_tx_symbol ON transactions(symbol);
  CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
  CREATE INDEX IF NOT EXISTS idx_tx_source ON transactions(source);
  `);
  dbInstance = db;
  return db;
}

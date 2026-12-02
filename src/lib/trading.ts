import { promises as fs } from 'fs';
import path from 'path';

// Optional module (TRADING_ENABLED=1). A trading bot on this same host writes JSON state files
// into TRADING_DIR/state; the portal reads them directly (read-only).
//
// IMPORTANT: the path MUST stay dynamic (array join, not a string literal).
// Turbopack statically traces fs.readFile calls whose path it can compute
// and tries to bundle the referenced file; a literal absolute path outside
// the project root makes `next build` fail on the PC with TurbopackInternalError.
const TRADING_DIR = process.env.TRADING_DIR ?? path.join(process.cwd(), 'data', 'trading');
const STATE_DIR = path.join(TRADING_DIR, 'state');

export interface Heartbeat {
  last_cycle_at_wib?: string;
  last_cycle_wib?: string;
  equity_usdt?: number | string | null;
  open_positions?: unknown[] | Record<string, unknown>;
  open_orders?: number;
  halted?: string | boolean | null;
  dry_run?: boolean;
  error?: string | null;
}

export interface StrategySetup {
  symbol: string;
  action: string;
  setup_type?: string;
  entry_price?: number;
  entry_zone_min?: number;
  entry_zone_max?: number;
  stop_loss?: number;
  take_profit_1?: number;
  take_profit_2?: number;
  allocation_usdt?: number;
  cancel_if_price_breaks?: number;
  order_expiry_minutes?: number;
  require_haiku_confirmation?: boolean;
  allow_bearish_entry?: boolean;
  rationale_summary?: string;
}

export interface DailyStrategy {
  generated_at_wib?: string;
  valid_until_wib?: string;
  market_regime?: string;
  stock_regime?: string;
  gold_regime?: string;
  halt_all_trading?: boolean;
  rationale_summary?: string;
  setups?: StrategySetup[];
}

export interface TradeEntry {
  symbol?: string;
  qty?: string | number;
  entry?: string | number;
  exit?: string | number;
  pnl_usdt?: number;
  pnl_pct?: number;
  reason?: string;
  opened_wib?: string;
  closed_wib?: string;
}

export interface ScannerPick {
  symbol?: string;
  score?: number;
  setup_type?: string;
  why?: string[];
}

export interface MarketSnapshot {
  generated_at_wib?: string;
  account?: { usdt_free?: number; usdt_locked?: number };
  risk_limits?: Record<string, unknown>;
  pairs?: Record<string, { last_price?: number; change_pct?: number }>;
  scanner_picks?: ScannerPick[];
  sentiment?: { fear_greed?: unknown };
  recent_performance?: {
    exits_7d?: number;
    win_rate_pct?: number;
    net_pnl_usdt_7d?: number;
  };
}

export interface EquityBaseline {
  day?: string;
  equity_usdt?: number | string;
  recorded_wib?: string;
}

export interface TradingData {
  heartbeat: Heartbeat | null;
  strategy: DailyStrategy | null;
  universe: string[];
  universeGeneratedAt: string | null;
  allowedSymbols: string[];
  positions: Record<string, Record<string, unknown>>;
  positionsUpdatedWib: string | null;
  tradesByDay: Record<string, number>;
  trades: TradeEntry[];
  snapshot: MarketSnapshot | null;
  baseline: EquityBaseline | null;
  equitySeries: EquitySeries | null;
  filesOk: Record<string, boolean>;
}

async function readJson<T>(file: string): Promise<{ data: T | null; ok: boolean }> {
  try {
    const raw = await fs.readFile(path.join(STATE_DIR, file), 'utf8');
  return { data: JSON.parse(raw) as T, ok: true };
  } catch {
  return { data: null, ok: false };
  }
}

/** Parse a value that may be a number, a numeric string, or null. */
export function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Executor allow-list (executor.py load_strategy, 2026-11-29): config pairs +
// stocks.symbols + universe. Stocks are not in the universe, so universe-only
// checks wrongly halt TSLAB_USDT. No YAML dep: parse the flow lists directly.
async function readConfigAllowedSymbols(): Promise<string[]> {
  try {
    const raw = await fs.readFile(path.join(TRADING_DIR, 'config.yaml'), 'utf8');
    const list = (x: string): string[] => x.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    const p = raw.match(/^\s*pairs:\s*\[([^\]]*)\]/m);
    const s = raw.slice(raw.search(/^\s*stocks:/m)).match(/symbols:\s*\[([\s\S]*?)\]/);
    return [...new Set([...(p ? list(p[1]) : []), ...(s ? list(s[1]) : [])])];
  } catch { return []; }
}

export async function loadTradingData(): Promise<TradingData> {
  const [hb, st, uni, pos, led, snap, base] = await Promise.all([
    readJson<Heartbeat>('heartbeat.json'),
    readJson<DailyStrategy>('daily_strategy.json'),
    readJson<{ generated_at_wib?: string; allowed_symbols?: string[] }>('universe.json'),
    readJson<{
      positions?: Record<string, Record<string, unknown>>;
      orders?: Record<string, unknown>;
      updated_wib?: string;
      trades_by_day?: Record<string, number>;
    }>('open_positions.json'),
    readJson<TradeEntry[]>('trade_ledger.json'),
    readJson<MarketSnapshot>('market_snapshot.json'),
    readJson<EquityBaseline>('equity_baseline.json'),
  ]);

 const universeList = Array.isArray(uni.data?.allowed_symbols) ? uni.data.allowed_symbols : [];
 const configAllowed = await readConfigAllowedSymbols();
 const allowedSymbols = Array.from(new Set([...configAllowed, ...universeList]));
  await recordEquitySnapshot(num(hb.data?.equity_usdt));
  return {
    heartbeat: hb.data,
    strategy: st.data,
    universe: universeList,
 allowedSymbols,
    universeGeneratedAt: uni.data?.generated_at_wib ?? null,
    positions:
      pos.data?.positions && typeof pos.data.positions === 'object'
        ? pos.data.positions
        : {},
    positionsUpdatedWib: pos.data?.updated_wib ?? null,
    tradesByDay: pos.data?.trades_by_day ?? {},
    trades: Array.isArray(led.data) ? led.data : [],
    snapshot: snap.data,
    baseline: base.data,
    equitySeries: buildEquitySeries(Array.isArray(led.data) ? led.data : [], base.data, num(hb.data?.equity_usdt)),
    filesOk: {
      heartbeat: hb.ok,
      strategy: st.ok,
      universe: uni.ok,
      positions: pos.ok,
      ledger: led.ok,
      snapshot: snap.ok,
      baseline: base.ok,
    },
  };
}

export interface EquityPoint {
  date: string;
  label: string;
  equity: number;
  pnl: number;
  trades: number;
}

export interface EquitySeries {
  points: EquityPoint[];
  startEquity: number | null;
  endEquity: number | null;
  change: number | null;
  changePct: number | null;
  periodLabel: string;
  sourceNote: string;
  /** Structured data behind sourceNote so the UI can localise it (null = no baseline). */
  sourceMeta: { days: number; totalPnl: number; baseline: number; baselineDay: string } | null;
  tradeCount: number;
}

export interface EquityHistoryPoint {
  at_wib: string;
  equity_usdt: number;
}

const EQUITY_HISTORY_FILE = "equity_history.json";
const EQUITY_SNAPSHOT_MIN_MS = 15 * 60 * 1000;

function wibNow(): string {
  return new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" });
}

function wibToMs(wib: string): number {
  const ms = Date.parse(wib.replace(" ", "T") + "+07:00");
  return Number.isFinite(ms) ? ms : 0;
}

async function readEquityHistory(): Promise<EquityHistoryPoint[]> {
  const res = await readJson<EquityHistoryPoint[]>(EQUITY_HISTORY_FILE);
  return Array.isArray(res.data) ? res.data : [];
}

export async function recordEquitySnapshot(equity: number | null): Promise<void> {
  try {
    if (equity === null || !Number.isFinite(equity)) return;
    const history = await readEquityHistory();
    const last = history[history.length - 1];
    const now = wibNow();
    if (last && wibToMs(now) - wibToMs(last.at_wib) < EQUITY_SNAPSHOT_MIN_MS) return;
    history.push({ at_wib: now, equity_usdt: equity });
    const trimmed = history.slice(-2000);
    await fs.writeFile(path.join(STATE_DIR, EQUITY_HISTORY_FILE), JSON.stringify(trimmed, null, 2), "utf8");
  } catch {
    return;
  }
}

export function buildEquitySeries(trades: TradeEntry[], baseline: EquityBaseline | null, currentEquity: number | null): EquitySeries | null {
  const byDay = new Map<string, { pnl: number; trades: number }>();
  for (const t of trades) {
    const closed = (t.closed_wib ?? t.opened_wib ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(closed)) continue;
    const pnl = num(t.pnl_usdt) ?? 0;
    const entry = byDay.get(closed) ?? { pnl: 0, trades: 0 };
    entry.pnl += pnl;
    entry.trades += 1;
    byDay.set(closed, entry);
  }
  const days = [...byDay.keys()].sort();
  if (days.length === 0) return null;
  const baselineEquity = num(baseline?.equity_usdt);
  const totalPnl = days.reduce((sum, d) => sum + (byDay.get(d)?.pnl ?? 0), 0);
  const points: EquityPoint[] = [];
  if (baselineEquity !== null) {
    let pnlAfter = 0;
    for (let i = days.length - 1; i >= 0; i--) {
      const d = days[i]!;
      const dayPnl = byDay.get(d)?.pnl ?? 0;
      points.unshift({ date: d, label: d, equity: baselineEquity - pnlAfter, pnl: dayPnl, trades: byDay.get(d)?.trades ?? 0 });
      pnlAfter += dayPnl;
    }
    if (currentEquity !== null) {
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
      const lastPoint = points[points.length - 1];
      if (lastPoint && lastPoint.date === today) {
        lastPoint.equity = currentEquity;
      } else if (lastPoint && today > lastPoint.date) {
        points.push({ date: today, label: today, equity: currentEquity, pnl: 0, trades: 0 });
      }
    }
  } else {
    let cum = 0;
    for (const d of days) {
      cum += byDay.get(d)?.pnl ?? 0;
      points.push({ date: d, label: d, equity: cum, pnl: byDay.get(d)?.pnl ?? 0, trades: byDay.get(d)?.trades ?? 0 });
    }
  }
  const startEquity = points[0]?.equity ?? null;
  const endEquity = points[points.length - 1]?.equity ?? null;
  const change = startEquity !== null && endEquity !== null ? endEquity - startEquity : null;
  const changePct = startEquity !== null && change !== null && startEquity !== 0 ? (change / startEquity) * 100 : null;
  const first = points[0]?.date ?? "";
  const last = points[points.length - 1]?.date ?? "";
  return {
    points,
    startEquity,
    endEquity,
    change,
    changePct,
    periodLabel: `${first} - ${last}`,
    sourceNote:
      baselineEquity !== null
        ? `Rekonstruksi dari trade_ledger.json (${days.length} hari trade, total ${totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)} USDT), dijangkar ke baseline harian ${baselineEquity.toFixed(2)} USDT (${baseline?.day ?? ""}). Asumsi: tidak ada deposit/penarikan di periode ini. Snapshot ekuitas mulai direkam ke equity_history.json untuk grafik harian ke depan.`
        : "Kumulatif P&L terealisasi dari trade_ledger.json - baseline harian tidak tersedia, jadi ini bukan ekuitas absolut.",
    sourceMeta: baselineEquity !== null ? { days: days.length, totalPnl, baseline: baselineEquity, baselineDay: baseline?.day ?? "" } : null,
    tradeCount: trades.length,
  };
}

// src/lib/trading/equity.ts
// FX-aware equity series for the Equity tab (Stage 5).
//
// PRIMARY source: state/equity_history.json inside TRADING_DIR — the portal's own
// snapshot recorder appends {at_wib, equity_usdt} rows here (read-only for us).
// We enrich each point with a USD/IDR rate, an IDR value, the external flow
// attributed to that point, and a time-weighted (flow-adjusted) index.
//
// FLOWS: a deposit/withdrawal is an EXTERNAL flow (changes equity without being
// performance). A USDT_IDR conversion is an INTERNAL move (idr->usdt inside the
// account) and is NOT a net flow — it is only a marker. TWR chains the
// per-step return r = (eq_i - flow_i)/eq_{i-1} - 1 so a deposit never shows up
// as return (that is what kills the old +500% artifact).
//
// Rates: a point uses its own usd_idr when present; equity_history rows do not
// carry one, so we backfill with the supplied current/daily rate and flag those
// points rateSource='backfill' so the UI can label them "kurs harian (backfill)".
import type { TxRow } from '../trading-db';

export interface EquityPoint {
  t: number; // epoch ms
  atWib: string; // 'YYYY-MM-DD HH:mm:ss'
  equityUsd: number;
  usdIdr: number | null;
  equityIdr: number | null;
  rateSource: 'row' | 'backfill' | 'none';
  flowUsd: number; // external flow attributed at this point (0 when none)
  flowLabel: string | null; // 'Deposit Rp20.000.000' etc.
  cumFlowUsd: number; // cumulative external flow up to & incl. this point
  twrIndex: number; // flow-adjusted index, 1.0 at the first point
  peakIndex: number; // running peak of twrIndex
  drawdownPct: number; // % below running peak (<= 0)
  segment: 'history' | 'prehistory';
}

export interface EquityMarker {
  t: number;
  kind: 'trade' | 'flow';
  // trade
  symbol?: string;
  type?: string; // tp1|tp2|sl|be|dust_writeoff
  pnlUsd?: number;
  // flow
  flowUsd?: number;
  flowKind?: 'deposit' | 'withdrawal' | 'conversion';
  label: string;
}

export interface EquityPeriodStat {
  key: '7d' | '30d' | '90d' | 'ytd' | 'all';
  label: string;
  startUsd: number | null;
  endUsd: number | null;
  returnUsdPct: number | null; // TWR (flow-adjusted) in USD terms
  returnIdrPct: number | null; // TWR in IDR terms (FX-aware)
  pnlUsd: number | null; // raw USD equity change minus flows (flow-adjusted PnL)
  fxEffectPct: number | null; // returnIdrPct - returnUsdPct (FX contribution)
  maxDrawdownPct: number | null;
  currentDrawdownPct: number | null;
  daysSincePeak: number | null;
  tradeCount: number;
  winRate: number | null;
  bestDayUsd: number | null;
  worstDayUsd: number | null;
}

export interface EquitySeries {
  available: boolean;
  reason?: string;
  points: EquityPoint[];
  markers: EquityMarker[];
  periods: EquityPeriodStat[];
  current: {
    equityUsd: number | null;
    equityIdr: number | null;
    usdIdr: number | null;
    todayFlowUsd: number;
    todayFlowLabel: string | null;
    todayPnlUsd: number | null; // raw change minus today's external flow
    todayChangeUsd: number | null; // raw equity change today
    todayAtWib: string | null;
  };
  usdIdr: { rate: number | null; source: string | null; stale: boolean };
  historyMtimeMs: number | null;
  historyCount: number;
  hasBackfill: boolean;
}

const WIB_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 86400e3;

/** 'YYYY-MM-DD HH:mm:ss' (WIB) → epoch ms. */
export function wibMs(atWib: string): number {
  const ms = Date.parse(atWib.replace(' ', 'T') + '+07:00');
  return Number.isFinite(ms) ? ms : 0;
}

/** epoch ms → 'YYYY-MM-DD' in WIB. */
function wibDay(ms: number): string {
  return new Date(ms + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

const FLOW_TYPES = new Set(['deposit', 'withdrawal', 'conversion']);
const TRADE_TYPES = new Set(['tp1', 'tp2', 'sl', 'be', 'dust_writeoff', 'manual_trade']);

export interface EquityHistoryRow {
  at_wib?: string;
  equity_usdt?: number | string;
  usd_idr?: number | string;
}

export interface BuildEquityOpts {
  rows: EquityHistoryRow[];
  txs: TxRow[];
  dailyRate: number | null; // Frankfurter / current rate (backfill)
  rateSourceLabel: string | null;
  historyMtimeMs: number | null;
  /** Optional pre-history baseline reconstruction (dashed segment). */
  prehistory?: { t: number; atWib: string; equityUsd: number; label: string } | null;
}

function toNum(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * External flow value in USD for a `deposit`/`withdrawal` row. Amounts are in
 * the row's own asset (IDR deposits carry qty in IDR); convert with the given
 * rate. Conversions return 0 — internal moves are never external flows.
 */
function flowUsdOf(tx: TxRow, usdIdr: number | null): { usd: number; kind: 'deposit' | 'withdrawal'; label: string } | null {
  const type = tx.type;
  if (type !== 'deposit' && type !== 'withdrawal') return null;
  const qty = toNum(tx.qty);
  if (qty === null || qty === 0) return null;
  const asset = (tx.symbol ?? 'IDR').toUpperCase();
  const sign = type === 'withdrawal' ? -1 : 1;
  let usd: number;
  if (asset === 'IDR') {
    if (!usdIdr) return null;
    usd = (qty / usdIdr) * sign;
  } else if (asset === 'USDT' || asset === 'USD') {
    usd = qty * sign;
  } else {
    // Unknown asset: treat as USD 1:1 only if price known; else skip.
    return null;
  }
  const label =
    type === 'deposit'
      ? asset === 'IDR'
        ? `Deposit Rp${Math.round(qty).toLocaleString('id-ID')}`
        : `Deposit ${qty.toLocaleString('en-US', { maximumFractionDigits: 8 })} ${asset}`
      : asset === 'IDR'
        ? `Penarikan Rp${Math.round(Math.abs(qty)).toLocaleString('id-ID')}`
        : `Penarikan ${Math.abs(qty).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${asset}`;
  return { usd, kind: type, label };
}

export function buildEquitySeries(opts: BuildEquityOpts): EquitySeries {
  const dailyRate = opts.dailyRate;
  const history = (opts.rows ?? [])
    .map((r) => {
      const t = wibMs(String(r.at_wib ?? ''));
      const eq = toNum(r.equity_usdt);
      const rate = toNum(r.usd_idr);
      return t > 0 && eq !== null ? { t, atWib: String(r.at_wib), eq, rate } : null;
    })
    .filter((x): x is { t: number; atWib: string; eq: number; rate: number | null } => x !== null)
    .sort((a, b) => a.t - b.t)
    .filter((p, i, arr) => i === 0 || p.t !== arr[i - 1].t);

  if (history.length === 0) {
    return {
      available: false,
      reason: 'menunggu snapshot ekuitas',
      points: [],
      markers: [],
      periods: [],
      current: {
        equityUsd: null,
        equityIdr: null,
        usdIdr: dailyRate,
        todayFlowUsd: 0,
        todayFlowLabel: null,
        todayPnlUsd: null,
        todayChangeUsd: null,
        todayAtWib: null,
      },
      usdIdr: { rate: dailyRate, source: opts.rateSourceLabel, stale: false },
      historyMtimeMs: opts.historyMtimeMs,
      historyCount: 0,
      hasBackfill: false,
    };
  }

  // ---- external flows (deposits/withdrawals) from tx history -------------
  const flows: { t: number; usd: number; label: string; kind: 'deposit' | 'withdrawal'; anchorIdx?: number; observedJump?: number }[] = [];
  const markers: EquityMarker[] = [];
  let hasBackfill = false;

  for (const tx of opts.txs ?? []) {
    const t = toNum(tx.ts_ms) ?? 0;
    if (t <= 0) continue;
    if (FLOW_TYPES.has(tx.type)) {
      const f = flowUsdOf(tx, dailyRate);
      if (f) {
        flows.push({ t, usd: f.usd, label: f.label, kind: f.kind });
        markers.push({ t, kind: 'flow', flowUsd: f.usd, flowKind: f.kind, label: f.label });
      } else if (tx.type === 'conversion') {
        // Internal move — a marker only, no flow.
        const qty = toNum(tx.qty);
        const label = qty !== null ? `Konversi ${qty.toLocaleString('id-ID', { maximumFractionDigits: 2 })} USDT` : 'Konversi USDT/IDR';
        markers.push({ t, kind: 'flow', flowUsd: 0, flowKind: 'conversion', label });
      }
    } else if (TRADE_TYPES.has(tx.type) && tx.type !== 'manual_trade') {
      const pnl = toNum(tx.pnl_usd);
      markers.push({
        t,
        kind: 'trade',
        symbol: tx.symbol ?? undefined,
        type: tx.type,
        pnlUsd: pnl ?? undefined,
        label: `${tx.symbol ?? ''} ${tx.type}`.trim(),
      });
    }
  }
  flows.sort((a, b) => a.t - b.t);
  markers.sort((a, b) => a.t - b.t);

  // ---- build points, attributing each flow to the point where equity JUMPS -
  // equity_history is sampled at ~15 min; a deposit does not necessarily land
  // between two samples adjacent to its tx timestamp (the bot wallet may only
  // pick it up cycles later). Attributing by timestamp alone would subtract a
  // large flow from a small equity base and explode TWR. So: for each external
  // flow, walk forward from its timestamp to the first point whose step change
  // is a genuine jump (>= 0.5x the flow, and >= $5), and treat THAT step as the
  // flow (the observed jump), which is exactly what TWR must remove. A flow
  // whose jump is never observed is left unattributed (it predates the series).
  const points: EquityPoint[] = [];
  let twr = 1;
  let peak = 1;
  let cumFlow = 0;
  let firstT = history[0].t;

  const POINT_JUMP_MIN = 5; // USD — ignore noise when hunting for the flow jump
  for (const f of flows) {
    if (f.t <= firstT) continue;
    let idx = -1;
    for (let i = 1; i < history.length; i += 1) {
      if (history[i].t < f.t) continue;
      const step = history[i].eq - history[i - 1].eq;
      if (step >= POINT_JUMP_MIN && step >= 0.5 * Math.abs(f.usd)) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) {
      // record on the flow object; step value overridden by the observed jump
      f.anchorIdx = idx;
      f.observedJump = history[idx].eq - history[idx - 1].eq;
    }
  }
  const flowByPoint = new Map<number, { usd: number; label: string; kind: 'deposit' | 'withdrawal' }[]>();
  for (const f of flows) {
    if (f.anchorIdx === undefined) continue;
    const list = flowByPoint.get(f.anchorIdx) ?? [];
    list.push({ usd: f.observedJump ?? f.usd, label: f.label, kind: f.kind });
    flowByPoint.set(f.anchorIdx, list);
    // Move the flow marker onto the point where the jump is actually observed,
    // so the marker and the TWR break line up on the chart.
    const mk = markers.find((m) => m.kind === 'flow' && m.label === f.label);
    if (mk) mk.t = history[f.anchorIdx].t;
  }

  for (let i = 0; i < history.length; i += 1) {
    const h = history[i];
    const atPoint = flowByPoint.get(i) ?? [];
    const stepFlow = atPoint.reduce((a, x) => a + x.usd, 0);
    const labels = atPoint.map((x) => x.label);
    const prev = points[i - 1];
    if (prev) {
      const denom = prev.equityUsd;
      const stepRet = denom > 0 ? (h.eq - stepFlow) / denom - 1 : 0;
      twr *= 1 + stepRet;
    }
    peak = Math.max(peak, twr);
    cumFlow += stepFlow;
    const rate = h.rate ?? dailyRate;
    const rateSource: EquityPoint['rateSource'] = h.rate !== null ? 'row' : dailyRate !== null ? 'backfill' : 'none';
    if (rateSource === 'backfill') hasBackfill = true;
    points.push({
      t: h.t,
      atWib: h.atWib,
      equityUsd: h.eq,
      usdIdr: rate,
      equityIdr: rate !== null ? h.eq * rate : null,
      rateSource,
      flowUsd: stepFlow,
      flowLabel: labels.length ? labels.join(' · ') : null,
      cumFlowUsd: cumFlow,
      twrIndex: twr,
      peakIndex: peak,
      drawdownPct: peak > 0 ? (twr / peak - 1) * 100 : 0,
      segment: 'history',
    });
  }

  // ---- optional pre-history baseline segment (dashed, labelled) -----------
  if (opts.prehistory && opts.prehistory.t > 0 && opts.prehistory.t < points[0].t) {
    const ph = opts.prehistory;
    const rate = dailyRate;
    const phTwr = points[0].equityUsd > 0 ? ph.equityUsd / points[0].equityUsd : 1;
    points.unshift({
      t: ph.t,
      atWib: ph.atWib,
      equityUsd: ph.equityUsd,
      usdIdr: rate,
      equityIdr: rate !== null ? ph.equityUsd * rate : null,
      rateSource: rate !== null ? 'backfill' : 'none',
      flowUsd: 0,
      flowLabel: ph.label,
      cumFlowUsd: 0,
      twrIndex: phTwr,
      peakIndex: 1,
      drawdownPct: 0,
      segment: 'prehistory',
    });
    if (rate !== null) hasBackfill = true;
    firstT = ph.t;
  }

  const last = points[points.length - 1];

  // ---- period stats ------------------------------------------------------
  const periods = computePeriods(points, markers, opts.txs ?? []);

  // today
  const todayDay = wibDay(Date.now());
  const todayPoints = points.filter((p) => wibDay(p.t) === todayDay);
  let todayChange: number | null = null;
  let todayFlow = 0;
  let todayFlowLabel: string | null = null;
  if (todayPoints.length > 0) {
    const firstIdx = points.indexOf(todayPoints[0]);
    const base = firstIdx > 0 ? points[firstIdx - 1].equityUsd : todayPoints[0].equityUsd - todayPoints[0].flowUsd;
    todayChange = last.equityUsd - base;
    todayFlow = todayPoints.reduce((a, p) => a + p.flowUsd, 0);
    const flowLabels = todayPoints.map((p) => p.flowLabel).filter((x): x is string => !!x);
    todayFlowLabel = flowLabels.length ? flowLabels.join(' · ') : null;
  }

  return {
    available: points.length > 0,
    points,
    markers,
    periods,
    current: {
      equityUsd: last.equityUsd,
      equityIdr: last.equityIdr,
      usdIdr: last.usdIdr,
      todayFlowUsd: todayFlow,
      todayFlowLabel,
      todayPnlUsd: todayChange !== null ? todayChange - todayFlow : null,
      todayChangeUsd: todayChange,
      todayAtWib: last.atWib,
    },
    usdIdr: { rate: dailyRate, source: opts.rateSourceLabel, stale: false },
    historyMtimeMs: opts.historyMtimeMs,
    historyCount: history.length,
    hasBackfill,
  };
}

function computePeriods(points: EquityPoint[], markers: EquityMarker[], txs: TxRow[]): EquityPeriodStat[] {
  if (points.length === 0) return [];
  const end = points[points.length - 1];
  const nowMs = end.t;
  const defs: { key: EquityPeriodStat['key']; label: string; fromMs: number | null }[] = [
    { key: '7d', label: '7D', fromMs: nowMs - 7 * DAY_MS },
    { key: '30d', label: '30D', fromMs: nowMs - 30 * DAY_MS },
    { key: '90d', label: '90D', fromMs: nowMs - 90 * DAY_MS },
    { key: 'ytd', label: 'YTD', fromMs: Date.parse(wibDay(nowMs).slice(0, 4) + '-01-01T00:00:00+07:00') },
    { key: 'all', label: 'All', fromMs: null },
  ];

  return defs.map(({ key, label, fromMs }) => {
    // window points: the base is the last point strictly before fromMs (or the
    // first point for 'all'), then every point at/after fromMs.
    let winPts: EquityPoint[];
    let base: EquityPoint | null;
    if (fromMs === null) {
      winPts = points;
      base = { ...points[0], equityUsd: points[0].equityUsd, cumFlowUsd: 0 };
    } else {
      const idx = points.findIndex((p) => p.t >= fromMs);
      if (idx <= 0) {
        winPts = points;
        base = { ...points[0], equityUsd: points[0].equityUsd, cumFlowUsd: 0 };
      } else {
        base = points[idx - 1];
        winPts = points.slice(idx);
      }
    }
    if (winPts.length === 0) {
      return emptyStat(key, label);
    }
    const start = winPts[0];
    const endP = winPts[winPts.length - 1];

    // TWR over the window: chain the window's step returns (starting from base).
    let twr = 1;
    const seq = base && base !== start ? [base, ...winPts] : winPts;
    for (let i = 1; i < seq.length; i += 1) {
      const prev = seq[i - 1];
      const cur = seq[i];
      const stepFlow = cur.flowUsd;
      const denom = prev.equityUsd;
      const r = denom > 0 ? (cur.equityUsd - stepFlow) / denom - 1 : 0;
      twr *= 1 + r;
    }
    const returnUsdPct = (twr - 1) * 100;

    // IDR return: same chain but on equityIdr and IDR-denominated flows.
    let twrIdr = 1;
    let haveIdr = true;
    for (let i = 1; i < seq.length; i += 1) {
      const prev = seq[i - 1];
      const cur = seq[i];
      if (prev.equityIdr === null || cur.equityIdr === null || !prev.usdIdr) {
        haveIdr = false;
        break;
      }
      const stepFlowIdr = cur.flowUsd * (cur.usdIdr ?? 0);
      const r = prev.equityIdr > 0 ? (cur.equityIdr - stepFlowIdr) / prev.equityIdr - 1 : 0;
      twrIdr *= 1 + r;
    }
    const returnIdrPct = haveIdr ? (twrIdr - 1) * 100 : null;
    const fxEffectPct = returnIdrPct !== null ? returnIdrPct - returnUsdPct : null;

    // raw change minus flows = flow-adjusted PnL (USD)
    const rawChange = endP.equityUsd - start.equityUsd;
    const windowFlow = winPts.reduce((a, p) => a + p.flowUsd, 0);
    const pnlUsd = rawChange - windowFlow;

    // drawdown within window (index-based)
    const relIndex = seq.map((p) => p.twrIndex / (seq[0].twrIndex || 1));
    let peak = relIndex[0] ?? 1;
    let maxDd = 0;
    let sincePeakIdx = 0;
    for (let i = 0; i < relIndex.length; i += 1) {
      peak = Math.max(peak, relIndex[i]);
      const dd = peak > 0 ? (relIndex[i] / peak - 1) * 100 : 0;
      maxDd = Math.min(maxDd, dd);
      if (relIndex[i] >= peak) sincePeakIdx = i;
    }
    const currentDrawdownPct = peak > 0 ? (relIndex[relIndex.length - 1] / peak - 1) * 100 : 0;
    const daysSincePeak = seq[seq.length - 1] && seq[sincePeakIdx] ? Math.max(0, (seq[seq.length - 1].t - seq[sincePeakIdx].t) / DAY_MS) : 0;

    // trade stats from ledger closes in window
    const from = fromMs ?? -Infinity;
    const closes = txs.filter((tx) => TRADE_TYPES.has(tx.type) && tx.type !== 'manual_trade' && (toNum(tx.ts_ms) ?? 0) >= from);
    const wins = closes.filter((tx) => (toNum(tx.pnl_usd) ?? 0) > 0).length;
    const losses = closes.filter((tx) => (toNum(tx.pnl_usd) ?? 0) < 0).length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : null;

    // best/worst day by equity change (flow-adjusted) within window
    const byDay = new Map<string, { first: number; last: number; flow: number }>();
    for (const p of winPts) {
      const d = wibDay(p.t);
      const rec = byDay.get(d);
      if (!rec) byDay.set(d, { first: p.equityUsd, last: p.equityUsd, flow: p.flowUsd });
      else {
        rec.last = p.equityUsd;
        rec.flow += p.flowUsd;
      }
    }
    let bestDay: number | null = null;
    let worstDay: number | null = null;
    const dayKeys = [...byDay.keys()].sort();
    dayKeys.forEach((d, i) => {
      const rec = byDay.get(d)!;
      const prevDayClose = i > 0 ? byDay.get(dayKeys[i - 1])!.last : start.equityUsd;
      const change = rec.last - prevDayClose - rec.flow;
      if (bestDay === null || change > bestDay) bestDay = change;
      if (worstDay === null || change < worstDay) worstDay = change;
    });

    return {
      key,
      label,
      startUsd: start.equityUsd,
      endUsd: endP.equityUsd,
      returnUsdPct,
      returnIdrPct,
      pnlUsd,
      fxEffectPct,
      maxDrawdownPct: maxDd,
      currentDrawdownPct,
      daysSincePeak,
      tradeCount: closes.length,
      winRate,
      bestDayUsd: bestDay,
      worstDayUsd: worstDay,
    };
  });
}

function emptyStat(key: EquityPeriodStat['key'], label: string): EquityPeriodStat {
  return {
    key,
    label,
    startUsd: null,
    endUsd: null,
    returnUsdPct: null,
    returnIdrPct: null,
    pnlUsd: null,
    fxEffectPct: null,
    maxDrawdownPct: null,
    currentDrawdownPct: null,
    daysSincePeak: null,
    tradeCount: 0,
    winRate: null,
    bestDayUsd: null,
    worstDayUsd: null,
  };
}

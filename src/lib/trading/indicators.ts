// src/lib/trading/indicators.ts
// Server/client-shared technical indicators for the Trading page charts and the
// backtest API. Pure functions over close arrays — no DOM, no fetch — so the
// same module feeds the API (v2 columnar `ind`) and, indirectly, any client use.
//
// Warm-up convention: callers fetch `bars + WARMUP` extra bars, compute over the
// full series, then trim the first `WARMUP` entries. The warm-up region returns
// `null` so the client renders whitespace instead of a misleading early line.
//
// Values are designed to match TradingView:
//   EMA   — SMA-seeded (TradingView `ta.ema` seeds with SMA of the first period).
//   BB    — SMA basis, POPULATION standard deviation, 20 period, 2 mult.
//   RSI   — Wilder smoothing (14), NOT SMA-then-average.
//   MACD  — EMA(12) - EMA(26), signal = EMA(9) of the MACD line, hist = macd-signal.

export type Series = (number | null)[];

/** Extra bars fetched so the visible window has fully-warmed indicators. */
export const WARMUP = 250;

/** Simple moving average. */
export function sma(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average, SMA-seeded (TradingView ta.ema). */
export function ema(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder RSI (14 by default). First value at index `period`. */
export function rsi(values: number[], period = 14): Series {
  const out: Series = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const first = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  out[period] = first;
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export interface Macd {
  macd: Series;
  signal: Series;
  hist: Series;
}

/** MACD (12/26/9). EMA-seeded both lines; signal is EMA(9) of the MACD line. */
export function macd(values: number[], fast = 12, slow = 26, signalPeriod = 9): Macd {
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  const macdLine: Series = values.map((_, i) => {
    const f = emaFast[i];
    const s = emaSlow[i];
    return f == null || s == null ? null : f - s;
  });
  // signal = EMA(signalPeriod) of the MACD line, seeded on its first non-null run
  const signal: Series = new Array(values.length).fill(null);
  const firstIdx = macdLine.findIndex((v) => v != null);
  if (firstIdx >= 0) {
    const vals: number[] = [];
    const idxs: number[] = [];
    for (let i = firstIdx; i < macdLine.length; i++) {
      const v = macdLine[i];
      if (v == null) break;
      vals.push(v);
      idxs.push(i);
    }
    const sig = ema(vals, signalPeriod);
    for (let j = 0; j < sig.length; j++) {
      if (sig[j] != null) signal[idxs[j]] = sig[j];
    }
  }
  const hist: Series = values.map((_, i) => {
    const m = macdLine[i];
    const s = signal[i];
    return m == null || s == null ? null : m - s;
  });
  return { macd: macdLine, signal, hist };
}

export interface Bollinger {
  upper: Series;
  mid: Series;
  lower: Series;
}

/** Bollinger Bands: SMA basis, POPULATION std dev (TradingView default). */
export function bollinger(values: number[], period = 20, mult = 2): Bollinger {
  const mid = sma(values, period);
  const upper: Series = new Array(values.length).fill(null);
  const lower: Series = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const m = mid[i];
    if (m == null) continue;
    let sq = 0;
    for (let k = i - period + 1; k <= i; k++) {
      const d = values[k] - m;
      sq += d * d;
    }
    const sd = Math.sqrt(sq / period); // population SD
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { upper, mid, lower };
}

/** Drop the first `n` entries of a series (warm-up trim). */
export function trimSeries<T>(s: T[], n: number): T[] {
  return n <= 0 ? s : s.slice(n);
}

/** Drop the first `n` bars (aligned with trimSeries over the bars array). */
export function trimBars<T>(bars: T[], n: number): T[] {
  return n <= 0 ? bars : bars.slice(n);
}

export interface IndicatorBundle {
  ema9: Series;
  ema21: Series;
  ema50: Series;
  ema200: Series;
  bbU: Series;
  bbM: Series;
  bbL: Series;
  rsi: Series;
  macd: Series;
  macdSig: Series;
  macdHist: Series;
}

/**
 * Compute every indicator the chart needs over `closes`, then trim the first
 * `warmup` entries so the returned arrays align with `bars.slice(warmup)`.
 */
export function computeIndicators(closes: number[], warmup = WARMUP): IndicatorBundle {
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const bb = bollinger(closes, 20, 2);
  const r = rsi(closes, 14);
  const m = macd(closes, 12, 26, 9);
  return {
    ema9: trimSeries(e9, warmup),
    ema21: trimSeries(e21, warmup),
    ema50: trimSeries(e50, warmup),
    ema200: trimSeries(e200, warmup),
    bbU: trimSeries(bb.upper, warmup),
    bbM: trimSeries(bb.mid, warmup),
    bbL: trimSeries(bb.lower, warmup),
    rsi: trimSeries(r, warmup),
    macd: trimSeries(m.macd, warmup),
    macdSig: trimSeries(m.signal, warmup),
    macdHist: trimSeries(m.hist, warmup),
  };
}

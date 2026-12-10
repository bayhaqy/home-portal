// src/lib/trading/klines.ts
// Shared public market-data kline fetcher.
// the working .site v3 feed; parses array or object rows; TTL-caches per symbol/tf.
// Used by the manual-asset chart on the Posisi tab.
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const TIMEFRAMES: Record<string, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};

export function tfMs(tf: string): number | null {
  return TIMEFRAMES[tf] ?? null;
}

function pickNum(row: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const raw = row[k];
    if (raw === undefined || raw === null) continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseRow(row: unknown): Bar | null {
  if (Array.isArray(row)) {
    if (row.length < 5) return null;
    const bar: Bar = {
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: row[5] === undefined ? 0 : Number(row[5]),
    };
    return [bar.t, bar.o, bar.h, bar.l, bar.c].every((x) => Number.isFinite(x)) ? bar : null;
  }
  if (row && typeof row === 'object') {
    const r = row as Record<string, unknown>;
    const t = pickNum(r, ['t', 'time', 'openTime', 'timestamp', 'open_time', 'ts']);
    const o = pickNum(r, ['o', 'open']);
    const h = pickNum(r, ['h', 'high']);
    const l = pickNum(r, ['l', 'low']);
    const c = pickNum(r, ['c', 'close']);
    const v = pickNum(r, ['v', 'volume']) ?? 0;
    if (t === null || o === null || h === null || l === null || c === null) return null;
    return { t: t < 1e12 ? t * 1000 : t, o, h, l, c, v };
  }
  return null;
}

function extractRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    if (Array.isArray(p.klines)) return p.klines;
    const data = p.data;
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      if (Array.isArray(d.list)) return d.list;
      if (Array.isArray(d.klines)) return d.klines;
    }
  }
  return [];
}

function toBars(rows: unknown[]): Bar[] {
  const bars: Bar[] = [];
  for (const row of rows) {
    const bar = parseRow(row);
    if (bar) bars.push(bar);
  }
  bars.sort((a, b) => a.t - b.t);
  const out: Bar[] = [];
  for (const b of bars) {
    if (out.length && out[out.length - 1].t === b.t) continue;
    out.push(b);
  }
  return out;
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: 'no-store',
      headers: { 'user-agent': 'Mozilla/5.0 HomePortal/1.0', accept: 'application/json,*/*' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const cache = new Map<string, { at: number; bars: Bar[]; source: string }>();
const TTL_MS = 55_000;

/** Fetch up to `limit` bars for a symbol/timeframe from the public market-data endpoint (MARKET_DATA_BASE_URL, default: a public exchange data API; no account or API key needed). `limit` <= 1000. */
export async function fetchKlines(symbol: string, tf: string, limit = 500): Promise<{ bars: Bar[]; source: string }> {
  const compact = symbol.replace(/_/g, '');
  const lim = Math.min(1000, Math.max(50, limit));
  const key = `${symbol}|${tf}|${lim}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { bars: hit.bars, source: hit.source };

  const base = (process.env.MARKET_DATA_BASE_URL ?? 'https://data-api.binance.vision').replace(/\/$/, '');
  const attempts = [
    {
      url: `${base}/api/v3/klines?symbol=${compact}&interval=${tf}&limit=${lim}`,
      label: 'public market data',
    },
  ];
  const tried: string[] = [];
  for (const a of attempts) {
    const payload = await fetchJson(a.url);
    if (payload !== null) {
      const bars = toBars(extractRows(payload));
      if (bars.length > 0) {
        cache.set(key, { at: Date.now(), bars, source: a.label });
        return { bars, source: a.label };
      }
      tried.push(`${a.label} (0 bar)`);
    } else tried.push(`${a.label} (gagal)`);
  }
  return { bars: [], source: tried.join(', ') };
}


export interface Ticker24h { symbol: string; lastPrice: number; priceChangePercent: number; highPrice: number; lowPrice: number; volume: number }

/** Public 24h ticker for one symbol, or null when unavailable. */
export async function fetchTicker24h(symbol: string): Promise<Ticker24h | null> {
  const compact = symbol.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const base = (process.env.MARKET_DATA_BASE_URL ?? 'https://data-api.binance.vision').replace(/\/$/, '');
  const payload = (await fetchJson(`${base}/api/v3/ticker/24hr?symbol=${compact}`, 6000)) as Record<string, unknown> | null;
  if (!payload) return null;
  const lastPrice = Number(payload.lastPrice);
  if (!Number.isFinite(lastPrice) || lastPrice <= 0) return null;
  return {
    symbol: compact,
    lastPrice,
    priceChangePercent: Number(payload.priceChangePercent) || 0,
    highPrice: Number(payload.highPrice) || lastPrice,
    lowPrice: Number(payload.lowPrice) || lastPrice,
    volume: Number(payload.volume) || 0,
  };
}

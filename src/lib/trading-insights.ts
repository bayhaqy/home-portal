// Server-side insight feeds for the Trading page: USD/IDR, fundamentals, news, and analyst notes.
// Every feed is cached in-process and degrades to stale/null instead of throwing.
import { STATE_DIR } from './trading';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) HomePortal/1.0';
async function fetchText(url: string, timeoutMs = 9000): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*' }, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
}
async function fetchJson<T>(url: string): Promise<T | null> {
  const t = await fetchText(url);
  if (!t) return null;
  try { return JSON.parse(t) as T; } catch { return null; }
}
const num = (v: unknown): number | null => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };

type CacheEntry<T> = { at: number; value: T };
const cache = new Map<string, CacheEntry<unknown>>();
const failAt = new Map<string, number>();
async function cached<T>(key: string, ttlMs: number, load: () => Promise<T | null>): Promise<{ value: T | null; fetchedAt: string | null; stale: boolean }> {
  const hit = cache.get(key) as CacheEntry<T> | undefined;
  const now = Date.now();
  if (hit && now - hit.at < ttlMs) return { value: hit.value, fetchedAt: new Date(hit.at).toISOString(), stale: false };
  if (hit && now - (failAt.get(key) ?? 0) < 5 * 60e3) return { value: hit.value, fetchedAt: new Date(hit.at).toISOString(), stale: true };
  const v = await load().catch(() => null);
  if (v != null) { cache.set(key, { at: now, value: v }); return { value: v, fetchedAt: new Date(now).toISOString(), stale: false }; }
  failAt.set(key, now);
  if (hit) return { value: hit.value, fetchedAt: new Date(hit.at).toISOString(), stale: true };
  return { value: null, fetchedAt: null, stale: false };
}

// ---- USD/IDR (Frankfurter, verified reachable; stooq FX CSV is blocked by its JS verification) ----
export interface UsdIdr { rate: number; fetchedAt: string; source: string; stale: boolean }
export async function getUsdIdr(): Promise<UsdIdr | null> {
  const r = await cached<number>('usdidr', 30 * 60e3, async () => {
    const j = await fetchJson<{ rates?: { IDR?: number } }>('https://api.frankfurter.app/latest?from=USD&to=IDR');
    return num(j?.rates?.IDR);
  });
  return r.value != null && r.fetchedAt ? { rate: r.value, fetchedAt: r.fetchedAt, source: 'Frankfurter (ECB)', stale: r.stale } : null;
}
// ---- Fundamentals: CoinGecko for crypto, stooq CSV (Yahoo fallback) for tokenized-stock underlyings ----
export interface Fundamental { kind: 'crypto' | 'stock'; name: string; marketCap: number | null; rank: number | null; volume24h: number | null; ath: number | null; athChangePct: number | null; circulatingSupply: number | null; underlyingTicker: string | null; underlyingPrice: number | null; dayLow: number | null; dayHigh: number | null; week52Low: number | null; week52High: number | null; source: string; fetchedAt: string; stale: boolean }
const CG_IDS: Record<string, string> = { ALGO: 'algorand', BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', XRP: 'ripple', ADA: 'cardano', DOGE: 'dogecoin', LINK: 'chainlink', AVAX: 'avalanche-2', NEAR: 'near', SUI: 'sui', APT: 'aptos', ARB: 'arbitrum', OP: 'optimism', INJ: 'injective-protocol', TIA: 'celestia', SEI: 'sei-network', STRK: 'starknet', ONT: 'ontology', PEPE: 'pepe', WIF: 'dogwifcoin', DOT: 'polkadot', LTC: 'litecoin', BCH: 'bitcoin-cash', UNI: 'uniswap', ATOM: 'cosmos', FIL: 'filecoin', HBAR: 'hedera-hashgraph', XLM: 'stellar', TRX: 'tron', TON: 'the-open-network', SHIB: 'shiba-inu', NEO: 'neo', ETC: 'ethereum-classic', ICP: 'internet-computer', RENDER: 'render-token', FET: 'fetch-ai', TAO: 'bittensor' };
const KNOWN_STOCKS = new Set(['NBIS', 'MRVL', 'NVDA', 'AAPL', 'MSFT', 'TSLA', 'META', 'AMZN', 'GOOGL', 'GOOG', 'AMD', 'AVGO', 'PLTR', 'COIN', 'MSTR', 'HOOD', 'QQQ', 'SPY', 'NFLX', 'CRM', 'ORCL', 'INTC', 'MU', 'SMCI', 'ARM', 'CRWD', 'SNOW', 'UBER', 'ABNB', 'BABA', 'TSM', 'ASML', 'LLY', 'JPM', 'V', 'MA', 'UNH', 'XOM', 'WMT', 'HD', 'PG', 'COST']);
export function baseOf(symbol: string): string { return symbol.split('_')[0].toUpperCase(); }
export function stockTickerOf(symbol: string): string | null {
  const b = baseOf(symbol);
  if (b.length >= 4 && b.endsWith('B') && KNOWN_STOCKS.has(b.slice(0, -1))) return b.slice(0, -1);
  return null;
}
type FundCore = Omit<Fundamental, 'fetchedAt' | 'stale'>;
async function loadCrypto(base: string): Promise<FundCore | null> {
  let id = CG_IDS[base];
  if (!id) {
    const s = await fetchJson<{ coins?: { id: string; symbol: string; name: string }[] }>(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(base)}`);
    id = s?.coins?.find((c) => c.symbol?.toLowerCase() === base.toLowerCase())?.id ?? '';
  }
  if (!id) return null;
  const j = await fetchJson<{ name?: string; market_cap_rank?: number; market_data?: { market_cap?: { usd?: number }; total_volume?: { usd?: number }; ath?: { usd?: number }; ath_change_percentage?: { usd?: number }; circulating_supply?: number } }>(`https://api.coingecko.com/api/v3/coins/${id}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false`);
  const md = j?.market_data;
  if (!md) return null;
  return { kind: 'crypto', name: j?.name ?? base, marketCap: num(md.market_cap?.usd), rank: num(j?.market_cap_rank), volume24h: num(md.total_volume?.usd), ath: num(md.ath?.usd), athChangePct: num(md.ath_change_percentage?.usd), circulatingSupply: num(md.circulating_supply), underlyingTicker: null, underlyingPrice: null, dayLow: null, dayHigh: null, week52Low: null, week52High: null, source: 'CoinGecko' };
}async function loadStock(ticker: string): Promise<FundCore | null> {
  const csv = await fetchText(`https://stooq.com/q/d/l/?s=${ticker.toLowerCase()}.us&i=d`);
  if (csv && csv.startsWith('Date,')) {
    const rows = csv.trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
    const last = rows[rows.length - 1];
    const win = rows.slice(-252);
    const lows = win.map((r) => num(r[3])).filter((v): v is number => v != null);
    const highs = win.map((r) => num(r[2])).filter((v): v is number => v != null);
    return { kind: 'stock', name: ticker, marketCap: null, rank: null, volume24h: null, ath: null, athChangePct: null, circulatingSupply: null, underlyingTicker: ticker, underlyingPrice: num(last?.[4]), dayLow: num(last?.[3]), dayHigh: num(last?.[2]), week52Low: lows.length ? Math.min(...lows) : null, week52High: highs.length ? Math.max(...highs) : null, source: 'Stooq' };
  }
  // Stooq serves a JS browser-verification page from the server, so fall back to Yahoo Finance chart data.
  const j = await fetchJson<{ chart?: { result?: { meta?: { regularMarketPrice?: number; regularMarketDayHigh?: number; regularMarketDayLow?: number; fiftyTwoWeekHigh?: number; fiftyTwoWeekLow?: number }; indicators?: { quote?: { high?: (number | null)[]; low?: (number | null)[] }[] } }[] } }>(`https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=1y&interval=1d`);
  const res = j?.chart?.result?.[0];
  const m = res?.meta;
  if (!m || num(m.regularMarketPrice) == null) return null;
  const q = res?.indicators?.quote?.[0];
  const lows = (q?.low ?? []).filter((v): v is number => typeof v === 'number');
  const highs = (q?.high ?? []).filter((v): v is number => typeof v === 'number');
  return { kind: 'stock', name: ticker, marketCap: null, rank: null, volume24h: null, ath: null, athChangePct: null, circulatingSupply: null, underlyingTicker: ticker, underlyingPrice: num(m.regularMarketPrice), dayLow: num(m.regularMarketDayLow), dayHigh: num(m.regularMarketDayHigh), week52Low: num(m.fiftyTwoWeekLow) ?? (lows.length ? Math.min(...lows) : null), week52High: num(m.fiftyTwoWeekHigh) ?? (highs.length ? Math.max(...highs) : null), source: 'Yahoo Finance' };
}
export async function getFundamental(symbol: string): Promise<Fundamental | null> {
  const r = await cached<FundCore>(`fund:${symbol}`, 15 * 60e3, async () => {
    const ticker = stockTickerOf(symbol);
    return ticker ? loadStock(ticker) : loadCrypto(baseOf(symbol));
  });
  return r.value && r.fetchedAt ? { ...r.value, fetchedAt: r.fetchedAt, stale: r.stale } : null;
}
// ---- News: Google News RSS per symbol (verified reachable from the server) ----
export interface NewsItem { title: string; link: string; source: string; publishedAt: string | null }
const NEWS_QUERY: Record<string, string> = { BTC: 'Bitcoin BTC crypto', ETH: 'Ethereum ETH crypto', SOL: 'Solana SOL crypto' };
function decodeXml(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).trim();
}
function tagText(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXml(m[1]) : '';
}
export async function getNews(symbol: string): Promise<{ items: NewsItem[]; fetchedAt: string | null; stale: boolean; source: string }> {
  const base = baseOf(symbol);
  const ticker = stockTickerOf(symbol);
  const query = NEWS_QUERY[base] ?? (ticker ? `${ticker} stock` : `${base} crypto`);
  const r = await cached<NewsItem[]>(`news:${symbol}`, 30 * 60e3, async () => {
    const xml = await fetchText(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`);
    if (!xml || !xml.includes('<item>')) return null;
    const items: NewsItem[] = [];
    const re = /<item>([\s\S]*?)<\/item>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) && items.length < 5) {
      const b = m[1];
      const source = tagText(b, 'source') || 'Google News';
      let title = tagText(b, 'title');
      if (title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3);
      const link = tagText(b, 'link');
      const pub = tagText(b, 'pubDate');
      const d = pub ? new Date(pub) : null;
      if (title && /^https?:\/\//.test(link) && !items.some((x) => x.title.toLowerCase() === title.toLowerCase())) items.push({ title, link, source, publishedAt: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null });
    }
    return items.length ? items : null;
  });
  return { items: r.value ?? [], fetchedAt: r.fetchedAt, stale: r.stale, source: 'Google News RSS' };
}

// ---- analyst notes (state/analysis_notes.json inside TRADING_DIR, maintained outside the portal) ----
export interface AnalysisNote { verdict: string; thesis: string[]; technical: string; plan: string; risk: string; updated_wib: string }
export interface AnalysisNotes { updated_wib: string; author: string; positions: Record<string, AnalysisNote>; setups: Record<string, AnalysisNote> }
export async function readAnalysisNotes(): Promise<AnalysisNotes | null> {
  try {
    const dir = STATE_DIR;
    const raw = await fs.readFile(path.join(dir, 'analysis_notes.json'), 'utf8');
    const j = JSON.parse(raw.replace(/^\uFEFF/, '')) as Partial<AnalysisNotes>;
    if (!j || typeof j !== 'object') return null;
    const cleanNote = (n: unknown): AnalysisNote | null => { if (!n || typeof n !== 'object') return null; const o = n as Partial<AnalysisNote>; if (typeof o.verdict !== 'string' || !o.verdict) return null; return { verdict: o.verdict, thesis: Array.isArray(o.thesis) ? o.thesis.filter((x): x is string => typeof x === 'string') : [], technical: typeof o.technical === 'string' ? o.technical : '', plan: typeof o.plan === 'string' ? o.plan : '', risk: typeof o.risk === 'string' ? o.risk : '', updated_wib: typeof o.updated_wib === 'string' ? o.updated_wib : '' }; };
    const cleanMap = (m: unknown): Record<string, AnalysisNote> => { const out: Record<string, AnalysisNote> = {}; if (m && typeof m === 'object') for (const [k, v] of Object.entries(m as Record<string, unknown>)) { const n = cleanNote(v); if (n) out[k] = n; } return out; };
    return { updated_wib: String(j.updated_wib ?? ''), author: String(j.author ?? ''), positions: cleanMap(j.positions), setups: cleanMap(j.setups) };
  } catch { return null; }
}

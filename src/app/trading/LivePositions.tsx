'use client';

import { useT } from '@/lib/i18n/client';
import type { TFn } from '@/lib/i18n/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { computeIndicators } from '@/lib/trading/indicators';
import type { PriceLine } from './PriceChart';
import { usePrefs, type IndicatorPrefs } from './prefs';
import type { AnalysisNote, AnalysisNotes, Fundamental, NewsItem, UsdIdr } from '@/lib/trading-insights';

// Lightweight Charts must not run on the server (it touches canvas/DOM).
const PriceChart = dynamic(() => import('./PriceChart'), { ssr: false });

interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface LivePos {
  symbol: string;
  qty: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  openedWib: string | null;
  tpPlaced: boolean | null;
  bounce: boolean | null;
  breaches: number | null;
  notionalUsdt: number | null;
  slFromEntryPct: number | null;
  tp1FromEntryPct: number | null;
  tp2FromEntryPct: number | null;
  snapshotPrice: number | null;
  snapshotPnlUsdt: number | null;
  klines: Candle[];
  last: number | null;
  change24hPct: number | null;
  high24h: number | null;
  low24h: number | null;
  pnlUsdt: number | null;
  pnlPct: number | null;
  toSlPct: number | null;
  toTp1Pct: number | null;
  toTp2Pct: number | null;
}

interface LiveData {
  ts: number;
  equity: number | null;
  openOrders: number | null;
  tf: string;
  positionsUpdatedWib: string | null;
  snapshotAtWib: string | null;
  positions: LivePos[];
  usdIdr: UsdIdr | null;
  analysisNotes: AnalysisNotes | null;
}

const TIMEFRAMES = ['5m', '15m', '1h', '4h', '1d', '1w'] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const maxFrac = abs >= 10 ? 2 : abs >= 1 ? 4 : 6;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: maxFrac });
}

function fmtQty(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function fmtUsdt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function ageLabel(openedWib: string | null, t: TFn): string | null {
  if (!openedWib) return null;
  const ms = Date.parse(openedWib.replace(' WIB', '+07:00').replace(' ', 'T'));
  if (!Number.isFinite(ms)) return null;
  const diff = Date.now() - ms;
  if (diff < 0) return null;
  const mins = Math.floor(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (days > 0) return t('trading.pos.age_days_hours', { days, hours });
  if (hours > 0) return t('trading.pos.age_hours_mins', { hours, mins: m });
  return t('trading.pos.age_mins', { mins: m });
}

function emaSeries(closes: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = ema;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function rsiSeries(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}
function linePath(points: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let d = '';
  let pen = false;
  points.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    pen = true;
  });
  return d.trim();
}

function smaNullable(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    const w = values.slice(i - period + 1, i + 1);
    out.push(w.every((v) => v != null) ? (w as number[]).reduce((a, b) => a + b, 0) / period : null);
  }
  return out;
}
function bollinger(closes: number[], period = 20, mult = 2): { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] } {
  const mid = smaNullable(closes, period);
  const upper: (number | null)[] = []; const lower: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    const m = mid[i];
    if (m == null) { upper.push(null); lower.push(null); continue; }
    const w = closes.slice(i - period + 1, i + 1);
    const sd = Math.sqrt(w.reduce((a, v) => a + (v - m) ** 2, 0) / period);
    upper.push(m + mult * sd); lower.push(m - mult * sd);
  }
  return { mid, upper, lower };
}
function macdSeries(closes: number[]): { macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[] } {
  const fast = emaSeries(closes, 12); const slow = emaSeries(closes, 26);
  const macd: (number | null)[] = closes.map((_, i) => (fast[i] != null && slow[i] != null ? (fast[i] as number) - (slow[i] as number) : null));
  const start = macd.findIndex((v) => v != null);
  const seg = start >= 0 ? (macd.slice(start) as number[]) : [];
  const sigSeg = emaSeries(seg, 9);
  const signal: (number | null)[] = closes.map((_, i) => (start >= 0 && i >= start ? sigSeg[i - start] : null));
  const hist: (number | null)[] = closes.map((_, i) => (macd[i] != null && signal[i] != null ? (macd[i] as number) - (signal[i] as number) : null));
  return { macd, signal, hist };
}
function stochSeries(candles: Candle[], period = 14, smoothK = 3, smoothD = 3): { k: (number | null)[]; d: (number | null)[] } {
  const raw: (number | null)[] = candles.map((c, i) => {
    if (i < period - 1) return null;
    const w = candles.slice(i - period + 1, i + 1);
    const hh = Math.max(...w.map((x) => x.h)); const ll = Math.min(...w.map((x) => x.l));
    return hh === ll ? 50 : ((c.c - ll) / (hh - ll)) * 100;
  });
  const k = smaNullable(raw, smoothK);
  return { k, d: smaNullable(k, smoothD) };
}
function lastVal(s: (number | null)[]): number | null { for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return s[i]; return null; }
function fmtIdr(v: number | null | undefined, rate: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(v) || !rate) return 'Rp-';
  return `${v < 0 ? '-' : ''}Rp${Math.abs(Math.round(v * rate)).toLocaleString('id-ID')}`;
}
function fmtBig(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}
function relTime(iso: string | null, t: TFn): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const mins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (mins < 60) return t('trading.pos.rel_mins', { mins });
  const h = Math.floor(mins / 60);
  if (h < 24) return t('trading.pos.rel_hours', { hours: h });
  return t('trading.pos.rel_days', { days: Math.floor(h / 24) });
}
function wibTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' WIB';
}
// Parse a WIB wall-clock string such as '2026-12-06 15:32 WIB' (the trailing
// ' WIB' breaks naive `new Date(str)`/`str.replace(' ','T')`) into epoch ms,
// 0 when unparseable. The literal has no zone, so pin it to UTC+7.
function parseWibMs(s: string | null | undefined): number {
  if (!s) return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s.trim());
  if (!m) return 0;
  const [, y, mo, d, h, mi, se] = m;
  return Date.UTC(+y, +mo - 1, +d, +h, +mi, se ? +se : 0) - 7 * 3600e3;
}
// '2026-12-06 15:32 WIB' -> '6 Des 2026, 15:32 WIB' (single WIB, real space).
function fmtUpdatedWib(s: string | null | undefined): string {
  const ms = parseWibMs(s);
  if (!ms) return s ?? '';
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
  const p = (n: number) => String(n).padStart(2, '0');
  const wib = new Date(ms + 7 * 3600e3);
  const hhmm = `${p(wib.getUTCHours())}:${p(wib.getUTCMinutes())}`;
  return `${parts}, ${hhmm} WIB`;
}
const IND_PILLS: { k: keyof IndicatorPrefs; label: string }[] = [{ k: 'ema9', label: 'EMA 9' }, { k: 'ema21', label: 'EMA 21' }, { k: 'ema50', label: 'EMA 50' }, { k: 'ema200', label: 'EMA 200' }, { k: 'bb', label: 'BB' }, { k: 'vol', label: 'Volume' }, { k: 'rsi', label: 'RSI' }, { k: 'macd', label: 'MACD' }, { k: 'stoch', label: 'Stochastic' }];
const EMA_DEFS = [
  { k: 'ema9', label: 'EMA 9', color: '#facc15', p: 9 },
  { k: 'ema21', label: 'EMA 21', color: '#38bdf8', p: 21 },
  { k: 'ema50', label: 'EMA 50', color: '#fb923c', p: 50 },
  { k: 'ema200', label: 'EMA 200', color: '#e879f9', p: 200 },
] as const;
function fmtVol(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(0);
}
function TaChart({ pos, candles, tf, indicators }: { pos: LivePos; candles: Candle[]; tf: Timeframe; indicators: IndicatorPrefs }) {
  const t = useT();
  const [hover, setHover] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const view = candles.slice(-120);
  const off = candles.length - view.length;
  const closes = candles.map((c) => c.c);
  const emas: Record<string, (number | null)[]> = { ema9: emaSeries(closes, 9), ema21: emaSeries(closes, 21), ema50: emaSeries(closes, 50), ema200: emaSeries(closes, 200) };
  const bb = bollinger(closes, 20, 2);
  const rsi = rsiSeries(closes, 14);
  const macd = macdSeries(closes);
  const stoch = stochSeries(candles, 14, 3, 3);
  const W = 720; const padL = 6; const padR = 70; const padT = 10; const priceH = 296; const panelH = 60; const gap = 12;
  let cursor = padT + priceH + gap;
  const rsiTop = indicators.rsi ? cursor : -1; if (indicators.rsi) cursor += panelH + gap;
  const macdTop = indicators.macd ? cursor : -1; if (indicators.macd) cursor += panelH + gap;
  const stochTop = indicators.stoch ? cursor : -1; if (indicators.stoch) cursor += panelH + gap;
  const H = cursor + 4;
  const levels = [
    { label: 'TP2', v: pos.tp2, color: '#34d399' },
    { label: 'TP1', v: pos.tp1, color: '#6ee7b7' },
    { label: 'Entry', v: pos.entry, color: '#a3a3a3' },
    { label: 'SL', v: pos.sl, color: '#f87171' },
  ].filter((l) => l.v != null) as { label: string; v: number; color: string }[];
  const vals: number[] = [];
  view.forEach((c) => { vals.push(c.h, c.l); });
  levels.forEach((l) => vals.push(l.v));
  if (pos.last != null) vals.push(pos.last);
  if (indicators.bb) view.forEach((_, i) => { const u = bb.upper[off + i]; const d = bb.lower[off + i]; if (u != null) vals.push(u); if (d != null) vals.push(d); });
  let min = Math.min(...vals); let max = Math.max(...vals);
  if (!(max > min)) { max = min + 1; }
  const pad = (max - min) * 0.04; min -= pad; max += pad;
  const step = (W - padL - padR) / Math.max(1, view.length);
  const x = (i: number) => padL + (i + 0.5) * step;
  const y = (p: number) => padT + ((max - p) / (max - min)) * priceH;
  const path = (s: (number | null)[], yFn: (v: number) => number) => { let d = ''; view.forEach((_, i) => { const v = s[off + i]; if (v == null) return; d += `${d ? 'L' : 'M'}${x(i).toFixed(1)},${yFn(v).toFixed(1)} `; }); return d; };
  const maxVol = Math.max(1, ...view.map((c) => c.v));
  const candleW = Math.max(1.5, step * 0.62);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + (max - min) * f);
  const macdVals: number[] = [];
  view.forEach((_, i) => { [macd.macd[off + i], macd.signal[off + i], macd.hist[off + i]].forEach((v) => { if (v != null) macdVals.push(v); }); });
  const mMin = Math.min(0, ...macdVals); let mMax = Math.max(0, ...macdVals); if (!(mMax > mMin)) { mMax = mMin + 1; }
  const macdY = (v: number) => macdTop + ((mMax - v) / (mMax - mMin)) * panelH;
  const rsiY = (v: number) => rsiTop + ((100 - v) / 100) * panelH;
  const stochY = (v: number) => stochTop + ((100 - v) / 100) * panelH;
  const hc = hover != null ? view[hover] : null;
  const gi = hover != null ? off + hover : -1;
  const hoverPrice = hoverY != null && hoverY >= padT && hoverY <= padT + priceH ? min + ((padT + priceH - hoverY) / priceH) * (max - min) : null;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * W;
    const my = ((e.clientY - r.top) / r.height) * H;
    const idx = Math.floor((mx - padL) / step);
    setHover(Math.max(0, Math.min(view.length - 1, idx)));
    setHoverY(my);
  };  const bbFill = indicators.bb ? (() => { let d = ''; view.forEach((_, i) => { const v = bb.upper[off + i]; if (v != null) d += `${d ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `; }); for (let i = view.length - 1; i >= 0; i--) { const v = bb.lower[off + i]; if (v != null) d += `L${x(i).toFixed(1)},${y(v).toFixed(1)} `; } return d ? d + 'Z' : ''; })() : '';
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-600">
        <span className="font-medium text-neutral-600">{tf}</span>
        {EMA_DEFS.filter((d) => indicators[d.k]).map((d) => (<span key={d.k} className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3 rounded" style={{ background: d.color }} />{d.label}</span>))}
        {indicators.bb && <span className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3 rounded bg-slate-400" />BB (20,2)</span>}
        {indicators.vol && <span>Volume</span>}
        {indicators.rsi && <span className="text-violet-700">RSI (14)</span>}
        {indicators.macd && <span className="text-sky-700">MACD (12,26,9)</span>}
        {indicators.stoch && <span className="text-pink-300">Stochastic (14,3,3)</span>}
      </div>
      <div className="mb-1 min-h-5 text-[11px] tabular-nums text-neutral-600" aria-live="polite">
        {hc ? (
          <span className="flex flex-wrap gap-x-3">
            <span>{wibTime(new Date(hc.t).toISOString())}</span>
            <span>O {fmtPrice(hc.o)}</span><span>H {fmtPrice(hc.h)}</span><span>L {fmtPrice(hc.l)}</span><span>C {fmtPrice(hc.c)}</span>
            <span>Vol {fmtVol(hc.v)}</span>
            {EMA_DEFS.filter((d) => indicators[d.k]).map((d) => (<span key={d.k} style={{ color: d.color }}>{d.label} {emas[d.k][gi] != null ? fmtPrice(emas[d.k][gi]) : '-'}</span>))}
            {indicators.bb && <span className="text-neutral-700">BB {bb.lower[gi] != null ? fmtPrice(bb.lower[gi]) : '-'} / {bb.mid[gi] != null ? fmtPrice(bb.mid[gi]) : '-'} / {bb.upper[gi] != null ? fmtPrice(bb.upper[gi]) : '-'}</span>}
            {indicators.rsi && <span className="text-violet-700">RSI {rsi[gi] != null ? (rsi[gi] as number).toFixed(1) : '-'}</span>}
            {indicators.macd && <span className="text-sky-700">MACD {macd.macd[gi] != null ? (macd.macd[gi] as number).toFixed(4) : '-'} / {macd.signal[gi] != null ? (macd.signal[gi] as number).toFixed(4) : '-'} / {macd.hist[gi] != null ? (macd.hist[gi] as number).toFixed(4) : '-'}</span>}
            {indicators.stoch && <span className="text-pink-300">Stoch %K {stoch.k[gi] != null ? (stoch.k[gi] as number).toFixed(1) : '-'} %D {stoch.d[gi] != null ? (stoch.d[gi] as number).toFixed(1) : '-'}</span>}
          </span>
        ) : <span className="text-neutral-600">{t('trading.pos.chart_hint')}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full touch-pan-y select-none" role="img" aria-label={t('trading.pos.candle_aria', { symbol: pos.symbol, tf })} onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => { setHover(null); setHoverY(null); }}>
        {ticks.map((p, i) => (<g key={i}><line x1={padL} x2={W - padR} y1={y(p)} y2={y(p)} stroke="#262626" strokeWidth={0.6} /><text x={W - padR + 4} y={y(p) + 3} fontSize={9} fill="#737373">{fmtPrice(p)}</text></g>))}
        {bbFill && <path d={bbFill} fill="#94a3b8" opacity={0.07} stroke="none" />}
        {indicators.bb && <path d={path(bb.upper, y)} fill="none" stroke="#94a3b8" strokeWidth={0.9} strokeDasharray="3 2" />}
        {indicators.bb && <path d={path(bb.mid, y)} fill="none" stroke="#64748b" strokeWidth={0.8} />}
        {indicators.bb && <path d={path(bb.lower, y)} fill="none" stroke="#94a3b8" strokeWidth={0.9} strokeDasharray="3 2" />}
        {indicators.vol && view.map((c, i) => { const h = (c.v / maxVol) * 40; return <rect key={`v${i}`} x={x(i) - candleW / 2} y={padT + priceH - h} width={candleW} height={h} fill={c.c >= c.o ? '#34d399' : '#f87171'} opacity={0.35} />; })}
        {view.map((c, i) => { const up = c.c >= c.o; const col = up ? '#34d399' : '#f87171'; return (<g key={i}><line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={1} /><rect x={x(i) - candleW / 2} y={y(Math.max(c.o, c.c))} width={candleW} height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} fill={col} /></g>); })}
        {EMA_DEFS.filter((d) => indicators[d.k]).map((d) => (<path key={d.k} d={path(emas[d.k], y)} fill="none" stroke={d.color} strokeWidth={1.3} />))}
        {levels.map((l) => { const pct = pos.last ? ((l.v / pos.last) - 1) * 100 : null; return (<g key={l.label}><line x1={padL} x2={W - padR} y1={y(l.v)} y2={y(l.v)} stroke={l.color} strokeWidth={1} strokeDasharray="5 3" opacity={0.85} /><text x={padL + 3} y={y(l.v) - 3} fontSize={9} fill={l.color}>{l.label} {fmtPrice(l.v)}{pct != null ? ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)` : ''}</text></g>); })}
        {pos.last != null && (<g><line x1={padL} x2={W - padR} y1={y(pos.last)} y2={y(pos.last)} stroke="#38bdf8" strokeWidth={1} strokeDasharray="2 2" /><rect x={W - padR + 1} y={y(pos.last) - 7} width={padR - 2} height={13} rx={2} fill="#0c4a6e" /><text x={W - padR + 4} y={y(pos.last) + 3} fontSize={9} fill="#e0f2fe">{fmtPrice(pos.last)}</text></g>)}
        {indicators.rsi && (<g><rect x={padL} y={rsiTop} width={W - padL - padR} height={panelH} fill="#171717" stroke="#262626" strokeWidth={0.6} /><line x1={padL} x2={W - padR} y1={rsiY(70)} y2={rsiY(70)} stroke="#525252" strokeDasharray="3 3" strokeWidth={0.7} /><line x1={padL} x2={W - padR} y1={rsiY(30)} y2={rsiY(30)} stroke="#525252" strokeDasharray="3 3" strokeWidth={0.7} /><path d={path(rsi, rsiY)} fill="none" stroke="#a78bfa" strokeWidth={1.2} /><text x={padL + 3} y={rsiTop + 11} fontSize={9} fill="#a78bfa">RSI (14)</text><text x={W - padR + 4} y={rsiY(70) + 3} fontSize={9} fill="#737373">70</text><text x={W - padR + 4} y={rsiY(30) + 3} fontSize={9} fill="#737373">30</text></g>)}
        {indicators.macd && (<g><rect x={padL} y={macdTop} width={W - padL - padR} height={panelH} fill="#171717" stroke="#262626" strokeWidth={0.6} /><line x1={padL} x2={W - padR} y1={macdY(0)} y2={macdY(0)} stroke="#525252" strokeWidth={0.7} />{view.map((_, i) => { const hv = macd.hist[off + i]; if (hv == null) return null; return <rect key={i} x={x(i) - candleW / 2} y={macdY(Math.max(0, hv))} width={candleW} height={Math.max(0.6, Math.abs(macdY(hv) - macdY(0)))} fill={hv >= 0 ? '#34d399' : '#f87171'} opacity={0.55} />; })}<path d={path(macd.macd, macdY)} fill="none" stroke="#38bdf8" strokeWidth={1.1} /><path d={path(macd.signal, macdY)} fill="none" stroke="#fb923c" strokeWidth={1.1} /><text x={padL + 3} y={macdTop + 11} fontSize={9} fill="#38bdf8">MACD (12,26,9)</text></g>)}
        {indicators.stoch && (<g><rect x={padL} y={stochTop} width={W - padL - padR} height={panelH} fill="#171717" stroke="#262626" strokeWidth={0.6} /><line x1={padL} x2={W - padR} y1={stochY(80)} y2={stochY(80)} stroke="#525252" strokeDasharray="3 3" strokeWidth={0.7} /><line x1={padL} x2={W - padR} y1={stochY(20)} y2={stochY(20)} stroke="#525252" strokeDasharray="3 3" strokeWidth={0.7} /><path d={path(stoch.k, stochY)} fill="none" stroke="#38bdf8" strokeWidth={1.1} /><path d={path(stoch.d, stochY)} fill="none" stroke="#f472b6" strokeWidth={1.1} /><text x={padL + 3} y={stochTop + 11} fontSize={9} fill="#f472b6">Stochastic (14,3,3)</text><text x={W - padR + 4} y={stochY(80) + 3} fontSize={9} fill="#737373">80</text><text x={W - padR + 4} y={stochY(20) + 3} fontSize={9} fill="#737373">20</text></g>)}
        {hc && hover != null && (<g><line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - 4} stroke="#a3a3a3" strokeWidth={0.8} strokeDasharray="3 3" />{hoverPrice != null && hoverY != null && (<g><line x1={padL} x2={W - padR} y1={hoverY} y2={hoverY} stroke="#a3a3a3" strokeWidth={0.8} strokeDasharray="3 3" /><rect x={W - padR + 1} y={hoverY - 7} width={padR - 2} height={13} rx={2} fill="#404040" /><text x={W - padR + 4} y={hoverY + 3} fontSize={9} fill="#f5f5f5">{fmtPrice(hoverPrice)}</text></g>)}</g>)}
        {[0, Math.floor(view.length / 3), Math.floor((2 * view.length) / 3), view.length - 1].filter((v, i, a) => a.indexOf(v) === i).map((i) => (<text key={i} x={x(i)} y={H - 1} fontSize={8.5} fill="#737373" textAnchor="middle">{view[i] ? new Date(view[i].t).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) : ''}</text>))}
      </svg>
    </div>
  );
}
interface TaRule { label: string; detail: string; score: number }
interface TaResult { signal: 'Bullish' | 'Netral' | 'Bearish'; score: number; trend: string; close: number; closedAt: string; ema21: number | null; ema50: number | null; ema200: number | null; rsi: number | null; rsiState: string; macdHist: number | null; support: number | null; resistance: number | null; rules: TaRule[]; reasons: string[] }
function analyzeTa(pos: LivePos, candles: Candle[], t: TFn): TaResult | null {
  const closed = candles.length > 1 ? candles.slice(0, -1) : candles;
  if (closed.length < 30) return null;
  const closes = closed.map((c) => c.c);
  const close = closes[closes.length - 1];
  const price = pos.last ?? close;
  const ema21 = lastVal(emaSeries(closes, 21));
  const ema50 = lastVal(emaSeries(closes, 50));
  const ema200 = lastVal(emaSeries(closes, 200));
  const rsi = lastVal(rsiSeries(closes, 14));
  const macdHist = lastVal(macdSeries(closes).hist);
  let trend = 'Mixed'; let trendScore = 0;
  if (ema50 != null && ema200 != null) {
    if (close > ema50 && close > ema200) { trend = 'Uptrend'; trendScore = 1; }
    else if (close < ema50 && close < ema200) { trend = 'Downtrend'; trendScore = -1; }
  }
  const rsiState = rsi == null ? '-' : rsi >= 70 ? 'Overbought' : rsi >= 55 ? 'Bullish' : rsi > 45 ? 'Netral' : rsi > 30 ? 'Bearish' : 'Oversold';
  const rules: TaRule[] = [
    { label: t('trading.ta.trend_label'), detail: ema200 == null ? `Close ${fmtPrice(close)} vs EMA50 ${fmtPrice(ema50)}; ${t('trading.ta.ema200_insufficient')}` : `Close ${fmtPrice(close)} ${close > (ema50 ?? 0) ? t('trading.ta.above') : t('trading.ta.below')} EMA50 ${fmtPrice(ema50)} dan ${close > (ema200 ?? 0) ? t('trading.ta.above') : t('trading.ta.below')} EMA200 ${fmtPrice(ema200)}`, score: trendScore },
    { label: t('trading.ta.price_vs_ema'), detail: `Close ${fmtPrice(close)} ${ema21 != null && close > ema21 ? t('trading.ta.above') : t('trading.ta.below')} EMA21 ${fmtPrice(ema21)}`, score: ema21 == null ? 0 : close > ema21 ? 1 : -1 },
    { label: 'RSI (14)', detail: `RSI ${rsi != null ? rsi.toFixed(1) : '-'} (${rsiState === 'Netral' ? t('trading.ta.neutral') : rsiState}); ambang bullish >= 55, bearish <= 45`, score: rsi == null ? 0 : rsi >= 55 ? 1 : rsi <= 45 ? -1 : 0 },
    { label: 'MACD histogram', detail: `Histogram ${macdHist != null ? macdHist.toFixed(4) : '-'} (${macdHist != null && macdHist > 0 ? t('trading.ta.positive') : t('trading.ta.negative')})`, score: macdHist == null ? 0 : macdHist > 0 ? 1 : -1 },
  ];
  const score = rules.reduce((a, r) => a + r.score, 0);
  const signal: TaResult['signal'] = score >= 2 ? 'Bullish' : score <= -2 ? 'Bearish' : 'Netral';
  const reasons = rules.filter((r) => r.score !== 0).slice(0, 3).map((r) => r.detail);
  const swingLows: number[] = []; const swingHighs: number[] = [];
  for (let i = Math.max(2, closed.length - 60); i < closed.length - 2; i++) {
    const c = closed[i];
    if (c.l <= closed[i - 1].l && c.l <= closed[i - 2].l && c.l <= closed[i + 1].l && c.l <= closed[i + 2].l) swingLows.push(c.l);
    if (c.h >= closed[i - 1].h && c.h >= closed[i - 2].h && c.h >= closed[i + 1].h && c.h >= closed[i + 2].h) swingHighs.push(c.h);
  }
  const last20 = closed.slice(-20);
  const support = swingLows.filter((v) => v < price).sort((a, b) => b - a)[0] ?? Math.min(...last20.map((c) => c.l));
  const resistance = swingHighs.filter((v) => v > price).sort((a, b) => a - b)[0] ?? Math.max(...last20.map((c) => c.h));
  return { signal, score, trend, close, closedAt: new Date(closed[closed.length - 1].t).toISOString(), ema21, ema50, ema200, rsi, rsiState, macdHist, support, resistance, rules, reasons };
}
function TaSummary({ pos, ta, tf }: { pos: LivePos; ta: TaResult | null; tf: Timeframe }) {
  const t = useT();
  if (!ta) return (<div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3"><h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{t('trading.ta.signal_title', { tf })}</h4><p className="mt-1 text-xs text-neutral-600">{t('trading.ta.signal_unavailable')}</p></div>);
  const price = pos.last ?? ta.close;
  const dist = (v: number | null) => (v != null && price ? `${(((v / price) - 1) * 100) >= 0 ? '+' : ''}${(((v / price) - 1) * 100).toFixed(1)}%` : '-');
  const badge = ta.signal === 'Bullish' ? 'bg-emerald-50 text-emerald-700' : ta.signal === 'Bearish' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700';
  return (
    <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{t('trading.ta.signal_title', { tf })}</h4>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge}`}>{ta.signal === 'Netral' ? t('trading.ta.neutral') : ta.signal}</span>
        <span className="text-[11px] text-neutral-600">{t('trading.ta.score', { score: `${ta.score > 0 ? '+' : ''}${ta.score}` })}</span>
      </div>
      <p className="mt-1 text-[11px] text-neutral-600">{t('trading.ta.based_on', { time: wibTime(ta.closedAt), close: fmtPrice(ta.close) })}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums">
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">{t('trading.ta.trend')}</dt><dd className="font-medium">{ta.trend === 'Netral' ? t('trading.ta.neutral') : ta.trend}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">Momentum</dt><dd className="font-medium">RSI {ta.rsi != null ? ta.rsi.toFixed(1) : '-'} ({ta.rsiState})</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">Support</dt><dd className="font-medium">{fmtPrice(ta.support)} ({dist(ta.support)})</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">Resistance</dt><dd className="font-medium">{fmtPrice(ta.resistance)} ({dist(ta.resistance)})</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">Range 24j</dt><dd className="font-medium">{fmtPrice(pos.low24h)} - {fmtPrice(pos.high24h)}</dd></div><div className="flex justify-between gap-2"><dt className="text-neutral-600">{t('trading.pos.dist_sl')}</dt><dd className="font-medium text-red-700">{dist(pos.sl)}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-neutral-600">{t('trading.pos.dist_tp')}</dt><dd className="font-medium text-emerald-700">{dist(pos.tp1)} / {dist(pos.tp2)}</dd></div>
      </dl>
      <div className="mt-2 space-y-1">
        {ta.rules.map((r) => (<div key={r.label} className="flex items-start justify-between gap-2 text-[11px]"><span className="text-neutral-600"><span className="font-medium text-neutral-700">{r.label}:</span> {r.detail}</span><span className={`shrink-0 rounded px-1.5 py-0.5 font-semibold ${r.score > 0 ? 'bg-emerald-50 text-emerald-700' : r.score < 0 ? 'bg-red-50 text-red-700' : 'bg-neutral-100 text-neutral-600'}`}>{r.score > 0 ? '+1' : r.score}</span></div>))}
      </div>
      {ta.reasons.length > 0 && <p className="mt-2 text-[11px] text-neutral-600"><span className="font-medium text-neutral-700">{t('trading.pos.reasons')}</span> {ta.reasons.join(' · ')}</p>}
    </div>
  );
}
export function AnalystNote({ note, showTechnical, taSignal }: { note: AnalysisNote | null; showTechnical: boolean; taSignal?: string | null }) {
  const [now] = useState(() => Date.now());
  const t = useT();
  if (!note) return (<div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3"><h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{t('trading.notes.title')}</h4><p className="mt-1 text-xs text-neutral-600">{t('trading.notes.empty')}</p></div>);
  const v = note.verdict.toUpperCase();
  const badge = v.includes('ARMED') ? 'bg-violet-50 text-violet-700' : v.includes('TRIM') ? 'bg-amber-50 text-amber-700' : v.includes('QUEUED') ? 'bg-neutral-100 text-neutral-700' : v.includes('HOLD') ? 'bg-sky-50 text-sky-700' : 'bg-neutral-100 text-neutral-700';
  const written = parseWibMs(note.updated_wib);
  const stale = Number.isFinite(written) && written > 0 && now - written > 6 * 3600e3;
  const differs = !!taSignal && ((taSignal === 'Bearish' && v.startsWith('HOLD')) || (taSignal === 'Bullish' && v.includes('TRIM')));
  return (
    <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{t('trading.notes.title')}</h4>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge}`}>{note.verdict}</span>
        {differs && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">{t('trading.notes.ta_differs')}</span>}
      </div>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-neutral-700">
        {(note.thesis ?? []).map((t, i) => (<li key={i}>{t}</li>))}
      </ul>
      {showTechnical && note.technical && <p className="mt-2 text-xs text-neutral-600"><span className="font-medium text-neutral-700">{t('trading.notes.technical')}</span> {note.technical}</p>}
      {note.plan && <p className="mt-2 text-xs text-neutral-600"><span className="font-medium text-neutral-700">{t('trading.notes.plan')}</span> {note.plan}</p>}
      {note.risk && <p className="mt-1 text-xs text-neutral-600"><span className="font-medium text-neutral-700">Risiko:</span> {note.risk}</p>}
      <p className="mt-2 text-[11px] text-neutral-600">{t('trading.pos.updated_note', { time: fmtUpdatedWib(note.updated_wib) })}{stale && <span className="ml-1 font-medium text-amber-700">mungkin kedaluwarsa</span>}</p>
    </div>
  );
}
function FRow({ k, v }: { k: string; v: string }) {
  return (<div className="flex justify-between gap-2"><dt className="text-neutral-600">{k}</dt><dd className="text-right font-medium">{v}</dd></div>);
}function InsightsPanel({ symbol, livePrice }: { symbol: string; livePrice: number | null }) {
  const t = useT();
  const [tab, setTab] = useState<'fund' | 'news'>('fund');
  const [data, setData] = useState<{ fundamental: Fundamental | null; news: { items: NewsItem[]; fetchedAt: string | null; stale: boolean; source: string } } | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => { fetch(`/api/trading/insights?symbol=${encodeURIComponent(symbol)}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('gagal')))).then((j) => { if (alive) { setData(j); setErr(false); } }).catch(() => { if (alive) setErr(true); }); };
    load();
    const id = setInterval(load, 15 * 60e3);
    return () => { alive = false; clearInterval(id); };
  }, [symbol]);
  const f = data?.fundamental ?? null;
  const prem = f && f.underlyingPrice && livePrice ? ((livePrice / f.underlyingPrice) - 1) * 100 : null;
  return (
    <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <div className="flex gap-1" role="tablist" aria-label={t('trading.fund.panel_aria')}>
        <button type="button" role="tab" aria-selected={tab === 'fund'} onClick={() => setTab('fund')} className={`rounded px-2.5 py-1 text-[11px] font-medium ${tab === 'fund' ? 'bg-sky-600 text-white' : 'text-neutral-600 hover:text-neutral-800'}`}>{t('trading.fund.tab_fund')}</button>
        <button type="button" role="tab" aria-selected={tab === 'news'} onClick={() => setTab('news')} className={`rounded px-2.5 py-1 text-[11px] font-medium ${tab === 'news' ? 'bg-sky-600 text-white' : 'text-neutral-600 hover:text-neutral-800'}`}>{t('trading.fund.tab_news')}</button>
      </div>
      {tab === 'fund' ? (
        !data && !err ? <p className="mt-2 text-xs text-neutral-600">{t('trading.fund.loading')}</p> : !f ? <p className="mt-2 text-xs text-neutral-600">Data fundamental tidak tersedia</p> : (
          <div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums">
              {f.kind === 'crypto' ? (<>
                <FRow k={t('trading.fund.name')} v={f.name} />
                <FRow k="Market cap" v={fmtBig(f.marketCap)} />
                <FRow k={t('trading.fund.rank')} v={f.rank != null ? `#${f.rank}` : '-'} />
                <FRow k={t('trading.fund.volume24h')} v={fmtBig(f.volume24h)} />
                <FRow k="ATH" v={fmtPrice(f.ath)} />
                <FRow k={t('trading.fund.from_ath')} v={f.athChangePct != null ? `${f.athChangePct.toFixed(1)}%` : '-'} />
                <FRow k={t('trading.fund.circulating')} v={f.circulatingSupply != null ? f.circulatingSupply.toLocaleString('id-ID', { maximumFractionDigits: 0 }) : '-'} />
              </>) : (<>
                <FRow k="Underlying" v={f.underlyingTicker ?? f.name} />
                <FRow k={t('trading.fund.underlying_price')} v={fmtPrice(f.underlyingPrice)} />
                <FRow k={t('trading.fund.range_today')} v={`${fmtPrice(f.dayLow)} - ${fmtPrice(f.dayHigh)}`} />
                <FRow k={t('trading.fund.range_52w')} v={`${fmtPrice(f.week52Low)} - ${fmtPrice(f.week52High)}`} />
                <FRow k="Token vs underlying" v={prem != null ? `${prem >= 0 ? t('trading.fund.premium') : t('trading.fund.discount')} ${Math.abs(prem).toFixed(2)}%` : '-'} />
              </>)}
            </dl>
            <p className="mt-2 text-[11px] text-neutral-600">Sumber {f.source} · {wibTime(f.fetchedAt)}{f.stale ? t('trading.fund.stale_suffix') : ''}</p>
          </div>
        )
      ) : (
        !data && !err ? <p className="mt-2 text-xs text-neutral-600">{t('trading.fund.news_loading')}</p> : !data || data.news.items.length === 0 ? <p className="mt-2 text-xs text-neutral-600">{t('trading.fund.news_empty')}</p> : (
          <div>
            <ul className="mt-2 space-y-2">
              {data.news.items.map((n, i) => (<li key={i} className="text-xs"><a href={n.link} target="_blank" rel="noreferrer" className="font-medium text-neutral-800 underline decoration-neutral-600 underline-offset-2 hover:text-sky-700">{n.title}</a><span className="block text-[11px] text-neutral-600">{n.source} · {relTime(n.publishedAt, t)}</span></li>))}
            </ul>
            <p className="mt-2 text-[11px] text-neutral-600">{t('trading.fund.source', { source: data.news.source, time: wibTime(data.news.fetchedAt) })}{data.news.stale ? t('trading.fund.stale_suffix') : ''}</p>
          </div>
        )
          )}
    </div>
  );
}
function Sparkline({ ticks }: { ticks: number[] }) {
  const t = useT();
  if (ticks.length < 2) return <p className="text-xs text-neutral-600">{t('trading.fund.collecting_ticks')}</p>;
  const min = Math.min(...ticks);
  const max = Math.max(...ticks);
  const span = max - min || 1;
  const pts = ticks.map((v, i) => `${(i / (ticks.length - 1)) * 100},${26 - ((v - min) / span) * 24}`).join(' ');
  const up = ticks[ticks.length - 1] >= ticks[0];
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="h-8 w-full">
      <polyline points={pts} fill="none" stroke={up ? '#34d399' : '#f87171'} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}


function Ladder({ pos }: { pos: LivePos }) {
  const ref = pos.last ?? pos.entry;
  const lo = Math.min(pos.sl, pos.entry, ref);
  const hi = Math.max(pos.tp2, pos.entry, ref);
  const span = hi - lo || 1;
  const pct = (v: number) => ((hi - v) / span) * 100;
  const dist = (v: number) => (ref > 0 ? ((v - ref) / ref) * 100 : null);
  const rows: { label: string; value: number; color: string }[] = [
    { label: 'TP2', value: pos.tp2, color: 'text-emerald-700' },
    { label: 'TP1', value: pos.tp1, color: 'text-emerald-700' },
    { label: 'Entry', value: pos.entry, color: 'text-neutral-800' },
    { label: 'SL', value: pos.sl, color: 'text-red-700' },
  ];
  return (
    <div className="relative h-32 rounded-xl bg-neutral-50 px-3 py-1">
      {rows.map((r) => (
        <div key={r.label} className="absolute left-3 right-3 flex items-center gap-2" style={{ top: `calc(${pct(r.value)}% - 7px)` }}>
          <span className={`w-10 text-[11px] font-semibold ${r.color}`}>{r.label}</span>
          <span className="h-px flex-1 bg-neutral-200" />
          <span className="text-[11px] tabular-nums text-neutral-700">{fmtPrice(r.value)}</span>
          <span className={`w-16 text-right text-[11px] tabular-nums ${r.color}`}>{fmtPct(dist(r.value))}</span>
        </div>
      ))}
      <div className="absolute left-1 flex items-center" style={{ top: `calc(${pct(ref)}% - 8px)` }}>
        <span className="text-[10px] text-amber-700">{'\u25B6'}</span>
      </div>
      <div className="absolute left-6 text-[10px] font-semibold text-amber-700" style={{ top: `calc(${pct(ref)}% + 4px)` }}>
        {pos.last !== null ? `Last ${fmtPrice(pos.last)}` : 'Marker: entry'}
      </div>
    </div>
  );
}


function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-neutral-50 px-2.5 py-1.5">
      <dt className="text-[10px] uppercase tracking-wide text-neutral-600">{label}</dt>
      <dd className="mt-0.5 text-[13px] font-medium tabular-nums text-neutral-900">{children}</dd>
    </div>
  );
}


function PositionCard({ pos, candles, tf, ticks, dir, usdIdr, note, onTfChange }: { pos: LivePos; candles: Candle[]; tf: Timeframe; ticks: number[]; dir: 'up' | 'down' | 'flat'; usdIdr: UsdIdr | null; note: AnalysisNote | null; onTfChange: (tf: Timeframe) => void }) {
  const t = useT();
  const pnlPos = (pos.pnlUsdt ?? 0) >= 0;
  const age = ageLabel(pos.openedWib, t);
  const hasChart = candles.length >= 15;
  const ta = analyzeTa(pos, candles, t);
  // Shared indicators for the Lightweight chart, computed client-side from the
  // same candle series (the module is pure and identical to the server copy).
  const ind = useMemo(() => {
    const closes = candles.map((c) => c.c);
    const b = computeIndicators(closes, 0);
    return b;
  }, [candles]);
  const priceLines = useMemo(
    () =>
      (
        [
          { price: pos.tp2, color: '#0369a1', title: 'TP2' },
          { price: pos.tp1, color: '#059669', title: 'TP1' },
          { price: pos.entry, color: '#737373', title: 'Entry' },
          { price: pos.sl, color: '#dc2626', title: 'SL' },
        ] as PriceLine[]
      ).filter((l) => Number.isFinite(l.price) && l.price > 0),
    [pos.tp2, pos.tp1, pos.entry, pos.sl],
  );
  return (
    <article className="rounded-2xl bg-white p-4 shadow">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-neutral-900">{pos.symbol}</h3>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold tracking-wide text-emerald-700">{t('trading.pos.open_badge')}</span>
            {pos.tpPlaced === true && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700">{t('trading.pos.tp_placed_badge')}</span>}
            {pos.bounce === true && <span className="rounded-full bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-300">Bounce</span>}
          </div>
          <p className="mt-1 text-xs text-neutral-600">
            {fmtQty(pos.qty)} @ {fmtPrice(pos.entry)}
            {pos.openedWib ? ` · sejak ${pos.openedWib}` : ''}
            {age ? t('trading.pos.age', { age }) : ''}
          </p>
        </div>
        <div className="text-right">
          <p className={`text-lg font-bold tabular-nums ${dir === 'up' ? 'text-emerald-700' : dir === 'down' ? 'text-red-700' : 'text-neutral-900'}`}>
            {dir === 'up' ? '\u25B2 ' : dir === 'down' ? '\u25BC ' : ''}{fmtPrice(pos.last)}
          </p>
          <p className={`text-xs tabular-nums ${pnlPos ? 'text-emerald-700' : 'text-red-700'}`}>
            P&L belum terealisasi {fmtUsdt(pos.pnlUsdt)} ({fmtPct(pos.pnlPct)}) · {fmtIdr(pos.pnlUsdt, usdIdr?.rate ?? null)}
          </p>
          <p className="text-[11px] tabular-nums text-neutral-600">24j {fmtPct(pos.change24hPct)}</p>
        </div>
      </div>
      <div className="mt-3">
        {hasChart ? (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <div className="flex flex-wrap gap-1 rounded-lg border border-neutral-200 p-1" role="group" aria-label="Timeframe">
                {TIMEFRAMES.map((t) => (
                  <button key={t} type="button" onClick={() => onTfChange(t)} aria-pressed={tf === t}
                    className={`min-h-9 min-w-9 rounded-md px-2.5 py-2 text-xs font-semibold transition-colors ${tf === t ? 'bg-sky-600 text-white' : 'text-neutral-700 hover:bg-neutral-100'}`}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <PriceChart candles={candles} ind={ind} priceLines={priceLines} symbol={pos.symbol} legend={`${tf} · Market data`} height={460} />
          </>
        ) : (
          <div>
            <Sparkline ticks={ticks} />
            <p className="mt-1 text-[11px] text-amber-700">
              {candles.length === 0
                ? t('trading.pos.no_candle_data', { symbol: pos.symbol })
                : t('trading.pos.few_candles', { tf, count: candles.length })}
            </p>
          </div>
        )}
      </div>
      <div className="mt-3">
        <Ladder pos={pos} />
        
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Detail label={t('trading.pos.qty')}>{fmtQty(pos.qty)}</Detail>
        <Detail label={t('trading.pos.entry_price')}>{fmtPrice(pos.entry)}</Detail>
        <Detail label={t('trading.pos.position_value')}>{pos.notionalUsdt !== null ? `$${pos.notionalUsdt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'} · {fmtIdr(pos.notionalUsdt, usdIdr?.rate ?? null)}</Detail>
        <Detail label={t('trading.pos.stop_loss')}>{fmtPrice(pos.sl)} </Detail>
        <Detail label={t('trading.pos.take_profit')}>{fmtPrice(pos.tp1)} / {fmtPrice(pos.tp2)}</Detail>
        <Detail label={t('trading.pos.tp_placed')}>{pos.tpPlaced === null ? '—' : pos.tpPlaced ? t('trading.pos.yes') : t('trading.pos.no')}</Detail>
        <Detail label={t('trading.pos.opened')}>{pos.openedWib ?? '—'}</Detail>
        <Detail label={t('trading.pos.position_age')}>{age ?? '—'}</Detail>
        <Detail label={t('trading.pos.sl_breach')}>{pos.breaches ?? '—'}</Detail>
        <Detail label={t('trading.pos.bounce_signal')}>{pos.bounce === null ? '—' : pos.bounce ? t('trading.pos.yes') : t('trading.pos.no')}</Detail>
        <Detail label={t('trading.pos.bot_price')}>
          {pos.snapshotPrice !== null ? `${fmtPrice(pos.snapshotPrice)} · ${t('trading.holdings.price_snapshot')}` : pos.last !== null ? `${fmtPrice(pos.last)} · ${t('trading.holdings.price_live')}` : t('trading.pos.na')}
        </Detail>
        <Detail label={t('trading.pos.bot_pnl')}>{fmtUsdt(pos.snapshotPnlUsdt)} ({fmtIdr(pos.snapshotPnlUsdt, usdIdr?.rate ?? null)})</Detail>
      </dl>
      <div className="grid gap-3 xl:grid-cols-2">
          <TaSummary pos={pos} ta={ta} tf={tf} />
          <AnalystNote note={note} showTechnical={!ta} taSignal={ta?.signal ?? null} />
        </div>
        <InsightsPanel symbol={pos.symbol} livePrice={pos.last} />
        {pos.snapshotPrice === null && (
        <p className="mt-2 text-[11px] text-neutral-600">{t('trading.pos.no_snapshot_price', { symbol: pos.symbol })}</p>
      )}
      {pos.last === null && (
        <p className="mt-2 text-[11px] text-amber-700">{t('trading.pos.no_live_marker')}</p>
      )}
    </article>
  );
}
export default function LivePositions({ focusSymbol, hideSelector }: { focusSymbol?: string | null; hideSelector?: boolean } = {}) {
  const t = useT();
  const [data, setData] = useState<LiveData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tf, setTf] = useState<Timeframe>('1h');
  const [klinesBySymbol, setKlinesBySymbol] = useState<Record<string, Candle[]>>({});
  const [ticksBySymbol, setTicksBySymbol] = useState<Record<string, number[]>>({});
  const [dirBySymbol, setDirBySymbol] = useState<Record<string, 'up' | 'down' | 'flat'>>({});
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const prevLastRef = useRef<Record<string, number>>({});
  const lastKlineAtRef = useRef(0);
  const tfRef = useRef<Timeframe>('1h');

  // External selection (Saldo chips/rows) drives the managed chart too.
  const [prevFocus, setPrevFocus] = useState(focusSymbol);
  if (focusSymbol !== prevFocus) { setPrevFocus(focusSymbol); if (focusSymbol) setSelectedSymbol(focusSymbol); }

  const load = useCallback(async (forceKlines: boolean) => {
    try {
      const res = await fetch(`/api/trading/live?tf=${tfRef.current}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as LiveData;
      setData(json);
      setError(null);
      const now = Date.now();
      if (forceKlines || now - lastKlineAtRef.current >= 55_000) {
        lastKlineAtRef.current = now;
        const map: Record<string, Candle[]> = {};
        json.positions.forEach((p) => {
          map[p.symbol] = Array.isArray(p.klines) ? p.klines : [];
        });
        setKlinesBySymbol(map);
      }
      setTicksBySymbol((prev) => {
        const next = { ...prev };
        json.positions.forEach((p) => {
          if (p.last !== null) {
            const arr = [...(next[p.symbol] ?? []), p.last].slice(-40);
            next[p.symbol] = arr;
          }
        });
        return next;
      });
      setDirBySymbol((prev) => {
        const next = { ...prev };
        json.positions.forEach((p) => {
          if (p.last !== null) {
            const before = prevLastRef.current[p.symbol];
            next[p.symbol] = before === undefined || before === p.last ? 'flat' : p.last > before ? 'up' : 'down';
            prevLastRef.current[p.symbol] = p.last;
          }
        });
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('trading.pos.load_error_short'));
    }
  }, []);

  useEffect(() => {
    void load(true);
    const id = setInterval(() => void load(false), 3000);
    return () => clearInterval(id);
  }, [load]);

  const changeTf = (next: Timeframe) => {
    setTf(next);
    tfRef.current = next;
    lastKlineAtRef.current = 0;
    setKlinesBySymbol({});
    void load(true);
  };

  const updated = useMemo(
    () => (data ? new Date(data.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null),
    [data],
  );

  // Notional used to pick the default selection (qty * live price, fallback qty * entry).
  const notionalOf = useCallback((p: LivePos): number => {
    const ref = p.last != null && Number.isFinite(p.last) ? p.last : p.entry;
    return Math.abs((p.qty || 0) * (ref || 0));
  }, []);

  const positions = data?.positions ?? [];
  const selectedPos = useMemo(() => {
    if (positions.length === 0) return null;
    const match = selectedSymbol ? positions.find((p) => p.symbol === selectedSymbol) : undefined;
    if (match) return match;
    // fall back to the open position with the largest notional
    return positions.reduce((best, p) => (notionalOf(p) > notionalOf(best) ? p : best), positions[0]!);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- positions identity changes each poll
  }, [positions, selectedSymbol, notionalOf]);

  return (
    <section className="rounded-2xl bg-white p-4 shadow sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {!hideSelector ? (<><h2 className="text-lg font-bold text-neutral-900">{t('trading.pos.live_title')}</h2>
          <p className="text-xs text-neutral-600">
            Harga Market data diperbarui tiap 3 detik
            {updated ? ` · ${t('trading.pos.updated_at', { time: updated })}` : ''}
          </p></>) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap gap-1 rounded-lg border border-neutral-200 p-1" role="group" aria-label={t('trading.pos.tf_aria')}>
            {TIMEFRAMES.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => changeTf(v)}
                aria-pressed={tf === v}
                className={`min-h-9 min-w-9 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                  tf === v ? 'bg-sky-600 text-white' : 'text-neutral-700 hover:bg-neutral-100'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
          <div className="text-right">
            <p className="text-[11px] uppercase tracking-wide text-neutral-600">{t('trading.pos.open_orders')}</p>
            <p className="text-lg font-semibold tabular-nums text-neutral-900">{data?.openOrders ?? '-'}</p>
          </div>
        </div>
      </div>
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{t('trading.pos.load_error', { error })}</p>}
      {!data && !error && <p className="mt-4 text-sm text-neutral-600">{t('trading.pos.loading_live')}</p>}
      {data && data.positions.length === 0 && <p className="mt-4 text-sm text-neutral-600">{t('trading.pos.none_open')}</p>}
      {data && data.positions.length > 0 && selectedPos && (
        <>
          {/* Symbol selector — chips populated ONLY from currently open positions */}
          {!hideSelector ? (<div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label={t('trading.pos.pick_symbol_aria')}>
            {data.positions.map((p) => {
              const active = p.symbol === selectedPos.symbol;
              return (
                <button
                  key={p.symbol}
                  type="button"
                  onClick={() => setSelectedSymbol(p.symbol)}
                  aria-pressed={active}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-sky-600 text-white'
                      : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200 hover:text-neutral-900'
                  }`}
                >
                  {p.symbol}
                </button>
              );
            })}
          </div>) : null}
          <div className="mt-4">
            <PositionCard
              key={selectedPos.symbol}
              pos={selectedPos}
              candles={klinesBySymbol[selectedPos.symbol] ?? []}
              tf={tf}
              ticks={ticksBySymbol[selectedPos.symbol] ?? []}
              dir={dirBySymbol[selectedPos.symbol] ?? 'flat'}
              usdIdr={data.usdIdr}
              note={data.analysisNotes?.positions?.[selectedPos.symbol] ?? null}
              onTfChange={changeTf}
            />
          </div>
        </>
      )}
      {data && (
        <p className="mt-3 text-[11px] text-neutral-600">
          {data.positionsUpdatedWib ? t('trading.pos.positions_updated', { time: data.positionsUpdatedWib }) : ''}
          {data.snapshotAtWib ? `Snapshot bot ${data.snapshotAtWib} · ` : ''}
          
          Price levels refresh every 3s · {tf} candles every 60s
        </p>
      )}
    </section>
  );
}

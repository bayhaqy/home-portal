'use client';

// Shared TradingView Lightweight Charts v5 price chart for the Trading page.
// Used by BOTH Posisi Live and Backtest. Import it with next/dynamic ssr:false:
//
//   const PriceChart = dynamic(() => import('./PriceChart'), { ssr: false });
//
// Design notes:
//   - The chart handle and every series live in refs (never React state); React
//     state is only used for the toolbar, the crosshair readout and legend.
//   - Panes: candles + overlays on pane 0, volume on pane 1, RSI on pane 2,
//     MACD on pane 3 (created/destroyed as toggles change).
//   - The container is observed with ResizeObserver so the chart fills its box.
//   - Time axis and the crosshair readout use Asia/Jakarta (WIB).
//   - Attribution: the Lightweight Charts licence requires the visible
//     TradingView logo/link, so `attributionLogo` stays enabled.
import { useT } from '@/lib/i18n/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type SeriesMarkerPosition,
  type Time,
  type UTCTimestamp,
  type MouseEventParams,
  type BusinessDay,
} from 'lightweight-charts';

export interface Candle {
  t: number; // open time (ms, UTC)
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type Series1 = (number | null)[];

export interface Indicators {
  ema9?: Series1;
  ema21?: Series1;
  ema50?: Series1;
  ema200?: Series1;
  bbU?: Series1;
  bbM?: Series1;
  bbL?: Series1;
  rsi?: Series1;
  macd?: Series1;
  macdSig?: Series1;
  macdHist?: Series1;
}

export interface PriceLine {
  price: number;
  color: string;
  title: string;
}

export interface ChartMarker {
  t: number; // ms
  type: 'entry' | 'tp1' | 'tp2' | 'sl' | 'be';
  price: number;
  text?: string;
}

export interface PriceChartProps {
  candles: Candle[];
  ind?: Indicators;
  priceLines?: PriceLine[];
  markers?: ChartMarker[];
  height?: number;
  symbol?: string;
  legend?: string;
  timeVisible?: boolean;
  /** Which panes/overlays the user may toggle; defaults to all. */
  defaultToggles?: Partial<Toggles>;
  /** Called when the user clicks a candle (for trade focus / sync). */
  onCrosshair?: (c: Candle | null) => void;
}

interface Toggles {
  ema9: boolean;
  ema21: boolean;
  ema50: boolean;
  ema200: boolean;
  bb: boolean;
  vol: boolean;
  rsi: boolean;
  macd: boolean;
}

const EMA_DEFS = [
  { k: 'ema9' as const, label: 'EMA 9', color: '#f59e0b' },
  { k: 'ema21' as const, label: 'EMA 21', color: '#0369a1' },
  { k: 'ema50' as const, label: 'EMA 50', color: '#ea580c' },
  { k: 'ema200' as const, label: 'EMA 200', color: '#a21caf' },
];
const BB_COLOR = '#64748b';
const VOL_UP = 'rgba(5,150,105,0.35)';
const VOL_DN = 'rgba(220,38,38,0.35)';
const GREEN = '#059669';
const RED = '#dc2626';

/** Lightweight Charts wants seconds (UTCTimestamp) for intraday/time data. */
const toTime = (ms: number): UTCTimestamp => Math.floor(ms / 1000) as UTCTimestamp;

const wibFmt = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
function fmtWib(ms: number): string {
  return `${wibFmt.format(new Date(ms))} WIB`;
}
function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const frac = a >= 1000 ? 2 : a >= 100 ? 2 : a >= 1 ? 4 : 6;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: frac });
}

export default function PriceChart(props: PriceChartProps) {
  const t = useT();
  const {
    candles,
    ind,
    priceLines,
    markers,
    height = 460,
    symbol,
    legend,
    timeVisible = true,
    defaultToggles,
    onCrosshair,
  } = props;

  const boxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const emaRefs = useRef<Record<string, ISeriesApi<'Line'>>>({});
  const bbRefs = useRef<{ u: ISeriesApi<'Line'> | null; m: ISeriesApi<'Line'> | null; l: ISeriesApi<'Line'> | null }>({ u: null, m: null, l: null });
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const rsiRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdRefs = useRef<{ macd: ISeriesApi<'Line'> | null; sig: ISeriesApi<'Line'> | null; hist: ISeriesApi<'Histogram'> | null }>({ macd: null, sig: null, hist: null });
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const panesRef = useRef<{ vol: number | null; rsi: number | null; macd: number | null }>({ vol: null, rsi: null, macd: null });

  const [toggles, setToggles] = useState<Toggles>({
    ema9: true,
    ema21: true,
    ema50: true,
    ema200: false,
    bb: false,
    vol: true,
    rsi: false,
    macd: false,
    ...(defaultToggles ?? {}),
  });
  const [hover, setHover] = useState<Candle | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number>(-1);

  const byTime = useMemo(() => {
    const m = new Map<number, Candle>();
    for (const c of candles) m.set(c.t, c);
    return m;
  }, [candles]);

  // ---- create chart once ----
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const chart = createChart(box, {
      autoSize: true,
      layout: {
        background: { color: '#ffffff' },
        textColor: '#404040',
        fontSize: 11,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: '#f1f5f9' },
        horzLines: { color: '#f1f5f9' },
      },
      rightPriceScale: { borderColor: '#e5e5e5', entireTextOnly: true },
      timeScale: { borderColor: '#e5e5e5', timeVisible, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: 1 },
      localization: {
        locale: 'id-ID',
        timeFormatter: (t: Time) => {
          const sec = typeof t === 'number' ? t : null;
          return sec == null ? String(t) : fmtWib(sec * 1000);
        },
      },
    });
    chartRef.current = chart;
    const cs = chart.addSeries(CandlestickSeries, {
      upColor: GREEN,
      downColor: RED,
      borderUpColor: GREEN,
      borderDownColor: RED,
      wickUpColor: GREEN,
      wickDownColor: RED,
    });
    candleRef.current = cs;
    markersRef.current = createSeriesMarkers(cs, []);

    const onMove = (param: MouseEventParams) => {
      const t = param.time;
      if (t == null) {
        setHover(null);
        setHoverIdx(-1);
        onCrosshair?.(null);
        return;
      }
      const ms = typeof t === 'number' ? t * 1000 : (t as BusinessDay) && 'year' in (t as object) ? NaN : NaN;
      const c = byTime.get(ms) ?? null;
      setHover(c);
      if (c) {
        const idx = candles.findIndex((x) => x.t === c.t);
        setHoverIdx(idx);
      } else setHoverIdx(-1);
      onCrosshair?.(c);
    };
    chart.subscribeCrosshairMove(onMove);

    const ro = new ResizeObserver(() => chart.applyOptions({}));
    ro.observe(box);

    return () => {
      ro.disconnect();
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      emaRefs.current = {};
      bbRefs.current = { u: null, m: null, l: null };
      volRef.current = null;
      rsiRef.current = null;
      macdRefs.current = { macd: null, sig: null, hist: null };
      markersRef.current = null;
      panesRef.current = { vol: null, rsi: null, macd: null };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- push candle data ----
  useEffect(() => {
    const cs = candleRef.current;
    if (!cs) return;
    cs.setData(
      candles.map((c) => ({ time: toTime(c.t), open: c.o, high: c.h, low: c.l, close: c.c })),
    );
    if (candles.length) chartRef.current?.timeScale().fitContent();
  }, [candles]);

  // ---- live-update the last candle (Posisi Live 3 s poll) ----
  useEffect(() => {
    const cs = candleRef.current;
    if (!cs || !candles.length) return;
    const last = candles[candles.length - 1];
    cs.update({ time: toTime(last.t), open: last.o, high: last.h, low: last.l, close: last.c });
  }, [candles]);

  // ---- EMA overlays ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    for (const def of EMA_DEFS) {
      const series = ind?.[def.k];
      const on = toggles[def.k];
      if (on && series) {
        let s = emaRefs.current[def.k];
        if (!s) {
          s = chart.addSeries(LineSeries, { color: def.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
          emaRefs.current[def.k] = s;
        }
        s.applyOptions({ color: def.color });
        s.setData(candles.map((c, i) => ({ time: toTime(c.t), value: series[i] as number })).filter((p) => p.value != null));
      } else if (emaRefs.current[def.k]) {
        chart.removeSeries(emaRefs.current[def.k]);
        delete emaRefs.current[def.k];
      }
    }
  }, [ind, toggles, candles]);

  // ---- Bollinger Bands ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const on = toggles.bb && ind?.bbU && ind?.bbM && ind?.bbL;
    if (on) {
      if (!bbRefs.current.u) {
        bbRefs.current.u = chart.addSeries(LineSeries, { color: BB_COLOR, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        bbRefs.current.m = chart.addSeries(LineSeries, { color: BB_COLOR, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        bbRefs.current.l = chart.addSeries(LineSeries, { color: BB_COLOR, lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      }
      const mk = (s: Series1) => candles.map((c, i) => ({ time: toTime(c.t), value: s[i] as number })).filter((p) => p.value != null);
      bbRefs.current.u!.setData(mk(ind.bbU!));
      bbRefs.current.m!.setData(mk(ind.bbM!));
      bbRefs.current.l!.setData(mk(ind.bbL!));
    } else if (bbRefs.current.u) {
      [bbRefs.current.u, bbRefs.current.m, bbRefs.current.l].forEach((s) => s && chart.removeSeries(s));
      bbRefs.current = { u: null, m: null, l: null };
    }
  }, [ind, toggles, candles]);

  // ---- volume pane ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !candleRef.current) return;
    if (toggles.vol && candles.length) {
      if (!volRef.current) {
        volRef.current = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false }, 1);
      }
      volRef.current.setData(
        candles.map((c) => ({ time: toTime(c.t), value: c.v, color: c.c >= c.o ? VOL_UP : VOL_DN })),
      );
    } else if (volRef.current) {
      chart.removeSeries(volRef.current);
      volRef.current = null;
    }
  }, [toggles, candles]);

  // ---- RSI pane ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (toggles.rsi && ind?.rsi && candles.length) {
      if (!rsiRef.current) {
        rsiRef.current = chart.addSeries(LineSeries, { color: '#7c3aed', lineWidth: 1, priceLineVisible: false, lastValueVisible: true }, 2);
      }
      rsiRef.current.setData(candles.map((c, i) => ({ time: toTime(c.t), value: ind.rsi![i] as number })).filter((p) => p.value != null));
      rsiRef.current.createPriceLine({ price: 70, color: '#e5e5e5', lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
      rsiRef.current.createPriceLine({ price: 30, color: '#e5e5e5', lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
    } else if (rsiRef.current) {
      chart.removeSeries(rsiRef.current);
      rsiRef.current = null;
    }
  }, [ind, toggles, candles]);

  // ---- MACD pane ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (toggles.macd && ind?.macd && ind?.macdSig && candles.length) {
      if (!macdRefs.current.macd) {
        macdRefs.current.hist = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, 3);
        macdRefs.current.macd = chart.addSeries(LineSeries, { color: '#0369a1', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, 3);
        macdRefs.current.sig = chart.addSeries(LineSeries, { color: '#ea580c', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, 3);
      }
      const hist = ind.macdHist ?? ind.macd.map((v, i) => (v == null || ind.macdSig![i] == null ? null : (v as number) - (ind.macdSig![i] as number)));
      macdRefs.current.hist!.setData(candles.map((c, i) => ({ time: toTime(c.t), value: hist[i] as number, color: ((hist[i] as number) ?? 0) >= 0 ? VOL_UP : VOL_DN })).filter((p) => p.value != null));
      macdRefs.current.macd!.setData(candles.map((c, i) => ({ time: toTime(c.t), value: ind.macd![i] as number })).filter((p) => p.value != null));
      macdRefs.current.sig!.setData(candles.map((c, i) => ({ time: toTime(c.t), value: ind.macdSig![i] as number })).filter((p) => p.value != null));
    } else if (macdRefs.current.macd) {
      [macdRefs.current.hist, macdRefs.current.macd, macdRefs.current.sig].forEach((s) => s && chart.removeSeries(s));
      macdRefs.current = { macd: null, sig: null, hist: null };
    }
  }, [ind, toggles, candles]);

  // ---- price lines (Entry/SL/TP1/TP2) ----
  const lineRefs = useRef<ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']>[]>([]);
  useEffect(() => {
    const cs = candleRef.current;
    if (!cs) return;
    lineRefs.current.forEach((l) => cs.removePriceLine(l));
    lineRefs.current = [];
    for (const pl of priceLines ?? []) {
      if (!Number.isFinite(pl.price)) continue;
      lineRefs.current.push(
        cs.createPriceLine({
          price: pl.price,
          color: pl.color,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: pl.title,
        }),
      );
    }
  }, [priceLines, candles]);

  // ---- markers ----
  useEffect(() => {
    if (!markersRef.current) return;
    const order: Record<ChartMarker['type'], number> = { entry: 0, tp1: 1, tp2: 2, be: 3, sl: 4 };
    const ms: SeriesMarker<Time>[] = (markers ?? [])
      .slice()
      .sort((a, b) => a.t - b.t || order[a.type] - order[b.type])
      .map((m) => {
        const isBuy = m.type === 'entry';
        const pos = (isBuy ? 'belowBar' : 'aboveBar') as SeriesMarkerPosition;
        const shape = (isBuy ? 'arrowUp' : m.type === 'sl' ? 'arrowDown' : 'circle') as SeriesMarker<Time>['shape'];
        const color = m.type === 'entry' ? GREEN : m.type === 'sl' ? RED : '#0369a1';
        const text = m.text ?? (m.type === 'entry' ? 'Entry' : m.type === 'sl' ? 'SL' : m.type === 'tp1' ? 'TP1' : m.type === 'tp2' ? 'TP2' : 'BE');
        return { time: toTime(m.t), position: pos, color, shape, text };
      });
    markersRef.current.setMarkers(ms);
  }, [markers, candles]);

  const hv = hoverIdx >= 0 ? candles[hoverIdx] : hover;
  const hIdx = hoverIdx >= 0 ? hoverIdx : (hover ? candles.findIndex((c) => c.t === hover.t) : -1);
  const hbar = hIdx >= 0 ? candles[hIdx] : null;

  const toggleBtn = useCallback(
    (k: keyof Toggles, label: string, dot?: string) => (
      <button
        key={k}
        type="button"
        role="switch"
        aria-checked={toggles[k]}
        aria-label={t('trading.chart.show', { label })}
        onClick={() => setToggles((t) => ({ ...t, [k]: !t[k] }))}
        className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
          toggles[k]
            ? 'border-sky-600 bg-sky-50 text-sky-800'
            : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
        }`}
      >
        {dot ? <span className="inline-block h-2 w-2 rounded-full" style={{ background: dot }} /> : null}
        {label}
      </button>
    ),
    [toggles],
  );

  return (
    <div>
      {/* Toolbar: flex-wrap keeps every control >=36px tall and non-overlapping. */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        {EMA_DEFS.map((d) => toggleBtn(d.k, d.label, d.color))}
        {toggleBtn('bb', 'BB (20,2)')}
        {toggleBtn('vol', 'Volume')}
        {toggleBtn('rsi', 'RSI (14)')}
        {toggleBtn('macd', 'MACD')}
      </div>

      {/* Crosshair OHLC + indicator readout */}
      <div className="mb-1 min-h-5 text-[11px] tabular-nums text-neutral-600" aria-live="polite">
        {hbar ? (
          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
            <span className="font-medium text-neutral-700">{fmtWib(hbar.t)}</span>
            <span>O {fmtPrice(hbar.o)}</span>
            <span>H {fmtPrice(hbar.h)}</span>
            <span>L {fmtPrice(hbar.l)}</span>
            <span>C {fmtPrice(hbar.c)}</span>
            {toggles.ema50 && ind?.ema50 && hIdx >= 0 ? <span>EMA50 {fmtPrice(ind.ema50[hIdx])}</span> : null}
            {toggles.rsi && ind?.rsi && hIdx >= 0 ? <span>RSI {ind.rsi[hIdx] != null ? (ind.rsi[hIdx] as number).toFixed(1) : '—'}</span> : null}
            {toggles.macd && ind?.macd && hIdx >= 0 ? (
              <span>
                MACD {ind.macd[hIdx] != null ? (ind.macd[hIdx] as number).toFixed(4) : '—'} / {ind.macdSig?.[hIdx] != null ? (ind.macdSig[hIdx] as number).toFixed(4) : '—'}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="text-neutral-500">{t('trading.chart.hint_detail')}{symbol ? `· ${symbol}` : ''}</span>
        )}
      </div>

      {/* Legend line */}
      {(symbol || legend) && (
        <div className="mb-1 flex flex-wrap items-center gap-x-3 text-[11px] text-neutral-500">
          {symbol ? <span className="font-semibold text-neutral-700">{symbol}</span> : null}
          {legend ? <span>{legend}</span> : null}
        </div>
      )}

      <div ref={boxRef} style={{ height }} className="w-full overflow-hidden rounded-xl border border-neutral-200 bg-white" />
    </div>
  );
}

'use client';

// FX-aware Equity chart for the Equity tab (Stage 5).
// Uses TradingView Lightweight Charts v5 (attributionLogo stays on).
//   - main pane: equity line (USD or IDR) OR two indexed series (Bandingkan %)
//   - overlay markers: trade closes (dots: green profit / red loss) and
//     deposit/conversion flows (sky diamond)
//   - pane 1: drawdown % from running peak (area, <= 0)
// Import with next/dynamic ssr:false.
import { useT } from '@/lib/i18n/client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  LineSeries,
  AreaSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
  type MouseEventParams,
} from 'lightweight-charts';
import type { EquityPoint, EquityMarker } from '@/lib/trading/equity';

export type EquityMode = 'usd' | 'idr' | 'bandingkan';

const GREEN = '#059669';
const RED = '#dc2626';
const SKY = '#0369a1';
const LINE_USD = '#0369a1';
const LINE_IDR = '#7c3aed';

const toTime = (ms: number): UTCTimestamp => Math.floor(ms / 1000) as UTCTimestamp;

const wibFmt = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const fmtWib = (ms: number) => `${wibFmt.format(new Date(ms))} WIB`;

function fmtUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtIdr(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'Rp–';
  return `Rp${Math.round(v).toLocaleString('id-ID')}`;
}

export interface EquityChartPoint {
  t: number;
  atWib: string;
  equityUsd: number;
  equityIdr: number | null;
  drawdownPct: number;
}

export default function EquityChart({
  points,
  markers,
  mode,
  height = 420,
  ddHeight = 130,
  onHover,
}: {
  points: EquityPoint[];
  markers: EquityMarker[];
  mode: EquityMode;
  height?: number;
  ddHeight?: number;
  onHover?: (p: EquityPoint | null) => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const ddBoxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const ddChartRef = useRef<IChartApi | null>(null);
  const lineUsdRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lineIdrRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ddRef = useRef<ISeriesApi<'Area'> | null>(null);
  const markersUsdRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  const [hover, setHover] = useState<EquityPoint | null>(null);
  const byT = useMemo(() => {
    const m = new Map<number, EquityPoint>();
    for (const p of points) m.set(p.t, p);
    return m;
  }, [points]);

  // Indexed-to-100 series for Bandingkan %.
  const idxUsd = useMemo(() => {
    if (points.length === 0) return [];
    const base = points[0].equityUsd || 1;
    return points.map((p) => ({ t: p.t, v: (p.equityUsd / base) * 100 }));
  }, [points]);
  const idxIdr = useMemo(() => {
    const withIdr = points.filter((p) => p.equityIdr !== null);
    if (withIdr.length === 0) return [];
    const base = withIdr[0].equityIdr || 1;
    return withIdr.map((p) => ({ t: p.t, v: ((p.equityIdr as number) / base) * 100 }));
  }, [points]);

  // ---- create charts once ----
  useEffect(() => {
    const box = boxRef.current;
    const ddBox = ddBoxRef.current;
    if (!box || !ddBox) return;

    const common = {
      layout: {
        background: { color: '#ffffff' },
        textColor: '#404040',
        fontSize: 11,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Boto, sans-serif',
        attributionLogo: true,
      },
      grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
      rightPriceScale: { borderColor: '#e5e5e5', entireTextOnly: true },
      timeScale: { borderColor: '#e5e5e5', timeVisible: true, secondsVisible: false, rightOffset: 4 },
      localization: { locale: 'id-ID' },
    } as const;

    const chart = createChart(box, { ...common, autoSize: true });
    chartRef.current = chart;
    const usd = chart.addSeries(LineSeries, { color: LINE_USD, lineWidth: 2, priceLineVisible: false });
    lineUsdRef.current = usd;
    const idr = chart.addSeries(LineSeries, { color: LINE_IDR, lineWidth: 2, priceLineVisible: false, visible: false });
    lineIdrRef.current = idr;
    markersUsdRef.current = createSeriesMarkers(usd, []);

    const onMove = (param: MouseEventParams) => {
      const t = param.time;
      if (t == null || typeof t !== 'number') {
        setHover(null);
        onHover?.(null);
        return;
      }
      const p = byT.get(t * 1000) ?? null;
      setHover(p);
      onHover?.(p);
    };
    chart.subscribeCrosshairMove(onMove);

    const ddChart = createChart(ddBox, {
      ...common,
      autoSize: true,
      timeScale: { borderColor: '#e5e5e5', timeVisible: true, secondsVisible: false, rightOffset: 4, visible: false },
      handleScale: false,
      handleScroll: false,
    });
    ddChartRef.current = ddChart;
    ddRef.current = ddChart.addSeries(AreaSeries, {
      lineColor: RED,
      topColor: 'rgba(220,38,38,0.05)',
      bottomColor: 'rgba(220,38,38,0.30)',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: true,
    });

    // Sync the two time scales.
    const sync = (from: IChartApi) => (range: unknown) => {
      const other = from === chart ? ddChart : chart;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      other.timeScale().setVisibleLogicalRange(range as any);
    };
    const s1 = sync(chart);
    const s2 = sync(ddChart);
    chart.timeScale().subscribeVisibleLogicalRangeChange(s1);
    ddChart.timeScale().subscribeVisibleLogicalRangeChange(s2);

    const ro1 = new ResizeObserver(() => chart.applyOptions({}));
    ro1.observe(box);
    const ro2 = new ResizeObserver(() => ddChart.applyOptions({}));
    ro2.observe(ddBox);

    return () => {
      ro1.disconnect();
      ro2.disconnect();
      chart.unsubscribeCrosshairMove(onMove);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(s1);
      ddChart.timeScale().unsubscribeVisibleLogicalRangeChange(s2);
      chart.remove();
      ddChart.remove();
      chartRef.current = null;
      ddChartRef.current = null;
      lineUsdRef.current = null;
      lineIdrRef.current = null;
      ddRef.current = null;
      markersUsdRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- push main series + visibility by mode ----
  useEffect(() => {
    const usd = lineUsdRef.current;
    const idr = lineIdrRef.current;
    const chart = chartRef.current;
    if (!usd || !idr || !chart) return;

    if (mode === 'bandingkan') {
      usd.applyOptions({ color: LINE_USD, visible: true });
      idr.applyOptions({ color: LINE_IDR, visible: true });
      usd.setData(idxUsd.map((p) => ({ time: toTime(p.t), value: p.v })));
      idr.setData(idxIdr.map((p) => ({ time: toTime(p.t), value: p.v })));
    } else if (mode === 'idr') {
      usd.applyOptions({ visible: false });
      idr.applyOptions({ color: LINE_IDR, visible: true });
      idr.setData(points.filter((p) => p.equityIdr !== null).map((p) => ({ time: toTime(p.t), value: p.equityIdr as number })));
    } else {
      idr.applyOptions({ visible: false });
      usd.applyOptions({ color: LINE_USD, visible: true });
      usd.setData(points.map((p) => ({ time: toTime(p.t), value: p.equityUsd })));
    }
    chart.timeScale().fitContent();
  }, [points, mode, idxUsd, idxIdr]);

  // ---- drawdown pane ----
  useEffect(() => {
    const dd = ddRef.current;
    if (!dd) return;
    dd.setData(points.map((p) => ({ time: toTime(p.t), value: p.drawdownPct })));
    ddChartRef.current?.timeScale().fitContent();
  }, [points]);

  // ---- markers on the main series ----
  useEffect(() => {
    const plug = markersUsdRef.current;
    if (!plug) return;
    const inWindow = new Set(points.map((p) => p.t));
    const ms: SeriesMarker<Time>[] = markers
      .filter((m) => {
        // snap marker time to the nearest point at/before it so it lands on a bar
        if (inWindow.has(m.t)) return true;
        let best = -1;
        for (const p of points) if (p.t <= m.t) best = p.t;
        return best >= 0;
      })
      .map((m): SeriesMarker<Time> => {
        let t = m.t;
        if (!inWindow.has(t)) {
          let best = -1;
          for (const p of points) if (p.t <= m.t) best = p.t;
          t = best;
        }
        if (m.kind === 'flow') {
          const isConv = m.flowKind === 'conversion';
          return {
            time: toTime(t),
            position: 'aboveBar',
            color: SKY,
            shape: 'square',
            text: isConv ? '⇄' : '＋',
          };
        }
        const win = (m.pnlUsd ?? 0) >= 0;
        return {
          time: toTime(t),
          position: win ? 'belowBar' : 'aboveBar',
          color: win ? GREEN : RED,
          shape: 'circle',
          text: '',
        };
      });
    plug.setMarkers(ms);
  }, [points, markers]);

  const hoverText = hover
    ? `${fmtWib(hover.t)} · ${fmtUsd(hover.equityUsd)}${hover.equityIdr !== null ? ` · ${fmtIdr(hover.equityIdr)}` : ''} · DD ${hover.drawdownPct.toFixed(2)}%`
    : t('trading.chart.hint_detail');

  return (
    <div>
      {/* legend */}
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-neutral-600">
        {mode === 'bandingkan' ? (
          <>
            <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: LINE_USD }} /> USD (indeks 100)</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: LINE_IDR }} /> IDR (indeks 100)</span>
          </>
        ) : mode === 'idr' ? (
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: LINE_IDR }} /> Ekuitas IDR</span>
        ) : (
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: LINE_USD }} /> Ekuitas USD</span>
        )}
        <span className="ml-auto text-neutral-500">{hoverText}</span>
      </div>

      <div ref={boxRef} style={{ height }} className="w-full overflow-hidden rounded-xl border border-neutral-200 bg-white" />
      <div className="mt-1 flex items-center justify-between text-[11px] text-neutral-500">
        <span>Drawdown dari puncak (TWR)</span>
      </div>
      <div ref={ddBoxRef} style={{ height: ddHeight }} className="mt-0.5 w-full overflow-hidden rounded-xl border border-neutral-200 bg-white" />
    </div>
  );
}

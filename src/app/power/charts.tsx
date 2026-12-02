'use client';

// Dependency-free SVG charts (same approach as src/app/trading/charts.tsx). Theme-aware through
// Tailwind tokens (fg-muted, line, ...). Colour = honesty: green = measured, blue = estimated.
import { useMemo, useState } from 'react';
import type { TimelineRow, WattSeries } from '@/lib/power';

const TZ = 'Asia/Jakarta';

export interface AreaLabels {
  measured: string;
  estimated: string;
  gap: string;
  aria: string;
  empty: string;
}

interface Run {
  measured: boolean;
  pts: { t: number; w: number }[];
}

/** Watts over time. Missing buckets (sleep/off/portal down) are drawn as breaks, never interpolated. */
export function WattChart({ series, tag, labels }: { series: WattSeries; tag: string; labels: AreaLabels }) {
  const [hover, setHover] = useState<number | null>(null);
  const { points, from, to, bucketMs } = series;
  const W = 640, H = 220, PL = 44, PR = 12, PT = 12, PB = 26;
  const geo = useMemo(() => {
    const maxW = Math.max(5, ...points.map((p) => p.max));
    const top = Math.ceil((maxW * 1.12) / 5) * 5;
    const x = (t: number) => PL + ((W - PL - PR) * (t - from)) / Math.max(1, to - from);
    const y = (w: number) => PT + (1 - w / top) * (H - PT - PB);
    const gapMs = Math.max(bucketMs * 2.5, 3 * 60 * 1000);
    const runs: Run[] = [];
    let cur: Run | null = null;
    let prev: { t: number; w: number; measured: boolean } | null = null;
    for (const p of points) {
      const broken = !prev || p.t - prev.t > gapMs;
      if (broken || !cur || cur.measured !== p.measured) {
        cur = { measured: p.measured, pts: broken || !prev ? [] : [{ t: prev.t, w: prev.w }] };
        runs.push(cur);
      }
      cur.pts.push({ t: p.t, w: p.w });
      prev = p;
    }
    return { top, x, y, runs };
  }, [points, from, to, bucketMs]);

  const fmtTime = (t: number, long = false) =>
    new Intl.DateTimeFormat(tag, long
      ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }
      : to - from > 36 * 3600 * 1000
        ? { day: 'numeric', month: 'short', timeZone: TZ }
        : { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(t);
  const nf = (v: number) => new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }).format(v);

  if (points.length === 0) return <p className="py-10 text-center text-sm text-fg-muted">{labels.empty}</p>;

  const yTicks = [0, geo.top / 2, geo.top];
  const xTicks = [0, 1, 2, 3, 4].map((i) => from + ((to - from) * i) / 4);
  const hp = hover !== null ? points[hover] : null;

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    const t = from + ((vx - PL) / (W - PL - PR)) * (to - from);
    let best = 0, bd = Infinity;
    points.forEach((p, i) => {
      const d = Math.abs(p.t - t);
      if (d < bd) { bd = d; best = i; }
    });
    setHover(best);
  };

  return (
    <div>
      <div className="min-h-6 text-xs text-fg-muted" aria-live="polite">
        {hp ? (
          <span>
            <b className="text-fg">{nf(hp.w)} W</b> · {fmtTime(hp.t, true)} · {hp.measured ? labels.measured : labels.estimated}
          </span>
        ) : null}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-pan-y"
        role="img"
        aria-label={labels.aria}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={geo.y(v)} y2={geo.y(v)} className="stroke-line" strokeWidth="1" />
            <text x={PL - 6} y={geo.y(v) + 4} textAnchor="end" fontSize="11" className="fill-fg-muted">{nf(v)}</text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text key={i} x={geo.x(t)} y={H - 6} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} fontSize="11" className="fill-fg-muted">
            {fmtTime(t)}
          </text>
        ))}
        {geo.runs.map((r, i) => {
          if (r.pts.length === 0) return null;
          const line = r.pts.map((p, j) => `${j === 0 ? 'M' : 'L'}${geo.x(p.t).toFixed(1)},${geo.y(p.w).toFixed(1)}`).join(' ');
          const last = r.pts[r.pts.length - 1]!, first = r.pts[0]!;
          const area = `${line} L${geo.x(last.t).toFixed(1)},${geo.y(0)} L${geo.x(first.t).toFixed(1)},${geo.y(0)} Z`;
          return (
            <g key={i}>
              <path d={area} className={r.measured ? 'fill-emerald-600/15' : 'fill-sky-600/12'} />
              <path
                d={line}
                fill="none"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={r.measured ? undefined : '5 3'}
                className={r.measured ? 'stroke-emerald-600' : 'stroke-sky-600'}
              />
              {r.pts.length === 1 && <circle cx={geo.x(first.t)} cy={geo.y(first.w)} r="2.5" className={r.measured ? 'fill-emerald-600' : 'fill-sky-600'} />}
            </g>
          );
        })}
        {hp && (
          <g>
            <line x1={geo.x(hp.t)} x2={geo.x(hp.t)} y1={PT} y2={H - PB} className="stroke-line-strong" strokeWidth="1" />
            <circle cx={geo.x(hp.t)} cy={geo.y(hp.w)} r="4" className="fill-surface stroke-fg" strokeWidth="2" />
          </g>
        )}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <Legend cls="bg-emerald-600" text={labels.measured} />
        <Legend cls="bg-sky-600" text={labels.estimated} />
        <span>{labels.gap}</span>
      </div>
    </div>
  );
}

function Legend({ cls, text }: { cls: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`inline-block size-2.5 rounded-sm ${cls}`} aria-hidden="true" />
      {text}
    </span>
  );
}

export interface BarLabels {
  measured: string;
  estimated: string;
  cost: string;
  kwh: string;
  aria: string;
  empty: string;
  gapH: string;
}

/** kWh bars (green = measured part, blue = estimated part) with the Rp cost as a line on the right axis. */
export function TimelineChart({
  rows, tag, labels, fmtMoney, onSelect, selected,
}: {
  rows: TimelineRow[];
  tag: string;
  labels: BarLabels;
  fmtMoney: (v: number) => string;
  onSelect: (i: number | null) => void;
  selected: number | null;
}) {
  const W = 640, H = 240, PL = 44, PR = 56, PT = 12, PB = 26;
  const maxK = Math.max(0.001, ...rows.map((r) => r.kwh));
  const maxC = Math.max(1, ...rows.map((r) => r.cost));
  const topK = niceTop(maxK);
  const topC = niceTop(maxC);
  const n = rows.length;
  const slot = (W - PL - PR) / Math.max(1, n);
  const bw = Math.max(2, Math.min(36, slot * 0.66));
  const cx = (i: number) => PL + slot * (i + 0.5);
  const yK = (v: number) => PT + (1 - v / topK) * (H - PT - PB);
  const yC = (v: number) => PT + (1 - v / topC) * (H - PT - PB);
  const nfK = (v: number) => new Intl.NumberFormat(tag, { maximumFractionDigits: v < 1 ? 2 : 1 }).format(v);
  const compact = (v: number) => new Intl.NumberFormat(tag, { notation: 'compact', maximumFractionDigits: 1 }).format(v);
  const hasAny = rows.some((r) => r.kwh > 0);
  if (!hasAny) return <p className="py-10 text-center text-sm text-fg-muted">{labels.empty}</p>;

  const pts = rows.filter((r) => !r.future).map((r) => `${cx(rows.indexOf(r)).toFixed(1)},${yC(r.cost).toFixed(1)}`);
  const sel = selected !== null ? rows[selected] : null;
  const every = n > 20 ? 5 : n > 12 ? 2 : 1;

  return (
    <div>
      <div className="min-h-6 text-xs text-fg-muted" aria-live="polite">
        {sel ? (
          <span>
            <b className="text-fg">{sel.key}</b> · {nfK(sel.kwh)} kWh · {fmtMoney(sel.cost)}
            {sel.gap_h >= 0.1 ? ` · ${labels.gapH.replace('{h}', nfK(sel.gap_h))}` : ''}
            {sel.kwh > 0 ? ` · ${labels.measured} ${nfK(sel.measured_kwh)} kWh` : ''}
          </span>
        ) : null}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={labels.aria} onPointerLeave={() => onSelect(null)}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PL} x2={W - PR} y1={yK(topK * f)} y2={yK(topK * f)} className="stroke-line" strokeWidth="1" />
            <text x={PL - 6} y={yK(topK * f) + 4} textAnchor="end" fontSize="11" className="fill-fg-muted">{nfK(topK * f)}</text>
            <text x={W - PR + 6} y={yC(topC * f) + 4} fontSize="11" className="fill-fg-muted">{compact(topC * f)}</text>
          </g>
        ))}
        <text x={PL - 6} y={8} textAnchor="end" fontSize="10" className="fill-fg-muted">kWh</text>
        <text x={W - PR + 6} y={8} fontSize="10" className="fill-fg-muted">Rp</text>
        {rows.map((r, i) => {
          const hM = (r.measured_kwh / topK) * (H - PT - PB);
          const hT = (r.kwh / topK) * (H - PT - PB);
          const base = H - PB;
          return (
            <g key={r.key} onPointerEnter={() => onSelect(i)} onPointerDown={() => onSelect(i)} className={r.future ? 'opacity-40' : undefined}>
              <rect x={cx(i) - slot / 2} y={PT} width={slot} height={H - PT - PB} fill="transparent" />
              {r.kwh > 0 && <rect x={cx(i) - bw / 2} y={base - hT} width={bw} height={Math.max(0, hT - hM)} rx="2" className="fill-sky-500/70" />}
              {r.measured_kwh > 0 && <rect x={cx(i) - bw / 2} y={base - hM} width={bw} height={hM} rx="2" className="fill-emerald-600" />}
              {selected === i && <rect x={cx(i) - slot / 2} y={PT} width={slot} height={H - PT - PB} className="fill-fg/5" />}
              {i % every === 0 && (
                <text x={cx(i)} y={H - 8} textAnchor="middle" fontSize="11" className="fill-fg-muted">{r.label}</text>
              )}
            </g>
          );
        })}
        {pts.length > 1 && <polyline points={pts.join(' ')} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-amber-600" />}
        {rows.map((r, i) => (r.future ? null : <circle key={r.key} cx={cx(i)} cy={yC(r.cost)} r={n > 20 ? 1.5 : 2.5} className="fill-amber-600" />))}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <Legend cls="bg-emerald-600" text={`${labels.kwh}: ${labels.measured}`} />
        <Legend cls="bg-sky-500" text={`${labels.kwh}: ${labels.estimated}`} />
        <Legend cls="bg-amber-600" text={labels.cost} />
      </div>
    </div>
  );
}

function niceTop(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10;
  return nice * p;
}

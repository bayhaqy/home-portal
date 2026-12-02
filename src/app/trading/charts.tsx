import type { EquitySeries } from "@/lib/trading";
import type { TFn } from "@/lib/i18n/core";

function fmtUsd(v: number): string {
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtNum(v: number, digits: number): string {
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function EquityChart({ series, t }: { series: EquitySeries | null; t: TFn }) {
  if (!series || series.points.length === 0) {
    return <p className="mt-4 text-sm text-neutral-500">{t('trading.chart.empty_ledger')}</p>;
  }
  const pts = series.points;
  const W = 640;
  const H = 240;
  const PL = 58;
  const PR = 16;
  const PT = 16;
  const PB = 28;
  const values = pts.map((p) => p.equity);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.12 || 1;
  min -= pad;
  max += pad;
  const x = (i: number) => PL + ((W - PL - PR) * i) / Math.max(1, pts.length - 1);
  const y = (v: number) => PT + ((max - v) / (max - min)) * (H - PT - PB);
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.equity).toFixed(1)}`).join(" ");
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${H - PB} L${x(0).toFixed(1)},${H - PB} Z`;
  const up = (series.change ?? 0) >= 0;
  const stroke = up ? "#047857" : "#b91c1c";
  const fill = up ? "rgba(4, 120, 87, 0.12)" : "rgba(185, 28, 28, 0.10)";
  const mid = (min + max) / 2;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const shortDate = (d: string) => d.slice(5);
  return (
    <div>
      <div className="mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="text-2xl font-bold text-neutral-900">{fmtUsd(last.equity)}</span>
        <span className={up ? "font-semibold text-emerald-700" : "font-semibold text-brand-700"}>
          {up ? "+" : ""}{fmtUsd(series.change ?? 0)} ({up ? "+" : ""}{fmtNum(series.changePct ?? 0, 2)}%)
        </span>
        <span className="text-neutral-500">{series.periodLabel}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full" role="img" aria-label={t('trading.chart.aria_equity', { period: series.periodLabel })}>
        {[min, mid, max].map((v) => (
          <g key={v}>
            <line x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} stroke="#e5e5e5" strokeWidth="1" />
            <text x={PL - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#737373">{fmtUsd(v)}</text>
          </g>
        ))}
        <path d={area} fill={fill} />
        <path d={line} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((p, i) => (
          <circle key={`${p.date}-${i}`} cx={x(i)} cy={y(p.equity)} r={i === pts.length - 1 ? 4.5 : 2.5} fill={stroke} stroke="#ffffff" strokeWidth="1.5" />
        ))}
        <text x={x(0)} y={H - 8} textAnchor="middle" fontSize="11" fill="#737373">{shortDate(first.date)}</text>
        <text x={x(pts.length - 1)} y={H - 8} textAnchor="middle" fontSize="11" fill="#737373">{shortDate(last.date)}</text>
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs text-neutral-500">
        <span>{t('trading.chart.lowest')} <strong className="text-neutral-700">{fmtUsd(Math.min(...values))}</strong></span>
        <span>{t('trading.chart.highest')} <strong className="text-neutral-700">{fmtUsd(Math.max(...values))}</strong></span>
        <span>{t('trading.chart.points', { points: pts.length, trades: series.tradeCount })}</span>
      </div>
    </div>
  );
}

export function FearGreedGauge({ value, t }: { value: number | null; t: TFn }) {
  if (value === null) {
    return <p className="mt-4 text-sm text-neutral-500">{t('trading.chart.fg_none')}</p>;
  }
  const v = Math.max(0, Math.min(100, value));
  const cx = 110;
  const cy = 100;
  const r = 84;
  const ang = (val: number) => Math.PI * (1 - val / 100);
  const px = (val: number, rad: number) => cx + rad * Math.cos(ang(val));
  const py = (val: number, rad: number) => cy - rad * Math.sin(ang(val));
  const arc = (from: number, to: number, rad: number) => `M${px(from, rad).toFixed(1)},${py(from, rad).toFixed(1)} A${rad},${rad} 0 0 1 ${px(to, rad).toFixed(1)},${py(to, rad).toFixed(1)}`;
  const label = v < 25 ? t('trading.fg.extreme_fear') : v < 45 ? t('trading.fg.fear') : v < 55 ? t('trading.fg.neutral') : v < 75 ? t('trading.fg.greed') : t('trading.fg.extreme_greed');
  const color = v < 25 ? "#b91c1c" : v < 45 ? "#ea580c" : v < 55 ? "#ca8a04" : v < 75 ? "#65a30d" : "#047857";
  const segs: Array<[number, number, string]> = [[0, 25, "#dc2626"], [25, 45, "#ea580c"], [45, 55, "#eab308"], [55, 75, "#84cc16"], [75, 100, "#059669"]];
  return (
    <div className="mt-2 flex flex-col items-center">
      <svg viewBox="0 0 220 140" className="w-full max-w-[260px]" role="img" aria-label={t('trading.chart.fg_aria', { value: v })}>
        {segs.map(([from, to, col]) => (
          <path key={from} d={arc(from, to, r)} fill="none" stroke={col} strokeWidth="16" />
        ))}
        <line x1={cx} y1={cy} x2={px(v, r - 16)} y2={py(v, r - 16)} stroke="#171717" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx={cx} cy={cy} r="6" fill="#171717" />
        <text x="16" y="118" fontSize="10" fill="#737373">0</text>
        <text x="204" y="118" fontSize="10" fill="#737373">100</text>
        <text x={cx} y={cy + 34} textAnchor="middle" fontSize="24" fontWeight="700" fill="#171717">{v}</text>
      </svg>
      <p className="text-lg font-bold" style={{ color }}>{label}</p>
      <p className="text-xs text-neutral-500">{t('trading.chart.fg_scale')}</p>
    </div>
  );
}

export function PriceLadder({ entry, stopLoss, takeProfit1, takeProfit2, live, qty, t }: { entry: number; stopLoss: number; takeProfit1: number; takeProfit2: number; live: number | null; qty: number | null; t: TFn }) {
  const hi = Math.max(stopLoss, entry, takeProfit1, takeProfit2);
  const lo = Math.min(stopLoss, entry, takeProfit1, takeProfit2);
  const span = hi - lo || 1;
  const pad = span * 0.2;
  const top = hi + pad;
  const bottom = lo - pad;
  const pct = (price: number) => ((top - price) / (top - bottom)) * 100;
  const ref = live ?? entry;
  const unreal = live !== null && qty !== null ? (live - entry) * qty : null;
  const levels = [
    { label: "TP2", price: takeProfit2, chip: "bg-emerald-100 text-emerald-800" },
    { label: "TP1", price: takeProfit1, chip: "bg-emerald-100 text-emerald-800" },
    { label: "Entry", price: entry, chip: "bg-neutral-900 text-white" },
    { label: "SL", price: stopLoss, chip: "bg-red-100 text-brand-700" },
  ];
  const dist = (price: number) => `${price >= ref ? "+" : ""}${(((price - ref) / ref) * 100).toFixed(2)}%`;
  return (
    <div>
      <div className="relative h-64 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50">
        <div className="absolute inset-x-0 bg-emerald-100/50" style={{ top: `${pct(takeProfit2)}%`, height: `${pct(entry) - pct(takeProfit2)}%` }} />
        <div className="absolute inset-x-0 bg-red-100/60" style={{ top: `${pct(entry)}%`, height: `${pct(stopLoss) - pct(entry)}%` }} />
        {levels.map((lv) => (
          <div key={lv.label} className="absolute inset-x-0 flex items-center gap-2 px-3" style={{ top: `${pct(lv.price)}%`, transform: "translateY(-50%)" }}>
            <span className={`rounded px-2 py-0.5 text-xs font-bold ${lv.chip}`}>{lv.label}</span>
            <span className="h-px flex-1 bg-neutral-400/70" />
            <span className="text-sm font-semibold text-neutral-900">{fmtNum(lv.price, 2)}</span>
            <span className="w-16 text-right text-xs text-neutral-500">{dist(lv.price)}</span>
          </div>
        ))}
        {live !== null ? (
          <div className="absolute inset-x-0 flex items-center gap-2 px-3" style={{ top: `${pct(ref)}%`, transform: "translateY(-50%)" }}>
            <span className="rounded bg-neutral-900 px-2 py-0.5 text-xs font-bold text-white">{t('trading.chart.live_price')}</span>
            <span className="h-px flex-1 border-t border-dashed border-neutral-900" />
            <span className="text-sm font-bold text-neutral-900">{fmtNum(ref, 2)}</span>
          </div>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-500">
        <span>{t('trading.chart.dist_tp1')} <strong className="text-emerald-700">{dist(takeProfit1)}</strong></span>
        <span>{t('trading.chart.dist_sl')} <strong className="text-brand-700">{dist(stopLoss)}</strong></span>
        {unreal !== null ? (
          <span>{t('trading.chart.unrealized')} <strong className={unreal >= 0 ? "text-emerald-700" : "text-brand-700"}>{unreal >= 0 ? "+" : ""}{fmtUsd(unreal)}</strong></span>
        ) : (
          <span>{t('trading.chart.no_live')}</span>
        )}
      </div>
    </div>
  );
}

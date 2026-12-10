import type { TFn } from '@/lib/i18n/core';
import { num } from '@/lib/trading/num';

/** Shared server-side helpers for the Trading route pages. */

export const yn = (t: TFn, v: boolean) => (v ? t('trading.yes') : t('trading.no'));

export function fmtUsd(v: number | null | undefined, decimals = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}
export function fmtIdr(v: number | null | undefined, rate: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(v) || !rate) return 'Rp–';
  return `${v < 0 ? '-' : ''}Rp${Math.abs(Math.round(v * rate)).toLocaleString('id-ID')}`;
}
export function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const decimals = v >= 100 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}
export function fmtSignedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}%`;
}
export function shortSymbol(symbol: string): string {
  return symbol.replace(/_USDT$/, '');
}
export function fgLabel(t: TFn, value: number): string {
  if (value < 25) return t('trading.fg.extreme_fear');
  if (value < 45) return t('trading.fg.fear');
  if (value < 55) return t('trading.fg.neutral');
  if (value < 75) return t('trading.fg.greed');
  return t('trading.fg.extreme_greed');
}
export function resolveFearGreed(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const n = num(o.value ?? o.index ?? o.score);
    if (n !== null) return n;
  }
  return null;
}

export function Section({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <h2 className="card-title">{title}</h2>
      {desc ? <p className="mt-1 text-sm text-neutral-400">{desc}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'green' | 'red' | 'amber' | 'slate';
}) {
  const toneClass =
    tone === 'green'
      ? 'text-emerald-700'
      : tone === 'red'
        ? 'text-brand-700'
        : tone === 'amber'
          ? 'text-amber-700'
          : 'text-ink-950';
  return (
    <div className="card">
      <div className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{label}</div>
      <div className={`mt-2 text-2xl font-semibold tabular-nums ${toneClass}`}>{value}</div>
      {sub ? <div className="mt-1 text-sm text-neutral-600">{sub}</div> : null}
    </div>
  );
}

export function RiskItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
      <div className="text-xs text-neutral-600">{label}</div>
      <div className="text-sm font-semibold">{value}</div>
    </div>
  );
}

export function riskText(t: TFn, limits: Record<string, unknown> | undefined, key: string, fallback: string): string {
  if (!limits) return fallback;
  const v = limits[key];
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'boolean') return yn(t, v);
  return fallback;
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

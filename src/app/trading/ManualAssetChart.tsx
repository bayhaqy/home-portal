'use client';

// Chart panel for a NON-managed (manual/dust) asset on the Posisi tab (Stage 4).
// Reuses the Stage 3 PriceChart but draws NO Entry/SL/TP price lines and no
// Catatan analis — manual assets are not managed by the bot. Shows the price
// source label (bot snapshot vs live price).
import { useT } from '@/lib/i18n/client';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { computeIndicators } from '@/lib/trading/indicators';
import type { Candle } from './PriceChart';

const PriceChart = dynamic(() => import('./PriceChart'), { ssr: false });

const TIMEFRAMES = ['5m', '15m', '1h', '4h', '1d', '1w'] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

function fmtUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtQtyFull(v: number): string {
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 8 });
}
function fmtIdrFull(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'Rp-';
  return 'Rp' + Math.round(v).toLocaleString('id-ID');
}
function fmtQty(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const frac = a >= 1000 ? 0 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: frac });
}

export default function ManualAssetChart({
  asset,
  symbol,
  qty,
  livePrice,
  snapshotPrice,
  valueUsdt,
  free,
  locked,
  valueIdr,
  classification,
  minNotional,
}: {
  asset: string;
  symbol: string;
  qty: number;
  livePrice: number | null;
  snapshotPrice: number | null;
  valueUsdt: number | null;
  free?: number;
  locked?: number;
  valueIdr?: number | null;
  classification?: string;
  minNotional?: number | null;
}) {
  const t = useT();
  const [tf, setTf] = useState<Timeframe>('1h');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loading, setLoading] = useState(true);

  const loadKey = `${symbol}|${tf}`;
  const [prevLoadKey, setPrevLoadKey] = useState(loadKey);
  if (loadKey !== prevLoadKey) { setPrevLoadKey(loadKey); setLoading(true); }
  useEffect(() => {
    let alive = true;
    fetch(`/api/trading/klines?symbol=${encodeURIComponent(symbol)}&tf=${tf}&limit=500`, { cache: 'no-store' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((json) => { if (alive) setCandles(Array.isArray((json as { candles: Candle[] }).candles) ? (json as { candles: Candle[] }).candles : []); })
      .catch(() => { if (alive) setCandles([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [symbol, tf]);

  const ind = useMemo(() => computeIndicators(candles.map((c) => c.c), 0), [candles]);

  // Bot snapshot price wins when present; otherwise use the live price.
  const usingLive = snapshotPrice === null && livePrice !== null;
  const shownPrice = snapshotPrice ?? livePrice;

  return (
    <section className="rounded-2xl bg-white p-4 shadow">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-neutral-900">{asset}</h3>
            <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
              {classification === 'dust' ? t('trading.holdings.dust_note', { min: minNotional ?? 5 }) : 'Manual · tidak dikelola bot'}
            </span>
          </div>
          <p className="mt-1 text-xs text-neutral-600">
            {fmtQty(qty)} {asset} · {t('trading.holdings.worth', { value: fmtUsd(valueUsdt) })}
            {shownPrice !== null ? t('trading.ta.at_price', { price: fmtUsd(shownPrice) }) : ''}
            <span className="ml-1 text-neutral-500">({usingLive ? t('trading.holdings.price_live') : t('trading.holdings.price_snapshot')})</span>
          </p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.qty')}</div><div className="text-sm font-semibold text-neutral-900">{fmtQtyFull(qty)} {asset}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.free')}</div><div className="text-sm font-semibold text-neutral-900">{fmtQtyFull(free ?? qty)} {asset}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">Terkunci</div><div className="text-sm font-semibold text-neutral-900">{fmtQtyFull(locked ?? 0)} {asset}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.price')}</div><div className="text-sm font-semibold text-neutral-900">{fmtUsd(shownPrice)}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.value_usd')}</div><div className="text-sm font-semibold text-neutral-900">{fmtUsd(valueUsdt)}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.value_idr')}</div><div className="text-sm font-semibold text-neutral-900">{fmtIdrFull(valueIdr)}</div></div>
        <div className="rounded-lg bg-neutral-50 px-3 py-2 sm:col-span-2"><div className="text-[11px] uppercase tracking-wide text-neutral-500">{t('trading.holdings.classification')}</div><div className="text-sm font-semibold text-neutral-900">{classification === 'dust' ? t('trading.holdings.dust_note', { min: minNotional ?? 5 }) : 'manual'}</div></div>
      </div>
        </div>
        <div className="flex flex-wrap gap-1 rounded-lg border border-neutral-200 p-1" role="group" aria-label={t('trading.pos.tf_aria')}>
          {TIMEFRAMES.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setTf(v)}
              aria-pressed={tf === v}
              className={`min-h-9 min-w-9 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                tf === v ? 'bg-sky-700 text-white' : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3">
        {candles.length > 0 ? (
          <PriceChart candles={candles} ind={ind} symbol={symbol} legend={`${tf} · Market data`} height={420} />
        ) : (
          <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-600">
            {loading ? t('trading.holdings.loading_candles') : t('trading.holdings.no_candle_data', { symbol })}</p>
        )}
      </div>
      <p className="mt-2 text-[11px] italic text-neutral-500">
        Tidak dikelola bot — tanpa SL/TP maupun Catatan analis.
      </p>
    </section>
  );
}

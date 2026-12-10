'use client';

// Exchange-balance card for the Positions tab. Lists every asset with a
// balance, classified (cash / managed / managed_mismatch / manual / dust), valued
// in USDT and Rp, with the bot-managed chips highlighted. Refreshes on the 15 s
// shared freshness poll (account_snapshot.json mtime drives the badge + refetch).
import type { MessageKey } from '@/lib/i18n/core';
import { useT } from '@/lib/i18n/client';
import { useMemo, useState } from 'react';
import { FreshnessBadge } from './Freshness';

export type HoldingClass = 'cash' | 'managed' | 'managed_mismatch' | 'manual' | 'dust';

export interface Holding {
  asset: string;
  symbol: string;
  qty: number;
  free: number;
  locked: number;
  priceUsdt: number | null;
  valueUsdt: number | null;
  valueIdr: number | null;
  minNotional: number | null;
  classification: HoldingClass;
  managedQty: number | null;
  qtyDiffPct: number | null;
}

export interface HoldingsResp {
  available: boolean;
  reason?: string;
  generatedWib: string | null;
  snapshotMtimeMs: number | null;
  openPositionsMtimeMs: number | null;
  usdIdr: number | null;
  managedQtyBySymbol?: Record<string, number>;
  holdings: Holding[];
  summary: {
    totalUsdt: number;
    totalIdr: number | null;
    cashUsdt: number;
    managedUsdt: number;
    manualUsdt: number;
    dustUsdt: number;
    dustCount: number;
    cashCount: number;
    managedCount: number;
    mismatchCount: number;
    manualCount: number;
    counts: number;
  } | null;
}

const CLASS_META: Record<HoldingClass, { labelKey: MessageKey; cls: string }> = {
  cash: { labelKey: 'trading.holdings.cash', cls: 'bg-neutral-100 text-neutral-700' },
  managed: { labelKey: 'trading.holdings.bot_label', cls: 'bg-emerald-50 text-emerald-700' },
  managed_mismatch: { labelKey: 'trading.holdings.needs_action', cls: 'bg-amber-50 text-amber-800' },
  manual: { labelKey: 'trading.holdings.manual_note', cls: 'bg-sky-50 text-sky-800' },
  dust: { labelKey: 'trading.holdings.dust_label', cls: 'bg-neutral-100 text-neutral-600' },
};

function fmtUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtIdr(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return 'Rp–';
  return `${v < 0 ? '-' : ''}Rp${Math.abs(Math.round(v)).toLocaleString('id-ID')}`;
}
function fmtQty(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const frac = a >= 1000 ? 0 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: frac });
}
function fmtPrice(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const frac = a >= 1000 ? 2 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: frac });
}

export default function SaldoExchange({
  resp,
  snapshotMtimeMs,
  selectedSymbol,
  onSelect,
}: {
  resp: HoldingsResp | null;
  snapshotMtimeMs: number | null;
  selectedSymbol: string | null;
  onSelect: (symbol: string) => void;
}) {
  const t = useT();
  const [showDust, setShowDust] = useState(false);

  const snapMtime = snapshotMtimeMs;
  const [now] = useState(() => Date.now());
  const staleMs = snapMtime !== null ? now - snapMtime : null;
  const stale = staleMs !== null && staleMs > 10 * 60e3;

  const top = useMemo(
    () => (resp?.holdings ?? []).filter((h) => h.classification !== 'dust'),
    [resp],
  );
  const dust = useMemo(() => (resp?.holdings ?? []).filter((h) => h.classification === 'dust'), [resp]);
  const managed = useMemo(
    () => (resp?.holdings ?? []).filter((h) => h.classification === 'managed' || h.classification === 'managed_mismatch'),
    [resp],
  );

  return (
    <section className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="card-title">{t('trading.holdings.exchange_title')}</h2>
          <p className="text-xs text-neutral-600">
            {t('trading.holdings.all_balances')}{resp?.generatedWib ? ` · ${resp.generatedWib}` : ''}
            {resp?.usdIdr ? ` · USD/IDR Rp${Math.round(resp.usdIdr).toLocaleString('id-ID')}` : ''}
          </p>
        </div>
        <div className="text-right">
          <FreshnessBadge mtimeMs={snapMtime} label={t('trading.fresh.snapshot_updated')} />
          {stale && staleMs !== null ? (
            <span className="ml-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
              {t('trading.holdings.stale_mins', { mins: Math.round(staleMs / 60000) })}
            </span>
          ) : null}
        </div>
      </div>

      {resp && !resp.available && (
        <p className="mt-4 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-600">
          {t('trading.holdings.waiting_snapshot')}
        </p>
      )}

      {resp?.available && resp.summary && (
        <>
          {/* Managed selector chips — managed-only, with the n/3 caption */}
          <div className="mt-4">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-600">
              {t('trading.pos.managed_count', { count: managed.length })}
            </p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('trading.holdings.managed_aria')}>
              {managed.length === 0 && <span className="text-xs text-neutral-500">{t('trading.holdings.no_open_positions')}</span>}
              {managed.map((h) => {
                const active = h.symbol === selectedSymbol;
                return (
                  <button
                    key={h.symbol}
                    type="button"
                    onClick={() => onSelect(h.symbol)}
                    aria-pressed={active}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active ? 'bg-sky-700 text-white' : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                    }`}
                  >
                    {h.asset}
                    {h.classification === 'managed_mismatch' && (
                      <span className={`rounded px-1 text-[10px] font-bold ${active ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800'}`}>
                        !
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Classification table (desktop) */}
          <div className="mt-4 hidden overflow-x-auto rounded-xl border border-neutral-200 sm:block">
            <table className="table min-w-[44rem]">
              <thead>
                <tr className="border-b border-neutral-200 text-left text-[11px] uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Aset</th>
                  <th className="py-2 pr-3 text-right">Jumlah</th>
                  <th className="py-2 pr-3 text-right">{t('trading.holdings.price_usdt')}</th>
                  <th className="py-2 pr-3 text-right">Nilai USD</th>
                  <th className="py-2 pr-3 text-right">Nilai Rp</th>
                  <th className="py-2 pr-3">Klasifikasi</th>
                </tr>
              </thead>
              <tbody>
                {top.map((h) => {
                  const selectable = true;
                  const active = h.symbol === selectedSymbol;
                  const meta = CLASS_META[h.classification];
                  return (
                    <tr
                      key={h.symbol}
                      onClick={selectable ? () => onSelect(h.symbol) : undefined}
                      className={`border-b border-neutral-200 last:border-0 ${selectable ? 'cursor-pointer hover:bg-sky-50' : ''} ${active ? 'bg-sky-50' : ''}`}
                    >
                      <td className="py-2 pr-3 font-semibold text-neutral-900">{h.asset}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-neutral-700">{fmtQty(h.qty)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-neutral-700">{fmtPrice(h.priceUsdt)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums font-medium text-neutral-900">{fmtUsd(h.valueUsdt)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-neutral-600">{fmtIdr(h.valueIdr)}</td>
                      <td className="py-2 pr-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                          {t(meta.labelKey)}
                          {h.classification === 'managed_mismatch' && h.qtyDiffPct !== null ? ` (${h.qtyDiffPct.toFixed(1)}%)` : ''}
                        </span>
                        {h.classification === 'managed_mismatch' && h.managedQty !== null && (
                          <span className="ml-2 text-[11px] text-neutral-500">
                            bot {fmtQty(h.managedQty)} vs saldo {fmtQty(h.qty)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-neutral-200 bg-neutral-50 font-semibold text-neutral-900">
                  <td className="py-2 pr-3" colSpan={3}>
                    Total {resp.summary.counts - resp.summary.dustCount - resp.summary.cashCount} aset bernilai
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmtUsd(resp.summary.totalUsdt)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmtIdr(resp.summary.totalIdr)}</td>
                  <td className="py-2 pr-3 text-[11px] font-normal text-neutral-500">{t('trading.holdings.all_balances_short')}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Classification cards (mobile) */}
          <div className="mt-4 space-y-2 sm:hidden">
            {top.map((h) => {
              const selectable = true;
              const active = h.symbol === selectedSymbol;
              const meta = CLASS_META[h.classification];
              return (
                <button
                  key={h.symbol}
                  type="button"
                  onClick={selectable ? () => onSelect(h.symbol) : undefined}
                  className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left ${
                    active ? 'border-sky-300 bg-sky-50' : 'border-neutral-200 bg-white'
                  } ${selectable ? '' : 'cursor-default'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-neutral-900">{h.asset}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                      {t(meta.labelKey)}
                      {h.classification === 'managed_mismatch' && h.qtyDiffPct !== null ? ` (${h.qtyDiffPct.toFixed(1)}%)` : ''}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-neutral-600">
                    <span>
                      {fmtQty(h.qty)} · {fmtPrice(h.priceUsdt)}
                    </span>
                    <span className="font-medium text-neutral-900">
                      {fmtUsd(h.valueUsdt)} · {fmtIdr(h.valueIdr)}
                    </span>
                  </div>
                  {h.classification === 'managed_mismatch' && h.managedQty !== null && (
                    <span className="text-[11px] text-neutral-500">
                      bot {fmtQty(h.managedQty)} vs saldo {fmtQty(h.qty)}
                    </span>
                  )}
                </button>
              );
            })}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-sm font-semibold text-neutral-900">
              <span>
                Total {resp.summary.counts - resp.summary.dustCount - resp.summary.cashCount} aset bernilai
              </span>
              <span className="tabular-nums">{fmtUsd(resp.summary.totalUsdt)}</span>
            </div>
          </div>

          {/* Dust collapsed row (expandable) */}
          {resp.summary.dustCount > 0 && (
            <div className="mt-2 rounded-xl border border-neutral-200">
              <button
                type="button"
                onClick={() => setShowDust((v) => !v)}
                aria-expanded={showDust}
                className="flex min-h-9 w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs text-neutral-600 hover:bg-neutral-50"
              >
                <span>
                  <span className="font-medium text-neutral-700">{resp.summary.dustCount} aset debu</span> (di bawah min notional) · total {fmtUsd(resp.summary.dustUsdt)}
                </span>
                <span className="shrink-0 text-neutral-500">{showDust ? 'Sembunyikan ▲' : 'Tampilkan ▼'}</span>
              </button>
              {showDust && (
                <div className="flex flex-wrap gap-1.5 border-t border-neutral-200 p-3">
                  {dust.map((h) => (
                    <button
                      key={h.symbol}
                      type="button"
                      onClick={() => onSelect(h.symbol)}
                      className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] text-neutral-700 hover:bg-neutral-200"
                    >
                      {h.asset} <span className="tabular-nums text-neutral-500">{fmtUsd(h.valueUsdt)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Sub-totals */}
          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
            <div className="rounded-lg border border-neutral-200 px-2.5 py-2">
              <div className="text-neutral-600">Kas</div>
              <div className="font-semibold tabular-nums text-neutral-900">{fmtUsd(resp.summary.cashUsdt)}</div>
            </div>
            <div className="rounded-lg border border-neutral-200 px-2.5 py-2">
              <div className="text-neutral-600">{t('trading.holdings.managed_section')}</div>
              <div className="font-semibold tabular-nums text-emerald-700">{fmtUsd(resp.summary.managedUsdt)}</div>
            </div>
            <div className="rounded-lg border border-neutral-200 px-2.5 py-2">
              <div className="text-neutral-600">Manual</div>
              <div className="font-semibold tabular-nums text-sky-800">{fmtUsd(resp.summary.manualUsdt)}</div>
            </div>
            <div className="rounded-lg border border-neutral-200 px-2.5 py-2">
              <div className="text-neutral-600">Debu</div>
              <div className="font-semibold tabular-nums text-neutral-700">{fmtUsd(resp.summary.dustUsdt)}</div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

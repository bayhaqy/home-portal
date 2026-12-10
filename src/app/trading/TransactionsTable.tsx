
  'use client';

import { useT } from '@/lib/i18n/client';
import type { MessageKey, TFn } from '@/lib/i18n/core';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Riwayat (transaction history) view backed by /api/trading/transactions.
 * DB-backed, filterable, paginated. Newly-appeared rows (id not seen in the
 * previous fetch of the same filter) get a temporary highlight.
 *
 * Light-theme card on the white page: use neutral-* text/borders, NEVER
 * dark-theme classes (text-neutral-100/300 on white are invisible).
 */

interface TxRow {
  id: number;
  ts_ms: number;
  ts_wib: string;
  symbol: string | null;
  side: string | null;
  type: string;
  qty: number | null;
  price: number | null;
  fee: number | null;
  pnl_usd: number | null;
  pnl_idr: number | null;
  source: string;
  order_id: string | null;
  trade_id: string | null;
  label?: string | null;
}

interface Summary {
  count: number;
  pnlUsd: number;
  pnlIdr: number | null;
  winRate: number | null;
  fees: number | null;
}

interface TxResp {
  rows: TxRow[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  symbols: string[];
  types: string[];
  summary: Summary;
  usdIdr: { rate: number | null; source: string; fetchedAt: string; stale: boolean } | null;
  sources: string[];
}

const PRESETS: { id: string; labelKey: MessageKey }[] = [
  { id: 'today', labelKey: 'trading.tx.range_today' },
  { id: '7d', labelKey: 'trading.tx.range_7d' },
  { id: '30d', labelKey: 'trading.tx.range_30d' },
  { id: '90d', labelKey: 'trading.tx.range_90d' },
  { id: 'all', labelKey: 'trading.tx.range_all' },
] as const;

const TYPE_LABEL: Record<string, MessageKey> = { entry: 'trading.tx.type_entry', tp1: 'trading.tx.type_tp1', tp2: 'trading.tx.type_tp2', sl: 'trading.tx.type_sl', be: 'trading.tx.type_be', dust_writeoff: 'trading.tx.type_dust', deposit: 'trading.tx.type_deposit', withdrawal: 'trading.tx.type_withdrawal', conversion: 'trading.tx.type_conversion', manual_trade: 'trading.tx.type_manual' };

const SOURCE_LABEL: Record<string, MessageKey> = { ledger: 'trading.tx.source_bot', exchange: 'trading.tx.source_exchange' };

// Badge styling per raw_json label. 'bot' = exchange fill tied to a ledger
  // Bot fills (ledger exits) vs manual exchange activity.
const LABEL_STYLE: Record<string, string> = {
  bot: 'bg-sky-100 text-sky-800',
};

function fmtUsd(v: number | null, d = 2): string {
  if (v === null || !Number.isFinite(v)) return '\u2014';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
function fmtIdr(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return 'Rp\u2013';
  return `${v < 0 ? '-' : ''}Rp${Math.abs(Math.round(v)).toLocaleString('id-ID')}`;
}
function fmtPrice(v: number | null): string {
  if (v === null || !Number.isFinite(v) || v === 0) return '\u2014';
  const d = v >= 100 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function fmtQty(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '\u2014';
  return v.toLocaleString('en-US', { maximumFractionDigits: 8 });
}
function shortSymbol(s: string | null): string {
  return (s ?? '\u2014').replace(/_USDT$/, '');
}

export default function TransactionsTable({ refreshRev = 0 }: { refreshRev?: number }) {
  const t = useT();
  const [preset, setPreset] = useState<string>('30d');
  const [symbol, setSymbol] = useState('ALL');
  const [type, setType] = useState('all');
  const [result, setResult] = useState('all');
  const [q, setQ] = useState('');
  const [qDebounced, setQDebounced] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<TxResp | null>(null);
  const [err, setErr] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retryKey, setRetryKey] = useState(0);
  const [highlight, setHighlight] = useState<Set<number>>(new Set());
  const seenIds = useRef<Set<number>>(new Set());

  useEffect(() => {
    const id = setTimeout(() => setQDebounced(q.trim()), 350);
    return () => clearTimeout(id);
  }, [q]);

  const filterKey = [preset, symbol, type, result, qDebounced].join('|');
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (filterKey !== prevFilterKey) { setPrevFilterKey(filterKey); setPage(1); }
  useEffect(() => { seenIds.current = new Set(); }, [filterKey]);
  const loadKey = `${filterKey}|${page}|${refreshRev}|${retryKey}`;
  const [prevLoadKey, setPrevLoadKey] = useState(loadKey);
  if (loadKey !== prevLoadKey) { setPrevLoadKey(loadKey); setLoading(true); }

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams({
      preset, symbol, type, result, q: qDebounced, page: String(page),
    });
    fetch(`/api/trading/transactions?${params.toString()}`, { cache: 'no-store' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((json) => {
        if (!alive) return;
        const data = json as TxResp;
        const fresh = data.rows.filter((r) => !seenIds.current.has(r.id));
        if (page === 1) {
          if (seenIds.current.size > 0 && fresh.length > 0) {
            setHighlight(new Set(fresh.map((r) => r.id)));
            setTimeout(() => setHighlight(new Set()), 4000);
          }
          data.rows.forEach((r) => seenIds.current.add(r.id));
          if (seenIds.current.size > 500) seenIds.current = new Set(data.rows.map((r) => r.id));
        }
        setData(data);
        setErr(false);
      })
      .catch(() => { if (alive) setErr(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [preset, symbol, type, result, qDebounced, page, refreshRev, retryKey]);

  const summary = data?.summary;
  const sourceLabel = useMemo(() => {
    const s = data?.sources ?? [];
    if (s.includes('exchange')) return t('trading.tx.source_exchange');
    return t('trading.tx.source_bot');
  }, [data, t]);

  // Green ONLY for a real profit, red for loss, neutral for null OR exactly zero.
  const plTone = (p: number | null) =>
    p === null || p === 0 ? 'text-neutral-600' : p < 0 ? 'text-red-700' : 'text-emerald-700';

  // A "manual_trade" exchange row tied to a ledger bot exit is a bot fill,
  // not a manual one — show its exit type instead of the word "Manual".
  const typeLabel = (r: TxRow, t: TFn): string => {
    if (r.label === 'bot' && r.type === 'manual_trade') return 'Bot';
    const k = TYPE_LABEL[r.type]; return k ? t(k) : r.type;
  };
  const badge = (label: string) => (
    <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold ${LABEL_STYLE[label] ?? 'bg-neutral-100 text-neutral-700'}`}>
      {label}
    </span>
  );

  return (
    <div>
      {/* Preset chips */}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Rentang waktu">
        {PRESETS.map((p) => {
          const active = preset === p.id;
          return (
            <button key={p.id} type="button" aria-pressed={active} onClick={() => setPreset(p.id)}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                active ? 'border-sky-600 bg-sky-600 text-white' : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100'
              }`}>
              {t(p.labelKey)}
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Simbol
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)}
            className="rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900">
            <option value="ALL">{t('trading.tx.range_all')}</option>
            {(data?.symbols ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Tipe
          <select value={type} onChange={(e) => setType(e.target.value)}
            className="rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900">
            <option value="all">{t('trading.tx.range_all')}</option>
            {(data?.types ?? []).map((ty) => <option key={ty} value={ty}>{TYPE_LABEL[ty] ? t(TYPE_LABEL[ty]) : ty}</option>)}
          </select>
        </label>
        <div className="flex flex-col gap-1 text-xs font-medium text-neutral-600">
          Hasil
          <div className="flex overflow-hidden rounded-lg border border-neutral-300">
            {[{ id: 'all', labelKey: 'trading.tx.range_all' }, { id: 'profit', label: 'Profit' }, { id: 'loss', label: 'Loss' }].map((r) => (
              <button key={r.id} type="button" aria-pressed={result === r.id} onClick={() => setResult(r.id)}
                className={`px-3 py-1.5 text-sm font-medium ${result === r.id ? 'bg-sky-600 text-white' : 'bg-white text-neutral-700 hover:bg-neutral-100'}`}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <label className="flex flex-1 flex-col gap-1 text-xs font-medium text-neutral-600">
          Cari
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="simbol / tipe / isi"
            className="min-w-[10rem] rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900 placeholder:text-neutral-400" />
        </label>
      </div>

      {/* Summary bar */}
      {summary && (
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm">
          <span className="text-neutral-600">Jumlah <strong className="text-neutral-900 tabular-nums">{summary.count}</strong></span>
          <span className="text-neutral-600">P&amp;L terealisasi <strong className={`tabular-nums ${plTone(summary.pnlUsd)}`}>{fmtUsd(summary.pnlUsd)} ({fmtIdr(summary.pnlIdr)})</strong></span>
          <span className="text-neutral-600">Win rate <strong className="text-neutral-900 tabular-nums">{summary.winRate === null ? '\u2014' : `${(summary.winRate * 100).toFixed(1)}%`}</strong></span>
          <span className="text-neutral-600">Total fee <strong className="text-neutral-900 tabular-nums">{summary.fees === null ? '\u2014' : fmtUsd(summary.fees)}</strong></span>
          <span className="ml-auto text-xs text-neutral-600">{sourceLabel}</span>
        </div>
      )}

      {data && !(data.sources ?? []).includes('exchange') && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Transaksi bursa di luar ledger bot  akan muncul setelah
          sinkronisasi bursa selesai.
        </p>
      )}

      {err && (
        <div className="mt-3 flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          <span>{t('trading.tx.load_error')}</span>
          <button type="button" onClick={() => setRetryKey((k) => k + 1)}
            className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100">{t('trading.tx.retry')}</button>
        </div>
      )}
      {!data && !err && <p className="mt-4 text-sm text-neutral-600">{t('trading.tx.loading')}</p>}
      {data && data.rows.length === 0 && <p className="mt-4 text-sm text-neutral-600">{t('trading.tx.empty')}</p>}

      {data && data.rows.length > 0 && (
        <>
          {/* Desktop table */}
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[42rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-300 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3 font-semibold">Waktu (WIB)</th>
                  <th className="py-2 pr-3 font-semibold">Simbol</th>
                  <th className="py-2 pr-3 font-semibold">Tipe</th>
                  <th className="py-2 pr-3 text-right font-semibold">Qty</th>
                  <th className="py-2 pr-3 text-right font-semibold">{t('trading.holdings.price')}</th>
                  <th className="py-2 pr-3 text-right font-semibold">P&amp;L</th>
                  <th className="py-2 font-semibold">{t('trading.tx.source')}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => {
                  const hl = highlight.has(r.id);
                  const zebra = i % 2 === 1 ? 'bg-neutral-50' : '';
                  return (
                    <tr key={r.id} className={`border-b border-neutral-200 last:border-0 ${hl ? 'bg-sky-100' : zebra}`}>
                      <td className="py-2 pr-3 text-neutral-700 tabular-nums">{r.ts_wib || '\u2014'}</td>
                      <td className="py-2 pr-3 font-semibold text-neutral-900">
                        {shortSymbol(r.symbol)}
                        {r.label ? badge(r.label) : null}
                      </td>
                      <td className="py-2 pr-3 text-neutral-700">{typeLabel(r, t)}</td>
                      <td className="py-2 pr-3 text-right text-neutral-700 tabular-nums">{fmtQty(r.qty)}</td>
                      <td className="py-2 pr-3 text-right text-neutral-700 tabular-nums">{fmtPrice(r.price)}</td>
                      <td className={`py-2 pr-3 text-right font-semibold tabular-nums ${plTone(r.pnl_usd)}`}>
                        {r.pnl_usd === null ? '\u2014' : `${fmtUsd(r.pnl_usd)} (${fmtIdr(r.pnl_idr)})`}
                      </td>
                      <td className="py-2 text-xs text-neutral-600">{SOURCE_LABEL[r.source] ? t(SOURCE_LABEL[r.source]) : r.source}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="mt-3 space-y-2 md:hidden">
            {data.rows.map((r) => {
              const hl = highlight.has(r.id);
              return (
                <div key={r.id} className={`rounded-lg border border-neutral-200 bg-white p-3 ${hl ? 'ring-2 ring-sky-400' : ''}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-neutral-900">
                      {shortSymbol(r.symbol)}
                      {r.label ? badge(r.label) : null}
                    </span>
                    <span className="text-xs text-neutral-600">{typeLabel(r, t)}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-sm">
                    <span className="text-neutral-600 tabular-nums">{r.ts_wib || '\u2014'}</span>
                    <span className={`font-semibold tabular-nums ${plTone(r.pnl_usd)}`}>{r.pnl_usd === null ? '\u2014' : fmtUsd(r.pnl_usd)}</span>
                  </div>
                  {r.pnl_idr !== null && <div className="text-right text-xs text-neutral-600 tabular-nums">{fmtIdr(r.pnl_idr)}</div>}
                </div>
              );
            })}
          </div>

          {/* Pagination */}
          <div className="mt-3 flex items-center justify-between text-sm text-neutral-600">
            <span>{t('trading.tx.page_info', { page: data.page, pages: data.pages, total: data.total })}{loading ? t('trading.tx.loading_suffix') : ''}</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={data.page <= 1}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1 text-neutral-700 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:text-neutral-600">
                ← {t('trading.tx.prev')}
              </button>
              <button type="button" onClick={() => setPage((p) => Math.min(data.pages, p + 1))} disabled={data.page >= data.pages}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1 text-neutral-700 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:text-neutral-600">
                {t('trading.tx.next')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

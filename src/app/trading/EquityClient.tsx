'use client';

// Equity tab coordinator (Stage 5): owns the FX-aware equity fetch (15 s via
// useTradingState rev — equity_history.json mtime is already watched), the
// USD/IDR/Bandingkan toggle, the header summary (PnL vs flow), the period
// stats table and the two-pane chart (equity + drawdown).
import { useT } from '@/lib/i18n/client';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTradingState, FreshnessBadge } from './Freshness';
import type { EquitySeries } from '@/lib/trading/equity';
import type { EquityMode } from './EquityChart';

const EquityChart = dynamic(() => import('./EquityChart'), { ssr: false });

function fmtUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtIdr(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'Rp–';
  return `Rp${Math.round(v).toLocaleString('id-ID')}`;
}
function fmtPct(v: number | null | undefined, decimals = 2, sign = true): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = sign && v > 0 ? '+' : '';
  return `${s}${v.toFixed(decimals)}%`;
}
function fmtUsdSigned(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtWib(ms: number | null): string | null {
  if (ms == null) return null;
  return new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const MODES: { key: EquityMode; label: string }[] = [
  { key: 'usd', label: 'USD' },
  { key: 'idr', label: 'IDR' },
  { key: 'bandingkan', label: 'Bandingkan %' },
];

export default function EquityClient() {
  const t = useT();
  const { state, rev } = useTradingState();
  const [resp, setResp] = useState<EquitySeries | null>(null);
  const [mode, setMode] = useState<EquityMode>('usd');

  useEffect(() => {
    let alive = true;
    fetch('/api/trading/equity', { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (alive) setResp(d as EquitySeries); })
      .catch(() => { /* keep last good payload */ });
    return () => { alive = false; };
  }, [rev]);

  const snapMtime = state?.mtimes?.['equity_history.json'] ?? resp?.historyMtimeMs ?? null;
  const cur = resp?.current;

  const pnlTone = cur?.todayPnlUsd == null ? 'text-fg-subtle' : cur.todayPnlUsd < 0 ? 'text-red-600' : 'text-ok';

  const periods = useMemo(() => resp?.periods ?? [], [resp]);

  return (
    <>
      {/* Header summary: equity + today change split into PnL vs flow */}
      <div className="card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('trading.nav.equity')}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-2xl font-semibold tabular-nums text-fg">{fmtUsd(cur?.equityUsd)}</span>
              <span className="text-base tabular-nums text-fg-muted">{fmtIdr(cur?.equityIdr)}</span>
            </div>
            <div className="mt-1 text-sm text-fg-muted">
              <span className={pnlTone}>{t('trading.equity.today_pnl')} {fmtUsdSigned(cur?.todayPnlUsd)}</span>
              {cur?.todayFlowLabel ? <span> · {cur.todayFlowLabel}</span> : null}
              {cur?.todayFlowUsd ? <span className="text-fg-subtle"> {t('trading.equity.inflow_note')}</span> : null}
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <div className="flex flex-wrap gap-1 rounded-lg border border-line p-1" role="group" aria-label={t('trading.equity.chart_mode')}>
              {MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMode(m.key)}
                  aria-pressed={mode === m.key}
                  className={`min-h-9 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                    mode === m.key ? 'bg-sky-700 text-white' : 'text-fg-muted hover:bg-hover'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <FreshnessBadge mtimeMs={snapMtime} label="snapshot" />
          </div>
        </div>
        {resp?.hasBackfill ? (
          <p className="mt-2 text-[11px] text-fg-subtle">
            Sebagian titik memakai kurs harian (backfill) — equity_history rows store USD equity only, not a per-point FX rate.
            {resp.usdIdr.rate ? ` Kurs: Rp${Math.round(resp.usdIdr.rate).toLocaleString('id-ID')} (${resp.usdIdr.source ?? '—'}).` : ''}
          </p>
        ) : null}
      </div>

      {/* Chart */}
      <div className="card">
        <h2 className="card-title">{t('trading.equity.chart_title')}</h2>
        <p className="card-sub">
          Seri utama dari equity_history.json ({resp?.historyCount ?? 0} titik). Deposit/penarikan tidak dihitung sebagai imbal hasil (TWR).
        </p>
        {resp?.available && resp.points.length > 0 ? (
          <div className="mt-3">
            <EquityChart points={resp.points} markers={resp.markers} mode={mode} />
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-dashed border-line bg-sunken px-4 py-6 text-center text-sm text-fg-muted">
            {resp?.reason ?? t('trading.equity.waiting')}
          </p>
        )}
      </div>

      {/* Period stats */}
      <div className="card">
        <h2 className="card-title">{t('trading.equity.period_stats')}</h2>
        <p className="card-sub">{t('trading.equity.twr_note')}</p>
        <div className="mt-3 -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-fg-subtle">
                <th className="py-2 pr-3 font-semibold">{t('trading.equity.period')}</th>
                <th className="py-2 pr-3 text-right font-semibold">{t('trading.equity.return_usd')}</th>
                <th className="py-2 pr-3 text-right font-semibold">Return IDR</th>
                <th className="py-2 pr-3 text-right font-semibold">PnL USD</th>
                <th className="py-2 pr-3 text-right font-semibold">Efek FX</th>
                <th className="py-2 pr-3 text-right font-semibold">Max DD</th>
                <th className="py-2 pr-3 text-right font-semibold">DD kini</th>
                <th className="py-2 pr-3 text-right font-semibold">Hari dr puncak</th>
                <th className="py-2 pr-3 text-right font-semibold">Trade</th>
                <th className="py-2 pr-3 text-right font-semibold">Win rate</th>
                <th className="py-2 pr-3 text-right font-semibold">Hari terbaik</th>
                <th className="py-2 text-right font-semibold">Hari terburuk</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {periods.map((p) => (
                <tr key={p.key} className="border-b border-line/60">
                  <td className="py-2 pr-3 font-semibold text-fg">{p.label}</td>
                  <td className={`py-2 pr-3 text-right font-semibold ${tone(p.returnUsdPct)}`}>{fmtPct(p.returnUsdPct, 2)}</td>
                  <td className={`py-2 pr-3 text-right font-semibold ${tone(p.returnIdrPct)}`}>{fmtPct(p.returnIdrPct, 2)}</td>
                  <td className={`py-2 pr-3 text-right ${tone(p.pnlUsd)}`}>{fmtUsdSigned(p.pnlUsd)}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{fmtPct(p.fxEffectPct, 2)}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{fmtPct(p.maxDrawdownPct, 2, false)}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{fmtPct(p.currentDrawdownPct, 2, false)}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{p.daysSincePeak == null ? '—' : p.daysSincePeak.toFixed(1)}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{p.tradeCount}</td>
                  <td className="py-2 pr-3 text-right text-fg-muted">{p.winRate == null ? '—' : `${p.winRate.toFixed(0)}%`}</td>
                  <td className="py-2 pr-3 text-right text-ok">{fmtUsdSigned(p.bestDayUsd)}</td>
                  <td className="py-2 text-right text-red-600">{fmtUsdSigned(p.worstDayUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-fg-subtle">
          Trade = penutupan posisi bot di ledger (tp1/tp2/sl/be/dust). Riwayat menghitung semua baris transaksi (termasuk trade manual), jadi angkanya bisa berbeda.
        </p>
      </div>
    </>
  );
}

function tone(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'text-fg-subtle';
  return v < 0 ? 'text-red-600' : v > 0 ? 'text-ok' : 'text-fg';
}

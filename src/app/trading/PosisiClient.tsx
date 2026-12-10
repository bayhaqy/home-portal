'use client';

// Posisi tab coordinator (Stage 4): owns the Saldo Exchange holdings fetch
// (15 s freshness poll on account_snapshot.json), the shared asset selection,
// and the single chart area. Managed selection renders the full LivePositions
// detail (Entry/SL/TP lines + Catatan analis); a manual/dust selection renders a
// chart-only panel with no bot levels.
import { useT } from '@/lib/i18n/client';
import { useEffect, useMemo, useState } from 'react';
import { useTradingState, FreshnessBadge } from './Freshness';
import SaldoExchange, { type HoldingsResp } from './SaldoExchange';
import ManualAssetChart from './ManualAssetChart';
import LivePositions from './LivePositions';

function fmtUsdChip(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '$-';
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtIdrFull(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return 'Rp-';
  return 'Rp' + Math.round(v).toLocaleString('id-ID');
}
function fmtQtyFull(v: number): string {
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 8 });
}
function CashBalanceCard({ holding }: { holding: { asset: string; qty: number; free: number; locked: number; valueUsdt: number | null; valueIdr: number | null } }) {
  const t = useT();
  const cells: Array<[string, string]> = [
    [t('trading.holdings.qty'), fmtQtyFull(holding.qty) + ' ' + holding.asset],
    [t('trading.holdings.free'), fmtQtyFull(holding.free) + ' ' + holding.asset],
    [t('trading.holdings.locked'), fmtQtyFull(holding.locked) + ' ' + holding.asset],
    [t('trading.holdings.value_usd'), fmtUsdChip(holding.valueUsdt)],
    [t('trading.holdings.value_idr'), fmtIdrFull(holding.valueIdr)],
    [t('trading.holdings.classification'), t('trading.holdings.cash')],
  ];
  return (
    <div aria-label={t('trading.pos.cash_aria', { asset: holding.asset })}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-neutral-900">{holding.asset}</h3>
        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-600">{t('trading.holdings.cash')}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cells.map(([label, value]) => (
          <div key={label} className="rounded-lg bg-neutral-50 px-3 py-2">
            <div className="text-[11px] uppercase tracking-wide text-neutral-500">{label}</div>
            <div className="text-sm font-semibold text-neutral-900">{value}</div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-neutral-500">{t('trading.pos.cash_note')}</p>
    </div>
  );
}

export default function PosisiClient() {
  const t = useT();
  const { state, rev } = useTradingState();
  const [resp, setResp] = useState<HoldingsResp | null>(null);
  const [picked, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/trading/holdings', { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (alive) setResp(d as HoldingsResp); })
      .catch(() => { /* keep last good payload */ });
    return () => { alive = false; };
  }, [rev]);

  const snapMtime = state?.mtimes?.['account_snapshot.json'] ?? resp?.snapshotMtimeMs ?? null;

  const bySymbol = useMemo(() => {
    const m = new Map<string, HoldingsResp['holdings'][number]>();
    for (const h of resp?.holdings ?? []) m.set(h.symbol, h);
    return m;
  }, [resp]);

  const managedSet = useMemo(() => {
    const s = new Set<string>();
    for (const h of resp?.holdings ?? []) {
      if (h.classification === 'managed' || h.classification === 'managed_mismatch') s.add(h.symbol);
    }
    return s;
  }, [resp]);

  // Default the selection to the first managed asset once holdings load.
  const firstManagedSymbol = useMemo(
    () => (resp?.holdings ?? []).find((h) => h.classification === 'managed' || h.classification === 'managed_mismatch')?.symbol ?? null,
    [resp],
  );
  const selected = picked ?? firstManagedSymbol;

  const selectedHolding = selected ? bySymbol.get(selected) ?? null : null;
  const selectedIsManaged = selected !== null && managedSet.has(selected);
  const managedHoldings = (resp?.holdings ?? []).filter((h) => managedSet.has(h.symbol));
  const otherHoldings = (resp?.holdings ?? []).filter((h) => !managedSet.has(h.symbol));
  const selectedCash = selectedHolding?.classification === 'cash';

  return (
    <>
      <SaldoExchange
        resp={resp}
        snapshotMtimeMs={snapMtime}
        selectedSymbol={selected}
        onSelect={setSelected}
      />

      {/* Single, selection-driven chart area */}
            <section aria-label={t('trading.pos.pick_asset_aria')} className="mt-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-6">
        <h2 className="text-base font-semibold text-neutral-900">{t('trading.pos.live_title')}</h2>
        <p className="mt-0.5 text-xs text-neutral-500">{t('trading.pos.pick_asset_hint')}</p>
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">{t('trading.pos.managed_count', { count: managedHoldings.length })}</div>
          <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label={t('trading.pos.managed_aria')}>
            {managedHoldings.map((h) => (
              <button key={h.symbol} type="button" aria-pressed={h.symbol === selected} onClick={() => setSelected(h.symbol)} className={'rounded-full border px-3 py-1.5 text-sm font-medium transition ' + (h.symbol === selected ? 'border-sky-600 bg-sky-600 text-white' : 'border-neutral-300 bg-white text-neutral-700 hover:border-sky-400 hover:text-sky-700')}>
                {h.symbol} <span className="text-xs opacity-80">{fmtUsdChip(h.valueUsdt)}</span>
              </button>
            ))}
            {managedHoldings.length === 0 ? <span className="text-xs text-neutral-500">{t('trading.pos.no_managed')}</span> : null}
          </div>
        </div>
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">{t('trading.pos.other_balances')}</div>
          <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label={t('trading.pos.other_balances')}>
            {otherHoldings.map((h) => (
              <button key={h.symbol} type="button" aria-pressed={h.symbol === selected} onClick={() => setSelected(h.symbol)} className={'rounded-full border px-3 py-1.5 text-sm font-medium transition ' + (h.symbol === selected ? 'border-sky-600 bg-sky-600 text-white' : 'border-neutral-300 bg-white text-neutral-700 hover:border-sky-400 hover:text-sky-700')}>
                {h.asset}{h.classification === 'cash' ? ' - Kas' : ''} <span className="text-xs opacity-80">{fmtUsdChip(h.valueUsdt)}</span>
              </button>
            ))}
            {otherHoldings.length === 0 ? <span className="text-xs text-neutral-500">{t('trading.pos.no_other_balances')}</span> : null}
          </div>
        </div>
      </section>

      <div className="mt-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-6">
        {selectedIsManaged || selected === null ? (
          <LivePositions focusSymbol={selected} hideSelector />
        ) : selectedHolding && selectedCash ? (
          <CashBalanceCard holding={selectedHolding} />
        ) : selectedHolding ? (
          <ManualAssetChart
            asset={selectedHolding.asset}
            symbol={selectedHolding.symbol}
            qty={selectedHolding.qty}
            livePrice={null}
            snapshotPrice={selectedHolding.priceUsdt}
            valueUsdt={selectedHolding.valueUsdt}
            free={selectedHolding.free}
            locked={selectedHolding.locked}
            valueIdr={selectedHolding.valueIdr}
            classification={selectedHolding.classification}
            minNotional={selectedHolding.minNotional}
          />
        ) : null}
      </div>
    </>
  );
}

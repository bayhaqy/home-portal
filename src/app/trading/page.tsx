import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { featureOn } from '@/lib/features';
import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { intlTag, makeT, type TFn } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import { loadTradingData, num, type StrategySetup } from '@/lib/trading';
import { CustomizeButton, PrefsProvider, Slot } from './prefs';
import TradingRefresh from './TradingRefresh';
import { EquityChart, FearGreedGauge, PriceLadder } from './charts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Trading' };

const yn = (t: TFn, v: boolean) => (v ? t('trading.yes') : t('trading.no'));

function fmtUsd(v: number | null | undefined, decimals = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const decimals = v >= 100 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtSignedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}%`;
}

function shortSymbol(symbol: string): string {
  return symbol.replace(/_USDT$/, '');
}

function fgLabel(t: TFn, value: number): string {
  if (value < 25) return t('trading.fg.extreme_fear');
  if (value < 45) return t('trading.fg.fear');
  if (value < 55) return t('trading.fg.neutral');
  if (value < 75) return t('trading.fg.greed');
  return t('trading.fg.extreme_greed');
}

function resolveFearGreed(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const n = num(o.value ?? o.index ?? o.score);
    if (n !== null) return n;
  }
  return null;
}

function posText(t: TFn, pos: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = pos[k];
    if (typeof v === 'string' && v.trim() !== '') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return yn(t, v);
  }
  return null;
}

function posNum(pos: Record<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const n = num(pos[k]);
    if (n !== null) return n;
  }
  return null;
}

function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="card">
      <h2 className="card-title">{title}</h2>
      {desc ? <p className="mt-1 text-sm text-neutral-600">{desc}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Kpi({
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
      <div className={`mt-2 text-2xl font-semibold ${toneClass}`}>{value}</div>
      {sub ? <div className="mt-1 text-sm text-neutral-600">{sub}</div> : null}
    </div>
  );
}

function RiskItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
      <div className="text-xs text-neutral-600">{label}</div>
      <div className="text-sm font-semibold">{value}</div>
    </div>
  );
}

function riskText(t: TFn, limits: Record<string, unknown> | undefined, key: string, fallback: string): string {
  if (!limits) return fallback;
  const v = limits[key];
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && v.trim() !== '') return v;
  if (typeof v === 'boolean') return yn(t, v);
  return fallback;
}

export default async function TradingPage() {
  if (!featureOn('trading')) notFound();
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');

  const data = await loadTradingData();
  const { heartbeat, strategy, universe, allowedSymbols, snapshot, baseline } = data;

  const equity = num(heartbeat?.equity_usdt) ?? num(snapshot?.account?.usdt_free) ?? null;
  const baselineEquity = num(baseline?.equity_usdt);
  const dayPnlPct =
    equity !== null && baselineEquity !== null && baselineEquity > 0
      ? ((equity - baselineEquity) / baselineEquity) * 100
      : null;

  const lastCycle = heartbeat?.last_cycle_at_wib ?? heartbeat?.last_cycle_wib ?? null;
  const haltMessage =
    typeof heartbeat?.halted === 'string' && heartbeat.halted.trim() !== ''
      ? heartbeat.halted
      : null;

  const setups: StrategySetup[] = Array.isArray(strategy?.setups) ? strategy.setups : [];
  const buySetups = setups.filter((s) => s.action !== 'HOLD');
  const holdSetups = setups.filter((s) => s.action === 'HOLD');
  const invalidSetups =
  allowedSymbols.length > 0
      ? buySetups.filter((s) => !allowedSymbols.includes(s.symbol))
      : [];

  const isHalted = haltMessage !== null || invalidSetups.length > 0;
  const statusLabel = !strategy
    ? t('trading.status.no_strategy')
    : isHalted
      ? t('trading.status.halted')
      : t('trading.status.active');

  const positionEntries = Object.entries(data.positions);
  const recentTrades = [...data.trades].reverse().slice(0, 10);
  const fearGreed = resolveFearGreed(snapshot?.sentiment?.fear_greed);
  const equitySeries = data.equitySeries;
  const perf = snapshot?.recent_performance;
  const limits = snapshot?.risk_limits;
  const picks = Array.isArray(snapshot?.scanner_picks) ? snapshot.scanner_picks : [];

  const updatedAt = new Date().toLocaleString(intlTag(locale), {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <PrefsProvider>
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="page-title">Trading</h1>
          <p className="mt-1 text-sm text-neutral-600">
            {t('trading.intro')}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-neutral-600">{t('trading.updated', { time: updatedAt })}</span>
          <CustomizeButton />
          <TradingRefresh />
        </div>
      </div>

      {/* Halt banner */}
      {isHalted && strategy ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <div className="text-sm font-semibold text-amber-800">
            {t('trading.halt.title')}
          </div>
          <p className="mt-1 text-sm text-amber-700">
            {invalidSetups.length > 0
              ? t('trading.halt.invalid', { symbols: invalidSetups.map((s) => shortSymbol(s.symbol)).join(', ') })
              : haltMessage}
            {' '}{t('trading.halt.note')}
          </p>
        </div>
      ) : null}

      {/* KPI cards */}
      <Slot id="kpi">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label={t('trading.kpi.equity')}
          value={fmtUsd(equity)}
          sub={
            baselineEquity !== null
              ? t('trading.kpi.baseline', { value: fmtUsd(baselineEquity) })
              : t('trading.kpi.no_baseline')
          }
        />
        <Kpi
          label={t('trading.kpi.pnl_today')}
          value={fmtSignedPct(dayPnlPct)}
          sub={t('trading.kpi.vs_baseline')}
          tone={dayPnlPct !== null ? (dayPnlPct < 0 ? 'red' : 'green') : 'slate'}
        />
        <Kpi
          label={t('trading.kpi.regime')}
          value={strategy?.market_regime ?? '—'}
          sub={t('trading.kpi.regime_sub', { stock: strategy?.stock_regime ?? '—', gold: strategy?.gold_regime ?? '—' })}
          tone={strategy?.market_regime === 'BEARISH' ? 'red' : 'slate'}
        />
        <Kpi
          label={t('trading.kpi.open_positions')}
          value={`${positionEntries.length} / 2`}
          sub={
            data.tradesByDay
              ? t('trading.kpi.trades_today', { n: Object.values(data.tradesByDay).reduce((a, b) => a + b, 0) })
              : undefined
          }
        />
      </div>
      </Slot>

      {/* Grafik ekuitas + Fear & Greed */}
      <Slot id="charts">
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card lg:col-span-2">
          <h2 className="card-title">{t('trading.chart.equity_title')}</h2>
          <p className="card-sub">{t('trading.chart.equity_sub')}</p>
          <EquityChart series={equitySeries} t={t} />
          <p className="mt-3 text-xs leading-relaxed text-neutral-500">{equitySeries ? (equitySeries.sourceMeta ? t('trading.equity_note.baseline', { days: equitySeries.sourceMeta.days, pnl: `${equitySeries.sourceMeta.totalPnl >= 0 ? '+' : ''}${equitySeries.sourceMeta.totalPnl.toFixed(2)}`, baseline: equitySeries.sourceMeta.baseline.toFixed(2), day: equitySeries.sourceMeta.baselineDay }) : t('trading.equity_note.nobaseline')) : t('trading.chart.no_equity')}</p>
        </div>
        <div className="card">
          <h2 className="card-title">{t('trading.chart.fg_title')}</h2>
          <p className="card-sub">{t('trading.chart.fg_sub')}</p>
          <FearGreedGauge value={fearGreed} t={t} />
          <p className="mt-3 text-xs leading-relaxed text-neutral-500">{t('trading.chart.fg_note')}</p>
        </div>
      </div>
      </Slot>
      {/* Info strip */}
      <Slot id="info">
      <div className="flex flex-wrap gap-x-6 gap-y-1 card !py-3 text-sm text-neutral-700">
        <span>
          Fear &amp; Greed:{' '}
          <strong className="text-ink-950">
            {fearGreed !== null ? `${fearGreed} (${fgLabel(t, fearGreed)})` : '—'}
          </strong>
        </span>
        <span>
          {t('trading.info.last_cycle')}{' '}
          <strong className="text-ink-950">{lastCycle ?? '—'}</strong>
        </span>
        <span>
          {t('trading.info.valid_until')}{' '}
          <strong className="text-ink-950">{strategy?.valid_until_wib ?? '—'}</strong>
        </span>
        <span>
          {t('trading.info.universe')}{' '}
          <strong className="text-ink-950">
            {universe.length > 0 ? t('trading.info.symbols', { n: universe.length }) : '—'}
          </strong>
        </span>
      </div>
      </Slot>

      {/* Open positions */}
      <Slot id="positions">
      <Section
        title={t('trading.pos.title')}
        desc={t('trading.pos.desc')}
      >
        {positionEntries.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-600">
            {t('trading.pos.empty')}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {positionEntries.map(([symbol, pos]) => (
              <div key={symbol} className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-lg font-semibold">{shortSymbol(symbol)}</span>
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                    {t('trading.pos.open_badge')}
                  </span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.qty')}</dt>
                    <dd className="font-medium">
                      {posNum(pos, 'qty', 'quantity')?.toLocaleString('en-US') ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.entry_price')}</dt>
                    <dd className="font-medium">
                      {fmtPrice(posNum(pos, 'avg_entry', 'entry_price', 'entry'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.stop_loss')}</dt>
                    <dd className="font-medium text-brand-700">
                      {fmtPrice(posNum(pos, 'stop_loss', 'stop'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.take_profit')}</dt>
                    <dd className="font-medium text-emerald-700">
                      {fmtPrice(posNum(pos, 'take_profit_1', 'tp1'))}
                      {' / '}
                      {fmtPrice(posNum(pos, 'take_profit_2', 'tp2'))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.opened')}</dt>
                    <dd className="font-medium">
                      {posText(t, pos, 'opened_wib', 'opened', 'opened_at') ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-600">{t('trading.pos.tp_placed')}</dt>
                    <dd className="font-medium">
                      {posText(t, pos, 'tp_placed') ?? '—'}
                    </dd>
                  </div>
                </dl>
        {(() => {
  const entry = posNum(pos, 'avg_entry', 'avg entry', 'entry price', 'entry');
  const stopLoss = posNum(pos, 'stop_loss', 'stop loss', 'stop');
  const tp1 = posNum(pos, 'take_profit_1', 'take profit 1', 'tp1');
  const tp2 = posNum(pos, 'take_profit_2', 'take profit 2', 'tp2');
          const qty = posNum(pos, 'qty', 'quantity');
          const live = num(snapshot?.pairs?.[symbol]?.last_price);
  if (entry == null || stopLoss == null || tp1 == null || tp2 == null) return null;
          return (
            <div className="mt-4">
              <PriceLadder entry={entry} stopLoss={stopLoss} takeProfit1={tp1} takeProfit2={tp2} live={live} qty={qty ?? null} t={t} />
            </div>
          );
        })()}
              </div>
            ))}
          </div>
        )}
        {data.positionsUpdatedWib ? (
          <p className="mt-3 text-xs text-neutral-500">
            {t('trading.pos.updated', { time: data.positionsUpdatedWib })}
          </p>
        ) : null}
      </Section>
      </Slot>

      {/* Today's decisions */}
      <Slot id="decisions">
      <Section
        title={t('trading.dec.title')}
        desc={t('trading.dec.desc')}
      >
        {!strategy ? (
          <p className="text-sm text-neutral-600">
            {t('trading.dec.no_file')}
          </p>
        ) : (
          <>
            <p className="text-sm text-neutral-700">
              {t('trading.dec.summary', { created: strategy.generated_at_wib ?? '—', until: strategy.valid_until_wib ?? '—', regime: strategy.market_regime ?? '—' })}
              {strategy.rationale_summary ? ` · ${strategy.rationale_summary}` : ''}
            </p>
            <div className="mt-4 space-y-4">
              {buySetups.map((s) => {
                const isAllowed = allowedSymbols.length === 0 || allowedSymbols.includes(s.symbol);
                const riskUsd =
                  s.entry_price && s.stop_loss && s.allocation_usdt && s.entry_price > 0
                    ? (s.allocation_usdt * (s.entry_price - s.stop_loss)) / s.entry_price
                    : null;
                return (
                  <div key={s.symbol} className="rounded-xl border border-neutral-200 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold">{shortSymbol(s.symbol)}</span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          s.action === 'BUY_LIMIT'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-neutral-100 text-neutral-800'
                        }`}
                      >
                        {s.action}
                      </span>
                      <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700">
                        {s.setup_type ?? 'setup'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          isAllowed
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {isAllowed ? t('trading.dec.allowed') : t('trading.dec.not_allowed')}
                      </span>
                      <span className="ml-auto text-sm text-neutral-600">
                        {t('trading.dec.allocation', { value: fmtUsd(s.allocation_usdt ?? null, 0) })}
                      </span>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                      <div>
                        <dt className="text-xs text-neutral-600">{t('trading.dec.entry_zone')}</dt>
                        <dd className="font-medium">
                          {fmtPrice(s.entry_zone_min)} – {fmtPrice(s.entry_zone_max)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">{t('trading.pos.stop_loss')}</dt>
                        <dd className="font-medium text-brand-700">{fmtPrice(s.stop_loss)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">{t('trading.dec.tp12')}</dt>
                        <dd className="font-medium text-emerald-700">
                          {fmtPrice(s.take_profit_1)} / {fmtPrice(s.take_profit_2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-neutral-600">{t('trading.dec.max_risk')}</dt>
                        <dd className="font-medium">{riskUsd !== null ? `~${fmtUsd(riskUsd)}` : '—'}</dd>
                      </div>
                    </dl>
                    <p className="mt-3 text-sm text-neutral-700">
                      <span className="font-medium text-neutral-900">{t('trading.dec.reason')}</span>
                      {s.rationale_summary ?? '—'}
                    </p>
                    <p className="mt-1 text-xs text-neutral-500">
                      {t('trading.dec.order_line', { min: s.order_expiry_minutes ?? '—', price: fmtPrice(s.cancel_if_price_breaks), haiku: s.require_haiku_confirmation ? t('trading.yes_l') : t('trading.no_l') })}
                      {s.allow_bearish_entry ? t('trading.dec.counter_trend') : ''}
                    </p>
                  </div>
                );
              })}
              {holdSetups.length > 0 ? (
                <div className="rounded-xl border border-neutral-200 p-4">
                  <div className="text-sm font-medium">{t('trading.dec.hold_title')}</div>
                  <p className="mt-1 text-sm text-neutral-700">
                    {t('trading.dec.hold_text', { symbols: holdSetups.map((s) => shortSymbol(s.symbol)).join(', ') })}
                  </p>
                </div>
              ) : null}
            </div>
          </>
        )}
      </Section>
      </Slot>

      {/* Scanner picks + universe prices */}
      <Slot id="scanner">
      <Section
        title={t('trading.scan.title')}
        desc={t('trading.scan.desc')}
      >
        {picks.length === 0 ? (
          <p className="text-sm text-neutral-600">{t('trading.scan.empty')}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {picks.map((p) => (
              <div key={p.symbol ?? 'unknown'} className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{shortSymbol(p.symbol ?? '—')}</span>
                  <span className="text-sm text-neutral-600">{p.setup_type ?? ''}</span>
                  <span className="ml-auto rounded bg-ink-950 px-2 py-0.5 text-xs font-semibold text-white">
                    {t('trading.scan.score', { score: p.score ?? '—' })}
                  </span>
                </div>
                {Array.isArray(p.why) && p.why.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-neutral-700">
                    {p.why.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {universe.length > 0 ? (
          <div className="mt-4 overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-4">{t('trading.scan.universe')}</th>
                  <th className="py-2 pr-4">{t('trading.scan.last_price')}</th>
                  <th className="py-2">{t('trading.scan.h24')}</th>
                </tr>
              </thead>
              <tbody>
                {universe.map((sym) => {
                  const pair = snapshot?.pairs?.[sym];
                  return (
                    <tr key={sym} className="border-b border-neutral-100 last:border-0">
                      <td className="py-2 pr-4 font-medium">{shortSymbol(sym)}</td>
                      <td className="py-2 pr-4">{fmtPrice(pair?.last_price)}</td>
                      <td
                        className={
                          (pair?.change_pct ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                        }
                      >
                        {fmtSignedPct(pair?.change_pct)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </Section>
      </Slot>

      {/* Trade history */}
      <Slot id="trades">
      <Section
        title={t('trading.hist.title')}
        desc={t('trading.hist.desc')}
      >
        {perf ? (
          <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-neutral-700">
            <span>
              {t('trading.hist.last7')} <strong className="text-ink-950">{t('trading.hist.trades', { n: perf.exits_7d ?? '—' })}</strong>
            </span>
            <span>
              {t('trading.hist.win_rate')}{' '}
              <strong className="text-ink-950">
                {perf.win_rate_pct !== undefined ? `${perf.win_rate_pct}%` : '—'}
              </strong>
            </span>
            <span>
              {t('trading.hist.net_pnl')}{' '}
              <strong
                className={
                  (perf.net_pnl_usdt_7d ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                }
              >
                {perf.net_pnl_usdt_7d !== undefined
                  ? `${perf.net_pnl_usdt_7d < 0 ? '-' : '+'}${fmtUsd(Math.abs(perf.net_pnl_usdt_7d))}`
                  : '—'}
              </strong>
            </span>
          </div>
        ) : null}
        {recentTrades.length === 0 ? (
          <p className="text-sm text-neutral-600">{t('trading.hist.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">{t('trading.hist.symbol')}</th>
                  <th className="py-2 pr-3">{t('trading.hist.in_out')}</th>
                  <th className="py-2 pr-3">P&amp;L</th>
                  <th className="py-2 pr-3">{t('trading.hist.exit_reason')}</th>
                  <th className="py-2">{t('trading.hist.closed')}</th>
                </tr>
              </thead>
              <tbody>
                {recentTrades.map((t, i) => (
                  <tr key={i} className="border-b border-neutral-100 last:border-0">
                    <td className="py-2 pr-3 font-medium">{shortSymbol(t.symbol ?? '—')}</td>
                    <td className="py-2 pr-3">
                      {fmtPrice(num(t.entry))} → {fmtPrice(num(t.exit))}
                    </td>
                    <td
                      className={`py-2 pr-3 font-medium ${
                        (t.pnl_usdt ?? 0) < 0 ? 'text-brand-700' : 'text-emerald-700'
                      }`}
                    >
                      {t.pnl_usdt !== undefined ? fmtUsd(t.pnl_usdt) : '—'} (
                      {fmtSignedPct(t.pnl_pct)})
                    </td>
                    <td className="py-2 pr-3 text-neutral-700">{t.reason ?? '—'}</td>
                    <td className="py-2 text-neutral-700">{t.closed_wib ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      </Slot>

      {/* Robot logic */}
      <Slot id="logic">
      <Section
        title={t('trading.logic.title')}
        desc={t('trading.logic.desc')}
      >
        <h3 className="text-sm font-semibold">{t('trading.logic.how')}</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-neutral-700">
          <li>
            <strong className="text-neutral-900">{t('trading.logic.s1_h')}</strong>{t('trading.logic.s1')}
          </li>
          <li>
            <strong className="text-neutral-900">{t('trading.logic.s2_h')}</strong>{t('trading.logic.s2')}
          </li>
          <li>
            <strong className="text-neutral-900">{t('trading.logic.s3_h')}</strong>{t('trading.logic.s3')}
          </li>
          <li>
            <strong className="text-neutral-900">{t('trading.logic.s4_h')}</strong>{t('trading.logic.s4')}
          </li>
          <li>
            <strong className="text-neutral-900">{t('trading.logic.s5_h')}</strong>{t('trading.logic.s5')}
          </li>
        </ol>

        <h3 className="mt-5 text-sm font-semibold">{t('trading.logic.risk_title')}</h3>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <RiskItem
            label={t('trading.logic.r_trade')}
            value={t('trading.logic.r_trade_v', { n: riskText(t, limits, 'max_risk_per_trade_pct', '5') })}
          />
          <RiskItem
            label={t('trading.logic.r_daily')}
            value={`${riskText(t, limits, 'max_daily_drawdown_pct', '10')}%`}
          />
          <RiskItem
            label={t('trading.logic.r_weekly')}
            value={`${riskText(t, limits, 'max_weekly_drawdown_pct', '20')}%`}
          />
          <RiskItem
            label={t('trading.logic.r_conc')}
            value={riskText(t, limits, 'max_concurrent_positions', '2')}
          />
          <RiskItem
            label={t('trading.logic.r_perday')}
            value={riskText(t, limits, 'max_trades_per_day', '10')}
          />
          <RiskItem
            label={t('trading.logic.r_hold')}
            value={t('trading.logic.r_hold_v', { n: riskText(t, limits, 'position_max_hold_hours', '10') })}
          />
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-neutral-700">
          <li>{t('trading.logic.b1')}</li>
          <li>{t('trading.logic.b2')}</li>
          <li>{t('trading.logic.b3')}</li>
        </ul>

        <h3 className="mt-5 text-sm font-semibold">{t('trading.logic.halt_title')}</h3>
        <p className="mt-1 text-sm text-neutral-700">
          {t('trading.logic.halt_text')}
        </p>
      </Section>
      </Slot>

      <p className="text-xs text-neutral-500">
        {t('trading.footer.status', { status: statusLabel })}
        {lastCycle ? t('trading.footer.last_cycle', { time: lastCycle }) : ''}
        {' · '}{t('trading.footer.readonly')}
      </p>
    </PrefsProvider>
  );
}

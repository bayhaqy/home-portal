import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { intlTag, makeT } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import { loadTradingData, type StrategySetup } from '@/lib/trading';
import { getUsdIdr, readAnalysisNotes } from '@/lib/trading-insights';
import { AnalystNote } from '../LivePositions';
import { Section, fmtIdr, fmtPrice, fmtSignedPct, fmtUsd, shortSymbol } from '../_components/shared';

export const dynamic = 'force-dynamic';

/** Decisions tab: daily plan + bot watchlist. */
export default async function KeputusanPage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  const data = await loadTradingData();
  const usdIdr = await getUsdIdr();
  const idrRate = usdIdr?.rate ?? null;
  const notes = await readAnalysisNotes();
  const { strategy, watchlist, watchlistGeneratedAt, allowedSymbols, snapshot } = data;

  const setups: StrategySetup[] = Array.isArray(strategy?.setups) ? strategy.setups : [];
  const buySetups = setups.filter((s) => s.action !== 'HOLD');
  const holdSetups = setups.filter((s) => s.action === 'HOLD');
  const picks = Array.isArray(snapshot?.scanner_picks) ? snapshot.scanner_picks : [];

  return (
    <Section title={t('trading.dec.title')} desc={t('trading.dec.desc')}>
      {!strategy ? (
        <p className="text-sm text-neutral-600">{t('trading.dec.no_file')}</p>
      ) : (
        <>
          <p className="text-sm text-neutral-700">
            {t('trading.dec.summary', {
              created: strategy.generated_at_wib ?? '—',
              until: strategy.valid_until_wib ?? '—',
            })}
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
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-base font-semibold text-neutral-900">{shortSymbol(s.symbol)}</span>
                    {/* Single status colour per card: emerald = actionable BUY, neutral = HOLD */}
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-semibold ${
                        s.action === 'BUY_LIMIT'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-neutral-100 text-neutral-700'
                      }`}
                    >
                      {s.action}
                    </span>
                    <span className="text-xs text-neutral-600">
                      {s.setup_type ?? 'setup'} ·{' '}
                      {isAllowed ? t('trading.dec.allowed') : <span className="text-red-700">{t('trading.dec.not_allowed')}</span>}
                    </span>
                    <span className="ml-auto text-sm text-neutral-700 tabular-nums">
                      {t('trading.dec.allocation', { value: fmtUsd(s.allocation_usdt ?? null, 0) })} ·{' '}
                      {fmtIdr(s.allocation_usdt ?? null, idrRate)}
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
                      <dd className="font-medium text-red-700">{fmtPrice(s.stop_loss)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-neutral-600">{t('trading.dec.tp12')}</dt>
                      <dd className="font-medium text-emerald-700">
                        {fmtPrice(s.take_profit_1)} / {fmtPrice(s.take_profit_2)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-neutral-600">{t('trading.dec.max_risk')}</dt>
                      <dd className="font-medium">
                        {riskUsd !== null ? `~${fmtUsd(riskUsd)} (${fmtIdr(riskUsd, idrRate)})` : '—'}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-sm text-neutral-700">
                    <span className="font-medium text-ink-950">{t('trading.dec.reason')}</span>
                    {s.rationale_summary ?? '—'}
                  </p>
                  <p className="mt-1 text-xs text-neutral-600">
                    {t('trading.dec.order_line', {
                      min: s.order_expiry_minutes ?? '—',
                      price: fmtPrice(s.cancel_if_price_breaks),
                      confirm: s.confirm_required ? t('trading.yes_l') : t('trading.no_l'),
                    })}
                    {s.allow_bearish_entry ? t('trading.dec.counter_trend') : ''}
                  </p>
                  {notes?.setups?.[s.symbol] && <AnalystNote note={notes.setups[s.symbol]} showTechnical={false} />}
                </div>
              );
            })}
            {Object.entries(notes?.setups ?? {})
              .filter(([sym]) => !setups.some((s) => s.symbol === sym))
              .map(([sym, n]) => (
                <div key={sym} className="mt-3 rounded-xl border border-neutral-200 p-4">
                  <p className="text-sm font-medium">{sym}</p>
                  <AnalystNote note={n} showTechnical={false} />
                </div>
              ))}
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

      <details className="mt-4 rounded-xl border border-neutral-200 p-4">
        <summary className="cursor-pointer text-sm font-medium">{t('trading.scan.title')}</summary>
        {picks.length === 0 ? (
          <p className="text-sm text-neutral-600">{t('trading.scan.empty')}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {picks.map((p) => (
              <div key={p.symbol ?? 'unknown'} className="rounded-xl border border-neutral-200 p-4">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{shortSymbol(p.symbol ?? '—')}</span>
                  <span className="text-sm text-neutral-600">{p.setup_type ?? ''}</span>
                  <span className="ml-auto rounded bg-sky-600 px-2 py-0.5 text-xs font-semibold text-white">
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
        {watchlist.length > 0 ? (
          <div className="mt-4 overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr className="border-b border-neutral-200 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-4">{t('trading.scan.scanned')}</th>
                  <th className="py-2 pr-4">{t('trading.scan.last_price')}</th>
                  <th className="py-2">{t('trading.scan.h24')}</th>
                </tr>
              </thead>
              <tbody>
                {watchlist.map((sym) => {
                  const pair = snapshot?.pairs?.[sym];
                  return (
                    <tr key={sym} className="border-b border-neutral-200 last:border-0">
                      <td className="py-2 pr-4 font-medium">{shortSymbol(sym)}</td>
                      <td className="py-2 pr-4">{fmtPrice(pair?.last_price)}</td>
                      <td className={(pair?.change_pct ?? 0) < 0 ? 'text-red-700' : 'text-emerald-700'}>
                        {fmtSignedPct(pair?.change_pct)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </details>
    </Section>
  );
}

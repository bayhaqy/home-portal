import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import { loadTradingData } from '@/lib/trading';
import { FearGreedGauge, Section, resolveFearGreed } from '../_components/shared';

export const dynamic = 'force-dynamic';

/** Sentimen tab: Fear & Greed gauge + REGIME PASAR content. */
export default async function SentimenPage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) return null;

  const data = await loadTradingData();
  const { strategy, snapshot } = data;
  const fearGreed = resolveFearGreed(snapshot?.sentiment?.fear_greed);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card">
        <h2 className="card-title">{t('trading.chart.fg_title')}</h2>
        <p className="card-sub">{t('trading.chart.fg_sub')}</p>
        <FearGreedGauge value={fearGreed} t={t} />
        <p className="mt-3 text-xs leading-relaxed text-neutral-600">{t('trading.chart.fg_note')}</p>
      </div>

      <Section title={t('trading.sent.regime_title')} desc={t('trading.sent.regime_desc')}>
        {!strategy ? (
          <p className="text-sm text-neutral-600">{t('trading.dec.no_file')}</p>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between rounded-xl border border-neutral-200 px-3 py-2">
              <span className="text-neutral-600">{t('trading.sent.regime_main')}</span>
              <span
                className={`font-semibold ${
                  strategy.market_regime === 'BEARISH' ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {strategy.market_regime ?? '—'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-neutral-200 px-3 py-2">
              <span className="text-neutral-600">{t('trading.sent.regime_stocks')}</span>
              <span className="font-semibold">{strategy.stock_regime ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-neutral-200 px-3 py-2">
              <span className="text-neutral-600">{t('trading.sent.regime_gold')}</span>
              <span className="font-semibold">{strategy.gold_regime ?? '—'}</span>
            </div>
            <div className="rounded-xl border border-neutral-200 px-3 py-2">
              <div className="text-neutral-600">{t('trading.sent.summary')}</div>
              <p className="mt-1 text-ink-950">{strategy.rationale_summary ?? '—'}</p>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

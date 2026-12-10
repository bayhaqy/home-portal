import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getLocale } from '@/lib/i18n/server';
import { intlTag, makeT } from '@/lib/i18n/core';
import { getSessionUserFromCookie } from '@/lib/auth';
import { featureOn } from '@/lib/features';
import { notFound } from 'next/navigation';
import { getUsdIdr } from '@/lib/trading-insights';
import { PrefsProvider } from './prefs';
import TradingRefresh from './TradingRefresh';
import StatusStrip from './_components/StatusStrip';
import TradingTabsNav from './_components/TradingTabsNav';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Trading' };

/**
 * Shared Trading layout: auth gate, header, sticky StatusStrip and the real-route
 * tab bar. Each /trading/<tab> page renders only its own content below.
 */
export default async function TradingLayout({ children }: { children: React.ReactNode }) {
  if (!featureOn('trading')) notFound();
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');

  const usdIdr = await getUsdIdr();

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
      <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4 px-4 sm:px-6">
        {/* Header */}
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h1 className="page-title">Trading</h1>
            <p className="mt-1 text-sm text-neutral-400">{t('trading.intro')}</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm text-neutral-400">{t('trading.updated', { time: updatedAt })}</span>
            <span className="text-sm text-neutral-400">
              {usdIdr
                ? `USD/IDR Rp${Math.round(usdIdr.rate).toLocaleString('id-ID')} · ${usdIdr.source}`
                : t('trading.equity.fx_unavailable')}
            </span>
            <TradingRefresh />
          </div>
        </div>

        <StatusStrip />
        <TradingTabsNav />
        {children}
      </div>
    </PrefsProvider>
  );
}

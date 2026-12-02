'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useT } from '@/lib/i18n/client';
import { usePrefs } from './prefs';

/** Refreshes the Trading page data on the chosen interval (default 30 s; "Manual" = off), plus a manual button. */
export default function TradingRefresh() {
  const router = useRouter();
  const t = useT();
  const { prefs } = usePrefs();

  useEffect(() => {
    if (!prefs.refreshSec) return;
    const timer = setInterval(() => router.refresh(), prefs.refreshSec * 1000);
    return () => clearInterval(timer);
  }, [router, prefs.refreshSec]);

  return (
    <button type="button" onClick={() => router.refresh()} className="btn-dark btn-sm">
      {t('trading.refresh')}
    </button>
  );
}

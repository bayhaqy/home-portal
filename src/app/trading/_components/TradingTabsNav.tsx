'use client';

import { useT } from '@/lib/i18n/client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * Real-route tab bar for the Trading section. Horizontal scroll on mobile.
 * Active tab = current pathname. Navigation remounts the page component, so
 * Posisi Live's 3 s polling restarts immediately on return (acceptable per
 * Stage 2 spec).
 */

const TABS = [
  { href: '/trading/posisi', labelKey: 'trading.nav.positions' },
  { href: '/trading/keputusan', labelKey: 'trading.nav.decisions' },
  { href: '/trading/riwayat', labelKey: 'trading.nav.history' },
  { href: '/trading/equity', labelKey: 'trading.nav.equity' },
  { href: '/trading/backtest', labelKey: 'trading.nav.backtest' },
  { href: '/trading/sentimen', labelKey: 'trading.nav.sentiment' },
  { href: '/trading/logika', labelKey: 'trading.nav.logic' },
] as const;

export default function TradingTabsNav() {
  const pathname = usePathname();
  const t = useT();
  return (
    <div
      className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-line"
      role="tablist"
      aria-label="Trading tabs"
    >
      {TABS.map((tab) => {
        const active = pathname === tab.href || pathname.startsWith(tab.href + '/');
        return (
          <Link
            key={tab.href}
            href={tab.href}
            role="tab"
            aria-selected={active}
            className={`whitespace-nowrap rounded-t-lg border-b-2 px-3.5 py-2 text-sm font-semibold transition-colors ${
              active
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-fg-muted hover:text-fg'
            }`}
          >
            {t(tab.labelKey)}
          </Link>
        );
      })}
    </div>
  );
}

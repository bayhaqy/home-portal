import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { NAV, canAccess } from '@/lib/rbac';
import { brandName, publicHost } from '@/lib/brand';
import { featureForHref } from '@/lib/features';
import AppShell from './components/AppShell';
import { I18nProvider } from '@/lib/i18n/client';
import { getLocale } from '@/lib/i18n/server';
import { makeT, type MessageKey, type TFn } from '@/lib/i18n/core';
import type { NavGroup } from './components/NavLinks';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const name = brandName();
  const t = makeT(await getLocale());
  return {
    title: { template: `%s · ${name}`, default: name },
    description: t('meta.description'),
    applicationName: name,
    appleWebApp: { capable: true, title: name, statusBarStyle: 'black-translucent' },
  };
}

export const viewport: Viewport = {
  themeColor: '#0a0a0a',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

const MAIN_HREFS = ['/', '/trading', '/applications'];

const NAV_KEYS: Record<string, MessageKey> = {
  '/': 'nav.label.home',
  '/remote/terminal': 'nav.label.terminal',
  '/remote/desktop': 'nav.label.desktop',
  '/hermes': 'nav.label.hermes',
  '/camera': 'nav.label.camera',
  '/vault': 'nav.label.vault',
  '/trading': 'nav.label.trading',
  '/power': 'power.nav',
  '/applications': 'nav.label.applications',
  '/audit': 'nav.label.audit',
  '/users': 'nav.label.users',
  '/settings': 'nav.label.settings',
  '/docs': 'nav.label.docs',
};
function navLabel(t: TFn, href: string, fallback: string): string {
  const k = NAV_KEYS[href];
  return k ? t(k) : fallback;
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);

  if (!user) {
    return (
      <html lang={locale}>
        <body className="bg-white text-ink-950 antialiased">
          <I18nProvider locale={locale}>{children}</I18nProvider>
        </body>
      </html>
    );
  }

  const navItems = NAV.filter((item) => featureForHref(item.href)).filter((item) => item.perm === null || canAccess(user.role, item.perm)).map(
    (i) => ({ href: i.href, label: navLabel(t, i.href, i.label) }),
  );
  const groups: NavGroup[] = [
    { title: t('nav.group.main'), items: navItems.filter((i) => MAIN_HREFS.includes(i.href)) },
    { title: t('nav.group.remote'), items: navItems.filter((i) => i.href.startsWith('/remote/')) },
    {
      title: t('nav.group.other'),
      items: navItems.filter(
        (i) => !MAIN_HREFS.includes(i.href) && !i.href.startsWith('/remote/'),
      ),
    },
  ].filter((g) => g.items.length > 0);

  return (
    <html lang={locale}>
      <body className="bg-white text-ink-950 antialiased">
        <I18nProvider locale={locale}>
          <AppShell groups={groups} username={user.username} role={user.role} brand={brandName()} host={publicHost()}>
            {children}
          </AppShell>
        </I18nProvider>
      </body>
    </html>
  );
}

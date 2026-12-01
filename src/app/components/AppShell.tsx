'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import NavLinks, { isActive, type NavGroup } from './NavLinks';
import { BrandMark, Icon } from './Icons';
import LogoutButton from '../LogoutButton';
import { useT } from '@/lib/i18n/client';
import LanguageSwitcher from '@/lib/i18n/LanguageSwitcher';

const ROLE_BADGE: Record<string, string> = {
  admin: 'badge-red',
  operator: 'badge-dark',
  viewer: 'badge-gray',
};

function UserChip({ username, role, dark }: { username: string; role: string; dark?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden="true"
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white uppercase"
      >
        {username.slice(0, 1)}
      </span>
      <div className="min-w-0">
        <div className={`truncate text-sm font-semibold ${dark ? 'text-white' : 'text-ink-950'}`}>
          {username}
        </div>
        <span className={`${ROLE_BADGE[role] ?? 'badge-gray'} ${dark ? 'ring-1 ring-white/20' : ''}`}>
          {role}
        </span>
      </div>
    </div>
  );
}

function Brand({ name, host }: { name: string; host: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <BrandMark />
      <div className="min-w-0 leading-tight">
        <div className="truncate text-sm font-bold text-white">{name}</div>
        <div className="truncate text-[11px] text-neutral-400">{host}</div>
      </div>
    </div>
  );
}

export default function AppShell({
  groups,
  username,
  role,
  brand,
  host,
  children,
}: {
  groups: NavGroup[];
  brand: string;
  host: string;
  username: string;
  role: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? '/';
  const t = useT();
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // Desktop sidebar minimized to an icon rail; remembered per browser.
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      setCollapsed(localStorage.getItem('nav-collapsed') === '1');
    } catch {
      /* storage blocked */
    }
  }, []);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem('nav-collapsed', c ? '0' : '1');
      } catch {
        /* storage blocked */
      }
      return !c;
    });

  const current =
    groups.flatMap((g) => g.items).find((i) => isActive(pathname, i.href))?.label ??
    brand;

  // Close the drawer on navigation.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setOpen(false);
  }, [pathname]);

  // Esc, focus trap, body scroll lock, focus restore.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const root = drawerRef.current;
    const focusables = () =>
      Array.from(root?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? []);
    focusables()[0]?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const f = focusables();
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    const toggle = toggleRef.current;
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      toggle?.focus();
    };
  }, [open]);

  return (
    <div className="flex h-dvh overflow-hidden bg-white">
      <a
        href="#konten"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-lg focus:bg-brand-600 focus:px-3 focus:py-2 focus:text-white"
      >
        {t('shell.skip')}
      </a>

      {/* Desktop sidebar (collapsible to an icon rail) */}
      <aside
        className={`hidden shrink-0 flex-col bg-ink-950 text-white transition-[width] duration-200 motion-reduce:transition-none lg:flex ${
          collapsed ? 'w-[4.5rem]' : 'w-64'
        }`}
      >
        <div className={`flex h-14 shrink-0 items-center border-b border-white/10 ${collapsed ? 'justify-center px-2' : 'px-4'}`}>
          {collapsed ? <BrandMark /> : <Brand name={brand} host={host} />}
        </div>
        <div className={`flex-1 overflow-y-auto py-5 ${collapsed ? 'px-2' : 'px-3'}`}>
          <NavLinks groups={groups} collapsed={collapsed} />
        </div>
        <div className={`border-t border-white/10 ${collapsed ? 'flex justify-center p-3' : 'p-4'}`}>
          {collapsed ? (
            <span
              title={`${username} (${role})`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white uppercase"
            >
              {username.slice(0, 1)}
            </span>
          ) : (
            <UserChip username={username} role={role} dark />
          )}
        </div>
      </aside>

      {/* Mobile drawer */}
      <div
        className={`fixed inset-0 z-50 lg:hidden ${open ? '' : 'pointer-events-none invisible'}`}
      >
        <div
          onClick={close}
          className={`absolute inset-0 bg-black/60 transition-opacity motion-reduce:transition-none ${
            open ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          ref={drawerRef}
          id="drawer-menu"
          role="dialog"
          aria-modal="true"
          aria-label={t('shell.drawer')}
          className={`absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-ink-950 text-white shadow-2xl transition-transform duration-200 motion-reduce:transition-none ${
            open ? 'translate-x-0' : '-translate-x-full'
          }`}
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 pr-2 pl-4">
            <Brand name={brand} host={host} />
            <button
              type="button"
              onClick={close}
              aria-label={t('shell.close_menu')}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-neutral-300 hover:bg-white/10"
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-3 py-5">
            <NavLinks groups={groups} onNavigate={close} />
          </div>
          <div className="border-t border-white/10 p-4">
            <UserChip username={username} role={role} dark />
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-2 sm:px-4">
          <button
            ref={toggleRef}
            type="button"
            onClick={() => setOpen(true)}
            aria-label={t('shell.open_menu')}
            aria-expanded={open}
            aria-controls="drawer-menu"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-950 hover:bg-neutral-100 lg:hidden"
          >
            <Icon name="menu" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t('shell.show_sidebar') : t('shell.hide_sidebar')}
            title={collapsed ? t('shell.show_sidebar') : t('shell.hide_sidebar')}
            aria-pressed={collapsed}
            className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl text-ink-950 hover:bg-neutral-100 lg:inline-flex"
          >
            <Icon name={collapsed ? 'panelRight' : 'panelLeft'} />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <div className="truncate text-sm font-bold text-ink-950 lg:font-semibold lg:text-neutral-600">
              {current}
            </div>
          </div>
          <div className="hidden items-center gap-3 sm:flex">
            <UserChip username={username} role={role} />
          </div>
          <LanguageSwitcher />
          <LogoutButton />
        </header>
        <main
          id="konten"
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto bg-neutral-50 p-4 focus:outline-none sm:p-6"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

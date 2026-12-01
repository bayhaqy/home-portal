'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { NavIcon } from './Icons';
import { useT } from '@/lib/i18n/client';

export interface NavLinkItem {
  href: string;
  label: string;
}
export interface NavGroup {
  title: string | null;
  items: NavLinkItem[];
}

export function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  if (href === '/remote/desktop' && pathname.startsWith('/remote/rdp')) return true;
  return pathname === href || pathname.startsWith(href + '/');
}

export default function NavLinks({
  groups,
  onNavigate,
  collapsed = false,
}: {
  groups: NavGroup[];
  onNavigate?: () => void;
  /** Icon-only rail (desktop sidebar minimized). */
  collapsed?: boolean;
}) {
  const pathname = usePathname() ?? '/';
  const t = useT();
  return (
    <nav aria-label={t('nav.main_menu')} className="space-y-5">
      {groups.map((g, gi) => (
        <div key={g.title ?? gi}>
          {g.title && collapsed && gi > 0 && <div className="mx-3 mb-2 border-t border-white/10" />}
          {g.title && !collapsed && (
            <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
              {g.title}
            </div>
          )}
          <ul className="space-y-0.5">
            {g.items.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    title={collapsed ? item.label : undefined}
                    className={`relative flex min-h-11 items-center gap-3 rounded-xl text-sm font-medium transition-colors ${collapsed ? 'justify-center px-0' : 'px-3'} ${
                      active
                        ? 'bg-white/10 text-white'
                        : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {active && (
                      <span className="absolute top-2 bottom-2 left-0 w-1 rounded-r-full bg-brand-500" />
                    )}
                    <NavIcon
                      href={item.href}
                      className={`h-5 w-5 ${active ? 'text-brand-400' : 'text-neutral-400'}`}
                    />
                    {!collapsed && item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

import type { ReactNode } from 'react';
import type { AuditCategory, AuditSeverity } from '@/lib/audit';
import type { TFn } from '@/lib/i18n/core';

export function categoryLabel(t: TFn, c: AuditCategory): string {
  switch (c) {
    case 'auth': return t('audit.cat.auth');
    case 'user': return t('audit.cat.user');
    case 'app': return t('audit.cat.app');
    case 'terminal': return t('audit.cat.terminal');
    case 'desktop': return t('audit.cat.desktop');
    case 'security': return t('audit.cat.security');
    case 'hermes': return t('audit.cat.hermes');
    case 'web': return t('audit.cat.web');
    case 'vault': return t('audit.cat.vault');
    default: return t('audit.cat.system');
  }
}

const ICON_PATH: Record<AuditCategory, ReactNode> = {
  vault: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 8.5V7M12 17v-1.5M15.5 12H17M7 12h1.5M7 20v1.5M17 20v1.5" />
    </>
  ),
  web: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" />
    </>
  ),
  auth: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
    </>
  ),
  app: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 10l3 2-3 2M13 15h4" />
    </>
  ),
  desktop: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 21h8M12 16v5" />
    </>
  ),
  security: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />,
  system: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" />
    </>
  ),
  hermes: (
    <>
      <path d="M12 3a8 8 0 100 16h1l4 3v-4a8 8 0 00-5-15z" />
      <path d="M9 11h6" />
    </>
  ),
};

export function CategoryIcon({ category }: { category: AuditCategory }) {
  const cat = ICON_PATH[category] ? category : 'system';
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0 text-neutral-500"
    >
      {ICON_PATH[cat]}
    </svg>
  );
}

export function SeverityBadge({ severity, t }: { severity: AuditSeverity; t: TFn }) {
  if (severity === 'critical') return <span className="badge-red">{t('audit.sev.critical')}</span>;
  if (severity === 'warning') return <span className="badge-amber">{t('audit.sev.warning')}</span>;
  return <span className="badge-gray">{t('audit.sev.info')}</span>;
}

export function formatTime(iso: string | null | undefined, tag = 'en-GB'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(tag, {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatDuration(startIso: string, endIso: string | null, locale: 'en' | 'id' = 'id'): string {
  const u = locale === 'en' ? { s: 's', m: 'm', h: 'h', active: 'Active' } : { s: 'dtk', m: 'mnt', h: 'jam', active: 'Aktif' };
  if (!endIso) return u.active;
  const s = Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 1000));
  if (s < 60) return `${s} ${u.s}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${u.m} ${s % 60} ${u.s}`;
  const h = Math.floor(m / 60);
  return `${h} ${u.h} ${m % 60} ${u.m}`;
}

export function formatBytes(n: number): string {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

/** Responsive table classes: stacked cards below sm, real table from sm. */
export const RT = {
  table: 'table block sm:table',
  thead: 'hidden sm:table-header-group',
  tbody: 'block sm:table-row-group',
  tr: 'block rounded-xl border border-neutral-200 p-3 mb-3 sm:mb-0 sm:table-row sm:rounded-none sm:border-0 sm:p-0',
  td: 'flex justify-between gap-3 border-0! py-1 sm:table-cell sm:border-b! sm:py-2 before:text-xs before:font-medium before:text-neutral-500 before:content-[attr(data-label)] sm:before:content-none',
};

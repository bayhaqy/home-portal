import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { NAV, canAccess } from '@/lib/rbac';
import { listAudit, type AuditEntry } from '@/lib/audit';
import { formatBytes, formatUptime, getSystemStats } from '@/lib/system';
import { Icon, NavIcon } from './components/Icons';
import { brandName } from '@/lib/brand';
import { featureOn } from '@/lib/features';
import { getLocale } from '@/lib/i18n/server';
import { intlTag, makeT, type Locale, type MessageKey, type TFn } from '@/lib/i18n/core';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: makeT(await getLocale())('home.title') };
}

const DESCRIPTIONS: Record<string, MessageKey> = {
  '/remote/terminal': 'home.desc.terminal',
  '/remote/desktop': 'home.desc.desktop',
  '/remote/rdp': 'home.desc.desktop',
  '/camera': 'home.desc.camera',
  '/trading': 'home.desc.trading',
  '/power': 'power.desc',
  '/applications': 'home.desc.applications',
  '/audit': 'home.desc.audit',
  '/users': 'home.desc.users',
  '/settings': 'home.desc.settings',
};

const NAV_LABELS: Record<string, MessageKey> = {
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

const PROMINENT = new Set(['/remote/terminal', '/remote/desktop']);

function greeting(t: TFn, locale: Locale): { text: string; date: string } {
  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(now),
  ) % 24;
  const text =
    hour < 11
      ? t('home.greet.morning')
      : hour < 15
        ? t('home.greet.noon')
        : hour < 18
          ? t('home.greet.afternoon')
          : t('home.greet.night');
  const date = new Intl.DateTimeFormat(intlTag(locale), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  }).format(now);
  return { text, date };
}

function fmtWib(iso: string, locale: Locale): string {
  const s = /[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat(intlTag(locale), {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Jakarta',
    }).format(d) + ' WIB'
  );
}

function Meter({ label, percent, detail }: { label: string; percent: number | null; detail: string }) {
  const p = percent ?? 0;
  const tone = p >= 90 ? 'bg-brand-600' : p >= 70 ? 'bg-amber-500' : 'bg-ink-950';
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-ink-950">{label}</span>
        <span className="text-neutral-600">{detail}</span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-neutral-100"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

export default async function HomePage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user) redirect('/login');

  const tiles = NAV.filter(
    (item) => item.href !== '/' && (item.perm === null || canAccess(user.role, item.perm)),
  );
  const prominent = tiles.filter((t) => PROMINENT.has(t.href));
  const rest = tiles.filter((t) => !PROMINENT.has(t.href));

  const sys = await getSystemStats();
  let activity: AuditEntry[] = [];
  if (user.role === 'admin') {
    try {
      activity = listAudit(8);
    } catch {
      activity = [];
    }
  }
  const g = greeting(t, locale);
  const label = (item: { href: string; label: string }) =>
    NAV_LABELS[item.href] ? t(NAV_LABELS[item.href]) : item.label;
  const desc = (href: string) => (DESCRIPTIONS[href] ? t(DESCRIPTIONS[href]) : '');
  const memPct = Math.round((sys.memUsedBytes / sys.memTotalBytes) * 100);
  const diskPct =
    sys.diskFreeBytes !== null && sys.diskTotalBytes
      ? Math.round(((sys.diskTotalBytes - sys.diskFreeBytes) / sys.diskTotalBytes) * 100)
      : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <section className="relative overflow-hidden rounded-2xl bg-ink-950 p-5 text-white sm:p-7">
        <div className="absolute -top-16 -right-16 h-48 w-48 rounded-full bg-brand-600/30 blur-2xl" aria-hidden="true" />
        <p className="relative text-sm text-neutral-300">{g.date}</p>
        <h1 className="relative mt-1 text-2xl font-bold tracking-tight sm:text-3xl">
          {g.text}, <span className="text-brand-400">{user.username}</span>
        </h1>
        <p className="relative mt-1 text-sm text-neutral-300">
          {t('home.signed_in')} <span className="font-semibold text-white">{user.role}</span> {t('home.at')} {brandName()}
        </p>
      </section>

      {prominent.length > 0 && (
        <section aria-label={t('home.quick')} className="grid gap-4 sm:grid-cols-2">
          {prominent.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group flex min-h-28 items-center gap-4 rounded-2xl bg-brand-600 p-5 text-white shadow-sm transition hover:bg-brand-700 active:bg-brand-800"
            >
              <span className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/15">
                <NavIcon href={item.href} className="h-7 w-7" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-lg font-bold">{label(item)}</span>
                <span className="mt-0.5 block text-sm text-brand-50">{desc(item.href)}</span>
              </span>
              <Icon name="arrow" className="h-5 w-5 shrink-0 transition-transform group-hover:translate-x-1" />
            </Link>
          ))}
        </section>
      )}

      {rest.length > 0 && (
        <section aria-label={t('home.menu')} className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-3">
          {rest.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group flex min-h-20 items-center gap-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm transition hover:border-brand-600"
            >
              <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-ink-950 group-hover:bg-brand-50 group-hover:text-brand-700">
                <NavIcon href={item.href} className="h-6 w-6" />
              </span>
              <span className="min-w-0">
                <span className="block font-semibold text-ink-950">{label(item)}</span>
                <span className="mt-0.5 block text-sm text-neutral-600">{desc(item.href)}</span>
              </span>
            </Link>
          ))}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="card lg:col-span-3" aria-labelledby="pc-status">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="pc-status" className="card-title">{t('home.pc_status')}</h2>
              <p className="card-sub">{sys.hostname} · {sys.platform}</p>
            </div>
            <span className="badge-green">Online</span>
          </div>
          <div className="mt-5 space-y-4">
            <Meter
              label="CPU"
              percent={sys.cpuPercent}
              detail={sys.cpuPercent === null ? 'n/a' : `${sys.cpuPercent}% · ${sys.cpuCount} core`}
            />
            <Meter
              label="RAM"
              percent={memPct}
              detail={`${formatBytes(sys.memUsedBytes)} / ${formatBytes(sys.memTotalBytes)}`}
            />
            <Meter
              label={`Disk ${sys.diskPath}`}
              percent={diskPct}
              detail={
                sys.diskFreeBytes !== null && sys.diskTotalBytes !== null
                  ? t('home.disk_free', { free: formatBytes(sys.diskFreeBytes), total: formatBytes(sys.diskTotalBytes) })
                  : 'n/a'
              }
            />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-neutral-100 pt-4 text-sm">
            <div>
              <dt className="text-xs text-neutral-500">Uptime</dt>
              <dd className="font-semibold">{formatUptime(sys.uptimeSec)}</dd>
            </div>
            <div>
              <dt className="text-xs text-neutral-500">Node.js</dt>
              <dd className="font-semibold">{sys.nodeVersion}</dd>
            </div>
          </dl>
        </section>

        <section className="card lg:col-span-2" aria-labelledby="status-notes">
          <h2 id="status-notes" className="card-title">{t('home.notes')}</h2>
          <ul className="mt-3 space-y-2.5 text-sm text-neutral-700">
            {[
              t('home.note.running', { port: Number(process.env.HOME_PORT) || 3101 }),
              ...(featureOn('trading') ? [t('home.note.trading')] : []),
            ].map((t) => (
              <li key={t} className="flex gap-2.5">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {user.role === 'admin' && (
        <section className="card" aria-labelledby="recent">
          <div className="flex items-center justify-between gap-3">
            <h2 id="recent" className="card-title">{t('home.recent')}</h2>
            <Link href="/audit" className="text-sm font-semibold text-brand-700 hover:underline">
              {t('home.view_all')}
            </Link>
          </div>
          {activity.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-500">{t('home.no_activity')}</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100">
              {activity.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                  <span className="badge-gray w-fit">{a.action}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-neutral-800">
                    <span className="font-semibold">{a.username ?? '—'}</span>
                    {a.detail ? <span className="text-neutral-600"> · {a.detail}</span> : null}
                  </span>
                  <span className="text-xs text-neutral-500">
                    {fmtWib(a.created_at, locale)}
                    {a.ip ? ` · ${a.ip}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

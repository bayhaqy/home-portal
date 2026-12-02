import Link from 'next/link';
import { cookies } from 'next/headers';
import { getSessionUserFromCookie } from '@/lib/auth';
import { canAccess } from '@/lib/rbac';
import {
  AUDIT_CATEGORIES,
  AUDIT_SEVERITIES,
  auditSummary,
  filterFromParams,
  getRemoteSession,
  listRemoteSessions,
  maybePruneAudit,
  queryAudit,
  sessionCommands,
  type AuditEntry,
  type AuditCategory,
} from '@/lib/audit';
import { getRdpSessions } from '@/lib/rdp-audit';
import { describeUserAgent } from '@/lib/ua';
import { getLocale } from '@/lib/i18n/server';
import { intlTag, makeT, type Locale, type MessageKey, type TFn } from '@/lib/i18n/core';
import {
  categoryLabel,
  CategoryIcon,
  RT,
  SeverityBadge,
  formatBytes,
  formatDuration,
  formatTime,
} from './ui';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;
type Tab = 'activity' | 'remote' | 'rdp' | 'security';
const TABS: { id: Tab; label: MessageKey }[] = [
  { id: 'activity', label: 'audit.tab.activity' },
  { id: 'remote', label: 'audit.tab.remote' },
  { id: 'rdp', label: 'audit.tab.rdp' },
  { id: 'security', label: 'audit.tab.security' },
];

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function href(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `/audit?${s}` : '/audit';
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = await getLocale();
  const t = makeT(locale);
  const cookieStore = await cookies();
  const user = getSessionUserFromCookie(cookieStore.get('home_session')?.value ?? null);
  if (!user || !canAccess(user.role, 'audit')) {
    return <p className="text-sm text-brand-700">{t('audit.denied')}</p>;
  }

  maybePruneAudit();

  const raw = await searchParams;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) {
    const val = first(v);
    if (val !== undefined) sp.set(k, val);
  }
  const tab: Tab = (TABS.find((tb) => tb.id === sp.get('tab'))?.id ?? 'activity') as Tab;
  const pageNo = Math.max(1, Math.min(100000, Number.parseInt(sp.get('page') ?? '1', 10) || 1));
  const summary = auditSummary();

  const cards: { label: string; value: number; tone: 'red' | 'dark' | 'plain' }[] = [
    { label: t('audit.card.failed_logins'), value: summary.failedLogins24h, tone: summary.failedLogins24h > 0 ? 'red' : 'plain' },
    { label: t('audit.card.lockouts'), value: summary.lockouts24h, tone: summary.lockouts24h > 0 ? 'red' : 'plain' },
    { label: t('audit.card.active_remote'), value: summary.activeRemote, tone: summary.activeRemote > 0 ? 'dark' : 'plain' },
    { label: t('audit.card.elevated'), value: summary.elevated7d, tone: 'plain' },
    { label: t('audit.card.warnings'), value: summary.warnings7d, tone: summary.warnings7d > 0 ? 'red' : 'plain' },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">{t('audit.title')}</h1>
        <p className="page-sub">{t('audit.sub')}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cards.map((c) => (
          <div key={c.label} className="card p-4! sm:p-4!">
            <div
              className={
                'text-2xl font-bold ' +
                (c.tone === 'red' ? 'text-brand-600' : 'text-ink-950')
              }
            >
              {c.value}
            </div>
            <div className="mt-1 text-xs text-neutral-500">{c.label}</div>
          </div>
        ))}
      </div>

      <nav className="flex gap-1 overflow-x-auto border-b border-neutral-200" aria-label={t('audit.tabs')}>
        {TABS.map((tb) => (
          <Link
            key={tb.id}
            href={href({ tab: tb.id === 'activity' ? undefined : tb.id })}
            className={
              'inline-flex min-h-11 shrink-0 items-center border-b-2 px-4 text-sm font-semibold ' +
              (tab === tb.id
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-neutral-500 hover:text-ink-950')
            }
            aria-current={tab === tb.id ? 'page' : undefined}
          >
            {t(tb.label)}
          </Link>
        ))}
      </nav>

      {(tab === 'activity' || tab === 'security') && <ActivityTab tab={tab} sp={sp} pageNo={pageNo} t={t} locale={locale} />}
      {tab === 'remote' && <RemoteTab sessionId={sp.get('session')} pageNo={pageNo} t={t} locale={locale} />}
      {tab === 'rdp' && <RdpTab t={t} locale={locale} />}
    </div>
  );
}

// ------------------------------------------------------------- activity/security

function ActivityTab({ tab, sp, pageNo, t, locale }: { tab: Tab; sp: URLSearchParams; pageNo: number; t: TFn; locale: Locale }) {
  const filter = filterFromParams(sp);
  filter.securityOnly = tab === 'security';
  const { rows, total } = queryAudit(filter, PAGE_SIZE, (pageNo - 1) * PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const keep = {
    tab: tab === 'activity' ? undefined : tab,
    category: sp.get('category') ?? undefined,
    severity: sp.get('severity') ?? undefined,
    user: sp.get('user') ?? undefined,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    q: sp.get('q') ?? undefined,
  };
  const exportQs = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...keep, tab })) if (v) exportQs.set(k, String(v));

  return (
    <section className="space-y-4">
      <form method="get" action="/audit" className="card space-y-3">
        {tab !== 'activity' && <input type="hidden" name="tab" value={tab} />}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tab === 'activity' && (
            <div>
              <label className="label" htmlFor="f-category">{t('audit.f.category')}</label>
              <select id="f-category" name="category" defaultValue={keep.category ?? ''} className="input">
                <option value="">{t('audit.f.all')}</option>
                {AUDIT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{categoryLabel(t, c)}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="label" htmlFor="f-severity">{t('audit.f.severity')}</label>
            <select id="f-severity" name="severity" defaultValue={keep.severity ?? ''} className="input">
              <option value="">{t('audit.f.all')}</option>
              {AUDIT_SEVERITIES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="f-user">{t('audit.f.user')}</label>
            <input id="f-user" name="user" defaultValue={keep.user ?? ''} className="input" maxLength={64} />
          </div>
          <div>
            <label className="label" htmlFor="f-q">{t('audit.f.search')}</label>
            <input id="f-q" name="q" defaultValue={keep.q ?? ''} className="input" maxLength={100} />
          </div>
          <div>
            <label className="label" htmlFor="f-from">{t('audit.f.from')}</label>
            <input id="f-from" type="date" name="from" defaultValue={keep.from ?? ''} className="input" />
          </div>
          <div>
            <label className="label" htmlFor="f-to">{t('audit.f.to')}</label>
            <input id="f-to" type="date" name="to" defaultValue={keep.to ?? ''} className="input" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary">{t('audit.f.apply')}</button>
          <Link href={href({ tab: keep.tab })} className="btn-outline">{t('audit.f.reset')}</Link>
          <a href={`/api/audit/export?${exportQs.toString()}`} className="btn-outline sm:ml-auto">
            {t('audit.f.export')}
          </a>
        </div>
      </form>

      <div className="card p-0! sm:p-0!">
        <div className="flex items-center justify-between px-4 py-3 text-sm text-neutral-500">
          <span>{t('audit.events', { n: total.toLocaleString(intlTag(locale)) })}</span>
          <span>{t('audit.page_of', { page: pageNo, pages })}</span>
        </div>
        {rows.length === 0 ? (
          <p className="border-t border-neutral-100 px-4 py-10 text-center text-sm text-neutral-500">
            {t('audit.none')}
          </p>
        ) : (
          <ul className="divide-y divide-neutral-100 border-t border-neutral-100">
            {rows.map((e) => (
              <EventRow key={e.id} e={e} t={t} locale={locale} />
            ))}
          </ul>
        )}
      </div>

      <Pager pageNo={pageNo} pages={pages} t={t} make={(p) => href({ ...keep, page: p > 1 ? p : undefined })} />
    </section>
  );
}

function EventRow({ e, t, locale }: { e: AuditEntry; t: TFn; locale: Locale }) {
  const tag = intlTag(locale);
  const cat = (AUDIT_CATEGORIES as string[]).includes(e.category) ? e.category : ('system' as AuditCategory);
  return (
    <li>
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 hover:bg-neutral-50 sm:grid sm:grid-cols-[10rem_7rem_6rem_minmax(0,1fr)_8rem] [&::-webkit-details-marker]:hidden">
          <span className="text-xs text-neutral-500">{formatTime(e.created_at, tag)}</span>
          <span className="flex items-center gap-1.5 text-sm">
            <CategoryIcon category={cat} />
            {categoryLabel(t, cat)}
          </span>
          <span><SeverityBadge severity={e.severity} t={t} /></span>
          <span className="min-w-0 break-words text-sm">
            <code className="rounded bg-neutral-100 px-1 text-xs">{e.action}</code>
            {e.detail ? <span className="ml-2 text-neutral-600">{e.detail.slice(0, 120)}</span> : null}
          </span>
          <span className="truncate text-sm font-medium">{e.username ?? '—'}</span>
        </summary>
        <dl className="grid gap-x-4 gap-y-1 bg-neutral-50 px-4 py-3 text-sm sm:grid-cols-[8rem_1fr]">
          <dt className="text-neutral-500">{t('audit.detail')}</dt>
          <dd className="break-words whitespace-pre-wrap">{e.detail ?? '—'}</dd>
          <dt className="text-neutral-500">IP</dt>
          <dd>{e.ip ?? '—'}</dd>
          <dt className="text-neutral-500">{t('audit.device')}</dt>
          <dd className="break-words">
            {describeUserAgent(e.user_agent, t('ua.unknown'))}
            {e.user_agent ? <span className="block text-xs text-neutral-500">{e.user_agent}</span> : null}
          </dd>
          <dt className="text-neutral-500">{t('audit.remote_session')}</dt>
          <dd className="break-all">
            {e.session_ref ? (
              <Link className="text-brand-700 underline" href={href({ tab: 'remote', session: e.session_ref })}>
                {e.session_ref}
              </Link>
            ) : (
              '—'
            )}
          </dd>
          <dt className="text-neutral-500">ID</dt>
          <dd>#{e.id}</dd>
        </dl>
      </details>
    </li>
  );
}

function Pager({ pageNo, pages, make, t }: { pageNo: number; pages: number; make: (p: number) => string; t: TFn }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-3">
      {pageNo > 1 ? (
        <Link href={make(pageNo - 1)} className="btn-outline">{t('audit.prev')}</Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-neutral-500">{pageNo} / {pages}</span>
      {pageNo < pages ? (
        <Link href={make(pageNo + 1)} className="btn-outline">{t('audit.next')}</Link>
      ) : (
        <span />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ remote

function RemoteTab({ sessionId, pageNo, t, locale }: { sessionId: string | null; pageNo: number; t: TFn; locale: Locale }) {
  const tag = intlTag(locale);
  const { rows, total } = listRemoteSessions(PAGE_SIZE, (pageNo - 1) * PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const selected = sessionId && sessionId.length <= 100 ? getRemoteSession(sessionId) : null;
  const commands = selected ? sessionCommands(selected.id) : [];

  return (
    <section className="space-y-4">
      {sessionId && (
        <div className="card">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="card-title">{t('audit.cmds_title')}</h2>
            <Link href={href({ tab: 'remote', page: pageNo > 1 ? pageNo : undefined })} className="btn-ghost btn-sm ml-auto">
              {t('audit.close')}
            </Link>
          </div>
          {!selected ? (
            <p className="card-sub">{t('audit.session_missing')}</p>
          ) : (
            <>
              <p className="card-sub break-all">
                {selected.username ?? '—'} · {selected.kind} · {formatTime(selected.started_at, tag)} ·{' '}
                {selected.id}
              </p>
              {selected.kind !== 'terminal' ? (
                <p className="mt-3 text-sm text-neutral-500">{t('audit.desktop_no_cmds')}</p>
              ) : commands.length === 0 ? (
                <p className="mt-3 text-sm text-neutral-500">{t('audit.no_cmds')}</p>
              ) : (
                <ol className="mt-3 max-h-96 space-y-1 overflow-auto rounded-xl bg-ink-950 p-3 font-mono text-xs text-neutral-100">
                  {commands.map((c) => (
                    <li key={c.id} className="break-all">
                      <span className="text-neutral-500">{formatTime(c.created_at, tag)}</span>{' '}
                      <span className="text-brand-300">$</span> {c.detail}
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="card text-center text-sm text-neutral-500">{t('audit.no_remote')}</p>
      ) : (
        <div className="sm:card">
          <table className={RT.table}>
            <thead className={RT.thead}>
              <tr>
                <th>{t('audit.col.kind')}</th>
                <th>{t('audit.col.user')}</th>
                <th>{t('audit.col.shell')}</th>
                <th>{t('audit.col.ip')}</th>
                <th>{t('audit.col.start')}</th>
                <th>{t('audit.col.duration')}</th>
                <th>{t('audit.col.data')}</th>
                <th>{t('audit.col.ended')}</th>
              </tr>
            </thead>
            <tbody className={RT.tbody}>
              {rows.map((s) => (
                <tr key={s.id} className={RT.tr + (s.id === sessionId ? ' border-brand-600!' : '')}>
                  <td className={RT.td} data-label={t('audit.col.kind')}>
                    <Link
                      href={href({ tab: 'remote', session: s.id, page: pageNo > 1 ? pageNo : undefined })}
                      className="font-semibold text-brand-700 underline"
                    >
                      {s.kind === 'terminal' ? t('audit.kind.terminal') : t('audit.kind.desktop')}
                    </Link>
                  </td>
                  <td className={RT.td} data-label={t('audit.col.user')}>
                    <span className="font-medium">{s.username ?? '—'}</span>
                  </td>
                  <td className={RT.td} data-label="Shell">
                    <span>
                      {s.shell ?? '—'}{' '}
                      {s.elevated ? <span className="badge-red">Administrator</span> : null}
                    </span>
                  </td>
                  <td className={RT.td} data-label="IP"><span>{s.ip ?? '—'}</span></td>
                  <td className={RT.td} data-label={t('audit.col.start_short')}><span>{formatTime(s.started_at, tag)}</span></td>
                  <td className={RT.td} data-label={t('audit.col.duration')}>
                    {s.ended_at ? (
                      <span>{formatDuration(s.started_at, s.ended_at, locale)}</span>
                    ) : (
                      <span className="badge-green">{t('audit.active')}</span>
                    )}
                  </td>
                  <td className={RT.td} data-label={t('audit.col.data_short')}>
                    <span>{formatBytes(s.bytes_in)} / {formatBytes(s.bytes_out)}</span>
                  </td>
                  <td className={RT.td} data-label={t('audit.col.ended')}><span>{s.end_reason ?? (s.ended_at ? '—' : '')}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager pageNo={pageNo} pages={pages} t={t} make={(p) => href({ tab: 'remote', page: p > 1 ? p : undefined })} />
    </section>
  );
}

// --------------------------------------------------------------------- rdp

async function RdpTab({ t, locale }: { t: TFn; locale: Locale }) {
  const tag = intlTag(locale);
  const rdp = await getRdpSessions();
  return (
    <section className="card">
      <h2 className="card-title">{t('audit.rdp.title')}</h2>
      <p className="card-sub">{t('audit.rdp.sub')}</p>
      <div className="mt-4">
        {!rdp.available ? (
          <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-500">
            {t('audit.rdp.unavailable')}
          </p>
        ) : rdp.events.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-4 py-6 text-center text-sm text-neutral-500">
            {t('audit.rdp.none')}
          </p>
        ) : (
          <table className={RT.table}>
            <thead className={RT.thead}>
              <tr>
                <th>{t('audit.rdp.col.time')}</th>
                <th>{t('audit.col.user')}</th>
                <th>{t('audit.rdp.col.event')}</th>
                <th>{t('audit.rdp.col.src_ip')}</th>
                <th>{t('audit.rdp.col.event_id')}</th>
              </tr>
            </thead>
            <tbody className={RT.tbody}>
              {rdp.events.map((e, i) => (
                <tr key={i} className={RT.tr}>
                  <td className={RT.td} data-label={t('audit.rdp.col.time_short')}><span>{formatTime(e.time, tag)}</span></td>
                  <td className={RT.td} data-label={t('audit.col.user')}><span className="font-medium">{e.user || '—'}</span></td>
                  <td className={RT.td} data-label={t('audit.rdp.col.event')}><span>{e.kind}</span></td>
                  <td className={RT.td} data-label="IP"><span>{e.ip || '—'}</span></td>
                  <td className={RT.td} data-label={t('audit.rdp.col.event_id')}><span className="text-neutral-500">{e.eventId}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

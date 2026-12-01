'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AppEntry, AppStatus, DiscoveredApp } from '@/lib/apps';
import { useT } from '@/lib/i18n/client';
import type { TFn } from '@/lib/i18n/core';

type Form = { id: number | null; name: string; url: string; description: string; category: string };
const EMPTY: Form = { id: null, name: '', url: '', description: '', category: '' };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function StatusBadge({ s, t }: { s: AppStatus | undefined; t: TFn }) {
  if (!s) return <span className="badge-gray">{t('apps.checking')}</span>;
  if (s.state === 'online')
    return <span className="badge-green">Online{s.ms != null ? ` · ${s.ms} ms` : ''}</span>;
  if (s.state === 'offline') return <span className="badge-red">Offline</span>;
  return <span className="badge-gray">{t('apps.unknown')}</span>;
}

export default function ApplicationsClient({
  initialApps,
  initialDiscovered,
  isAdmin,
}: {
  initialApps: AppEntry[];
  initialDiscovered: DiscoveredApp[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const [statuses, setStatuses] = useState<Record<string, AppStatus>>({});
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (force: boolean) => {
    setLoadingStatus(true);
    try {
      const res = await fetch(`/api/applications/status${force ? '?force=1' : ''}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { statuses: Record<string, AppStatus> };
        setStatuses(data.statuses);
      }
    } catch {
      /* keep old statuses */
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void refresh(false);
    const t = setInterval(() => void refresh(false), 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  const categories = useMemo(
    () => [...new Set(initialApps.map((a) => a.category).filter((c): c is string => !!c))].sort(),
    [initialApps],
  );

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    return initialApps.filter((a) => {
      if (cat && a.category !== cat) return false;
      if (!term) return true;
      return `${a.name} ${a.url} ${a.description ?? ''} ${a.category ?? ''}`.toLowerCase().includes(term);
    });
  }, [initialApps, q, cat]);

  async function call(url: string, method: string, body?: unknown): Promise<boolean> {
    setError('');
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || t('apps.request_failed'));
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError(t('apps.no_connect'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const payload = {
      name: form.name,
      url: form.url,
      description: form.description,
      category: form.category,
    };
    const ok =
      form.id == null
        ? await call('/api/applications', 'POST', payload)
        : await call(`/api/applications/${form.id}`, 'PATCH', payload);
    if (ok) setForm(null);
  }

  async function remove(a: AppEntry) {
    if (!window.confirm(t('apps.confirm_delete', { name: a.name }))) return;
    await call(`/api/applications/${a.id}`, 'DELETE');
  }

  async function copy(a: AppEntry) {
    try {
      await navigator.clipboard.writeText(a.url);
      setCopied(a.id);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      window.prompt(t('apps.copy_prompt'), a.url);
    }
  }

  const filtering = q.trim() !== '' || cat !== '';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('apps.search')}
          aria-label={t('apps.search_label')}
          className="input sm:max-w-xs"
        />
        {categories.length > 0 && (
          <select
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            aria-label={t('apps.filter_cat')}
            className="input sm:max-w-[12rem]"
          >
            <option value="">{t('apps.all_cats')}</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
        <div className="flex gap-2 sm:ml-auto">
          <button
            type="button"
            onClick={() => void refresh(true)}
            disabled={loadingStatus}
            className="btn-outline min-h-11 flex-1 sm:flex-none"
          >
            {loadingStatus ? t('apps.checking') : t('apps.refresh')}
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setForm({ ...EMPTY });
              }}
              className="btn-primary min-h-11 flex-1 sm:flex-none"
            >
              {t('apps.add')}
            </button>
          )}
        </div>
      </div>

      {error && !form && (
        <p role="alert" className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-brand-800">
          {error}
        </p>
      )}

      {isAdmin && form && (
        <form onSubmit={save} className="card">
          <h2 className="card-title">{form.id == null ? t('apps.form.add') : t('apps.form.edit')}</h2>
          <p className="card-sub">{t('apps.form.url_hint')}</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="an" className="label">{t('apps.form.name')}</label>
              <input id="an" value={form.name} maxLength={64} required className="input"
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label htmlFor="au" className="label">URL</label>
              <input id="au" inputMode="url" autoCapitalize="none" placeholder="https://app.example.com"
                value={form.url} required className="input"
                onChange={(e) => setForm({ ...form, url: e.target.value })} />
            </div>
            <div>
              <label htmlFor="ac" className="label">{t('apps.form.category')}</label>
              <input id="ac" value={form.category} maxLength={32} list="app-cats" className="input"
                onChange={(e) => setForm({ ...form, category: e.target.value })} />
              <datalist id="app-cats">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <label htmlFor="ad" className="label">{t('apps.form.description')}</label>
              <input id="ad" value={form.description} maxLength={300} className="input"
                onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
          </div>
          {error && (
            <p role="alert" className="mt-3 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-brand-800">
              {error}
            </p>
          )}
          <div className="mt-4 flex gap-2">
            <button className="btn-primary min-h-11" disabled={busy}>{t('common.save')}</button>
            <button type="button" className="btn-ghost min-h-11" onClick={() => setForm(null)}>{t('common.cancel')}</button>
          </div>
        </form>
      )}

      {visible.length === 0 && (
        <p className="card text-center text-sm text-neutral-600">
          {filtering ? t('apps.no_match') : t('apps.empty')}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((app, idx) => {
          const host = hostOf(app.url);
          const st = statuses[host];
          const isTcp = st?.kind === 'tcp';
          const orderIdx = initialApps.findIndex((x) => x.id === app.id);
          return (
            <div key={app.id} className="card flex flex-col !p-5">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ink-950 font-bold text-white uppercase"
                >
                  {app.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="card-title truncate">{app.name}</div>
                  <div className="truncate text-xs text-neutral-500">{host || app.url}</div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusBadge s={st} t={t} />
                {isTcp && <span className="badge-dark">TCP / RDP</span>}
                {app.category && <span className="badge-gray">{app.category}</span>}
              </div>
              {app.description ? <p className="card-sub">{app.description}</p> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                {isTcp ? (
                  <a href="/remote/desktop" className="btn-primary btn-sm min-h-11">
                    {t('apps.open_desktop')}
                  </a>
                ) : (
                  <a href={app.url} target="_blank" rel="noopener noreferrer" className="btn-primary btn-sm min-h-11">
                    {t('apps.open')}
                  </a>
                )}
                <button type="button" onClick={() => void copy(app)} className="btn-outline btn-sm min-h-11">
                  {copied === app.id ? t('apps.copied') : t('apps.copy')}
                </button>
              </div>
              {isAdmin && (
                <div className="mt-3 flex flex-wrap gap-2 border-t border-neutral-200 pt-3">
                  <button type="button" disabled={busy || filtering || orderIdx === 0}
                    aria-label={t('apps.move_up', { name: app.name })} title={filtering ? t('apps.clear_filter') : t('apps.up')}
                    onClick={() => void call('/api/applications/reorder', 'POST', { id: app.id, direction: 'up' })}
                    className="btn-ghost btn-sm min-h-11 min-w-11">↑</button>
                  <button type="button" disabled={busy || filtering || orderIdx === initialApps.length - 1}
                    aria-label={t('apps.move_down', { name: app.name })} title={filtering ? t('apps.clear_filter') : t('apps.down')}
                    onClick={() => void call('/api/applications/reorder', 'POST', { id: app.id, direction: 'down' })}
                    className="btn-ghost btn-sm min-h-11 min-w-11">↓</button>
                  <button type="button" className="btn-outline btn-sm min-h-11"
                    onClick={() => {
                      setError('');
                      setForm({
                        id: app.id,
                        name: app.name,
                        url: app.url,
                        description: app.description ?? '',
                        category: app.category ?? '',
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}>
                    {t('apps.edit')}
                  </button>
                  <button type="button" onClick={() => void remove(app)} disabled={busy}
                    className="btn-danger btn-sm min-h-11" data-idx={idx}>
                    {t('common.delete')}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {isAdmin && initialDiscovered.length > 0 && (
        <section className="space-y-3">
          <div>
            <h2 className="card-title">{t('apps.discovered')}</h2>
            <p className="card-sub">{t('apps.discovered_sub')}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {initialDiscovered.map((d) => {
              const st = statuses[d.hostname];
              return (
                <div key={d.hostname} className="card flex flex-col !p-5">
                  <div className="flex items-start gap-3">
                    <span aria-hidden="true"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-600 font-bold text-white uppercase">
                      {d.name.slice(0, 1)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="card-title truncate">{d.name}</div>
                      <div className="truncate text-xs text-neutral-500">{d.hostname}</div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <StatusBadge s={st} t={t} />
                    {d.kind === 'tcp' && <span className="badge-dark">TCP / RDP</span>}
                    <span className="badge-gray">{d.category}</span>
                  </div>
                  <p className="card-sub">{d.description}</p>
                  <button type="button" disabled={busy} className="btn-primary btn-sm mt-4 min-h-11 w-full sm:w-auto"
                    onClick={() =>
                      void call('/api/applications', 'POST', {
                        name: d.name,
                        url: d.url,
                        description: d.description,
                        category: d.category,
                      })
                    }>
                    {t('apps.add_discovered')}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

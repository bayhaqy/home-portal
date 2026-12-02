'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import { ItemForm, Generator } from './ItemForm';
import {
  ApiError,
  CodeInput,
  HermesShareSheet,
  Sheet,
  StepUpProvider,
  copyText,
  fmtDate,
  kindLabel,
  useVault,
  vapi,
  type FolderMeta,
  type ItemMeta,
  type Kind,
  type StatusInfo,
} from './shared';

export default function VaultClient() {
  const [lockTick, setLockTick] = useState(0);
  const onLocked = useCallback(() => setLockTick((t) => t + 1), []);
  return (
    <StepUpProvider onLocked={onLocked}>
      <VaultInner lockTick={lockTick} />
    </StepUpProvider>
  );
}

// ------------------------------------------------------------ lock screens

function Unauthenticated() {
  const t = useT();
  return (
    <div className="card space-y-3">
      <h2 className="card-title">{t('vault.unauth.title')}</h2>
      <p className="card-sub">
        {t('vault.unauth.intro')}
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-neutral-700">
        <li>{t('vault.unauth.s1')}</li>
        <li>
          {t('vault.unauth.s2a')} <span className="rounded bg-neutral-100 px-1 font-mono">bw login --apikey</span> {t('vault.unauth.s2b')}
        </li>
        <li>
          {t('vault.unauth.s3a')} <span className="font-mono">bw unlock</span> {t('vault.unauth.s3b')}
        </li>
        <li>{t('vault.unauth.s4')}</li>
      </ol>
    </div>
  );
}

function UnlockForm({ status, onUnlocked }: { status: StatusInfo; onUnlocked: () => void }) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await vapi('/api/vault/unlock', { method: 'POST', body: { password, totp } });
      setPassword('');
      setTotp('');
      onUnlocked();
    } catch (x) {
      setErr(x instanceof Error ? x.message : t('vault.unlock.failed'));
      setTotp('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card mx-auto max-w-md space-y-4" autoComplete="off">
      <div>
        <h2 className="card-title">{t('vault.locked_title')}</h2>
        <p className="card-sub">
          {t('vault.account')} <span className="font-semibold text-ink-950">{status.userEmail ?? '-'}</span>
          {status.lastSync ? ` · ${t('vault.last_sync')} ${fmtDate(status.lastSync)}` : ''}
        </p>
      </div>
      <div>
        <label className="label" htmlFor="u-pass">
          {t('vault.master_pw')}
        </label>
        <input
          id="u-pass"
          className="input"
          type="password"
          required
          autoComplete="off"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <CodeInput id="u-totp" value={totp} onChange={setTotp} />
      {err && (
        <p className="text-sm font-medium text-brand-700" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className="btn-primary w-full" disabled={busy || !password || totp.length !== 6}>
        {busy ? t('vault.unlocking') : t('vault.unlock')}
      </button>
      <p className="text-xs text-neutral-500">
        {t('vault.unlock_note')}
      </p>
    </form>
  );
}

// ------------------------------------------------------------------- icons

function KindIcon({ kind }: { kind: Kind }) {
  const p: Record<Kind, React.ReactNode> = {
    login: (
      <>
        <circle cx="8" cy="15" r="4" />
        <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
      </>
    ),
    note: (
      <>
        <path d="M6 3h9l4 4v14H6z" />
        <path d="M9 12h6M9 16h6" />
      </>
    ),
    card: (
      <>
        <rect x="3" y="6" width="18" height="12" rx="2" />
        <path d="M3 10h18M7 15h3" />
      </>
    ),
    identity: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="9" cy="11" r="2" />
        <path d="M6 16c.5-1.5 1.6-2.5 3-2.5s2.5 1 3 2.5M14 10h4M14 13h3" />
      </>
    ),
    ssh: <path d="M4 17l4-4-4-4M10 17h10" />,
  };
  return (
    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {p[kind]}
      </svg>
    </span>
  );
}

// ------------------------------------------------------------------- inner

type Filter = 'all' | 'fav' | 'hermes' | Kind;

function VaultInner({ lockTick }: { lockTick: number }) {
  const t = useT();
  const { call } = useVault();
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [items, setItems] = useState<ItemMeta[] | null>(null);
  const [folders, setFolders] = useState<FolderMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [folder, setFolder] = useState<string>('*');
  const [selId, setSelId] = useState<string | null>(null);
  const [form, setForm] = useState<{ item: ItemMeta | null } | null>(null);
  const [del, setDel] = useState<ItemMeta | null>(null);
  const [share, setShare] = useState<ItemMeta | null>(null);
  const [gen, setGen] = useState(false);
  const [busy, setBusy] = useState('');
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFlash = useCallback((m: string) => {
    setFlash(m);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(''), 6000);
  }, []);

  const loadStatus = useCallback(async (force = false) => {
    try {
      const s = await vapi<StatusInfo>(`/api/vault/status${force ? '?force=1' : ''}`);
      setStatus(s);
      if (s.status !== 'unlocked') {
        setItems(null);
        setSelId(null);
      }
      return s;
    } catch (e) {
      const s: StatusInfo = { status: 'error', error: e instanceof Error ? e.message : t('vault.status_failed') };
      setStatus(s);
      return s;
    }
  }, [t]);

  const loadItems = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError('');
      try {
        const r = await call<{ items: ItemMeta[]; folders: FolderMeta[] }>(`/api/vault/items${refresh ? '?refresh=1' : ''}`);
        setItems(r.items);
        setFolders(r.folders);
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'locked' || e.code === 'unauthenticated')) void loadStatus(true);
        else setError(e instanceof Error ? e.message : t('vault.items_failed'));
      } finally {
        setLoading(false);
      }
    },
    [call, loadStatus, t],
  );

  useEffect(() => {
    void (async () => {
      const s = await loadStatus(lockTick > 0);
      if (s.status === 'unlocked') void loadItems();
    })();
  }, [loadStatus, loadItems, lockTick]);

  // Detect server-side idle lock (status polling does not count as activity).
  useEffect(() => {
    const iv = setInterval(() => {
      void loadStatus();
    }, 60_000);
    return () => clearInterval(iv);
  }, [loadStatus]);

  const lock = async () => {
    setBusy('lock');
    try {
      await vapi('/api/vault/lock', { method: 'POST', body: {} });
    } catch {
      /* status below tells the truth */
    }
    setBusy('');
    setItems(null);
    setSelId(null);
    await loadStatus(true);
  };

  const sync = async () => {
    setBusy('sync');
    try {
      await call('/api/vault/sync', { method: 'POST', body: {} });
      await loadItems(true);
      showFlash(t('vault.synced'));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('vault.sync_failed'));
    } finally {
      setBusy('');
    }
  };

  const filtered = useMemo(() => {
    if (!items) return [];
    const s = q.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'fav' && !it.favorite) return false;
      if (filter === 'hermes' && !it.sharedWithHermes) return false;
      if (filter !== 'all' && filter !== 'fav' && filter !== 'hermes' && it.type !== filter) return false;
      if (folder !== '*' && (it.folderId ?? '') !== folder) return false;
      if (!s) return true;
      return (
        it.name.toLowerCase().includes(s) ||
        (it.username ?? '').toLowerCase().includes(s) ||
        it.uris.some((u) => u.display.toLowerCase().includes(s)) ||
        (it.folder ?? '').toLowerCase().includes(s)
      );
    });
  }, [items, q, filter, folder]);

  const selected = items?.find((i) => i.id === selId) ?? null;

  if (!status) return <p className="text-sm text-neutral-500">{t('vault.checking_status')}</p>;
  if (status.status === 'error') {
    return (
      <div className="card space-y-2">
        <h2 className="card-title">{t('vault.cli_unavailable')}</h2>
        <p className="card-sub">{status.error}</p>
        <button type="button" className="btn-outline btn-sm" onClick={() => void loadStatus(true)}>
          {t('vault.retry')}
        </button>
      </div>
    );
  }
  if (status.status === 'unauthenticated') return <Unauthenticated />;
  if (status.status === 'locked') {
    return (
      <UnlockForm
        status={status}
        onUnlocked={() => {
          showFlash(t('vault.unlocked_flash'));
          void loadStatus(true).then(() => loadItems());
        }}
      />
    );
  }

  const FILTERS: [Filter, string][] = [
    ['all', t('vault.filter.all')],
    ['fav', t('vault.filter.fav')],
    ['login', t('vault.filter.login')],
    ['note', t('vault.filter.note')],
    ['card', t('vault.filter.card')],
    ['identity', t('vault.filter.identity')],
    ['hermes', t('vault.filter.hermes')],
  ];

  return (
    <div className="space-y-3">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="badge-green">{t('vault.open')}</span>
        <span className="min-w-0 truncate text-xs text-neutral-500">
          {status.userEmail}
          {status.idleMsLeft != null ? ` · ${t('vault.auto_lock', { m: Math.max(1, Math.round(status.idleMsLeft / 60000)) })}` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className="btn-outline btn-sm" onClick={() => setGen(true)}>
            {t('vault.generator')}
          </button>
          <button type="button" className="btn-outline btn-sm" onClick={() => void sync()} disabled={!!busy}>
            {busy === 'sync' ? t('vault.syncing') : t('vault.sync')}
          </button>
          <button type="button" className="btn-dark btn-sm" onClick={() => void lock()} disabled={!!busy}>
            {t('vault.lock')}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => setForm({ item: null })}>
            {t('vault.add')}
          </button>
        </div>
      </div>

      {flash && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-900" role="status">
          {flash}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-2 text-sm text-brand-800" role="alert">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* list */}
        <div className="card p-3! sm:p-4!">
          <div className="space-y-2">
            <input className="input" type="search" placeholder={t('vault.search_ph')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('vault.search_aria')} />
            <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
              {FILTERS.map(([f, label]) => (
                <button
                  key={f}
                  type="button"
                  className={`min-h-9 shrink-0 rounded-full px-3 text-xs font-semibold ${filter === f ? 'bg-ink-950 text-white' : 'bg-neutral-100 text-neutral-700'}`}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </button>
              ))}
            </div>
            {folders.some((f) => f.id) && (
              <select className="input" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label={t('vault.folder')}>
                <option value="*">{t('vault.all_folders')}</option>
                <option value="">{t('vault.no_folder')}</option>
                {folders
                  .filter((f) => f.id)
                  .map((f) => (
                    <option key={f.id} value={f.id ?? ''}>
                      {f.name}
                    </option>
                  ))}
              </select>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-neutral-500">
            <span>{items ? t('vault.count', { n: filtered.length, total: items.length }) : ''}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => void loadItems(true)} disabled={loading}>
              {loading ? t('vault.loading') : t('vault.reload')}
            </button>
          </div>
          <ul className="mt-1 divide-y divide-neutral-100">
            {items === null && <li className="py-6 text-center text-sm text-neutral-500">{loading ? t('vault.loading_items') : ''}</li>}
            {items !== null && filtered.length === 0 && <li className="py-6 text-center text-sm text-neutral-500">{t('vault.none')}</li>}
            {filtered.map((it) => (
              <li key={it.id}>
                <button
                  type="button"
                  onClick={() => setSelId(it.id)}
                  className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-neutral-50 ${selId === it.id ? 'bg-brand-50' : ''}`}
                >
                  <KindIcon kind={it.type} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-ink-950">{it.name}</span>
                      {it.favorite && (
                        <span className="text-amber-500" aria-label={t('vault.favorite')}>
                          ★
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-neutral-500">
                      {it.username || it.uris[0]?.host || it.cardBrand || kindLabel(t, it.type)}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {it.sharedWithHermes && (it.needsSync ? <span className="badge-amber">{t('vault.needs_sync')}</span> : <span className="badge-dark">Hermes</span>)}
                    {it.hasTotp && <span className="badge-gray">2FA</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        {/* detail: side panel on desktop, sheet on phones */}
        <div className="hidden lg:block">
          {selected ? (
            <div className="card sticky top-4">
              <ItemDetail
                key={selected.id}
                item={selected}
                onEdit={() => setForm({ item: selected })}
                onDelete={() => setDel(selected)}
                onShare={() => setShare(selected)}
                onChanged={(m) => {
                  showFlash(m);
                  void loadItems(true);
                }}
              />
            </div>
          ) : (
            <div className="card text-center text-sm text-neutral-500">{t('vault.pick')}</div>
          )}
        </div>
      </div>

      {selected && (
        <div className="lg:hidden">
          <Sheet title={selected.name} onClose={() => setSelId(null)}>
            <ItemDetail
              key={selected.id}
              item={selected}
              hideTitle
              onEdit={() => setForm({ item: selected })}
              onDelete={() => setDel(selected)}
              onShare={() => setShare(selected)}
              onChanged={(m) => {
                showFlash(m);
                void loadItems(true);
              }}
            />
          </Sheet>
        </div>
      )}

      {form && (
        <ItemForm
          item={form.item}
          folders={folders}
          onClose={() => setForm(null)}
          onSaved={(m, id) => {
            setForm(null);
            showFlash(m);
            if (id) setSelId(id);
            void loadItems(true);
          }}
        />
      )}
      {del && (
        <DeleteSheet
          item={del}
          onClose={() => setDel(null)}
          onDeleted={(m) => {
            setDel(null);
            setSelId(null);
            showFlash(m);
            void loadItems(true);
          }}
        />
      )}
      {share && (
        <HermesShareSheet
          item={share}
          onClose={() => setShare(null)}
          onChanged={(m) => {
            showFlash(m);
            void loadItems(true);
          }}
        />
      )}
      {gen && (
        <Sheet title={t('vault.gen_title')} onClose={() => setGen(false)}>
          <Generator />
        </Sheet>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ detail

function SecretRow({
  label,
  item,
  field,
  plain,
  mono = true,
  multiline = false,
}: {
  label: string;
  item: ItemMeta;
  field: string;
  /** non-secret value already in metadata (copy without step-up) */
  plain?: string | null;
  mono?: boolean;
  multiline?: boolean;
}) {
  const t = useT();
  const { call } = useVault();
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTotp = field === 'totp';
  const [left, setLeft] = useState(0);

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!isTotp || value === null) return;
    const tick = () => setLeft(30 - (Math.floor(Date.now() / 1000) % 30));
    tick();
    const iv = setInterval(tick, 1000);
    return () => clearInterval(iv);
  }, [isTotp, value]);

  const fetchValue = async (purpose: 'show' | 'copy'): Promise<string | null> => {
    if (plain != null) return plain;
    setBusy(true);
    setMsg('');
    try {
      const r = await call<{ value: string }>('/api/vault/reveal', { method: 'POST', body: { id: item.id, field, purpose } });
      return r.value;
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setMsg(e instanceof Error ? e.message : t('vault.failed'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const show = async () => {
    if (value !== null) {
      setValue(null);
      return;
    }
    const v = await fetchValue('show');
    if (v === null) return;
    setValue(v);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setValue(null), 30_000);
  };

  const copy = async () => {
    const v = value ?? (await fetchValue('copy'));
    if (v === null) return;
    const ok = await copyText(v);
    setMsg(ok ? (plain != null ? t('vault.copied') : t('vault.copied_clear')) : t('vault.copy_failed'));
    setTimeout(() => setMsg(''), 4000);
  };

  return (
    <div className="border-b border-neutral-100 py-2 last:border-0">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="flex items-start gap-2">
        <div className={`min-w-0 flex-1 py-1 text-sm ${mono ? 'font-mono' : ''} ${multiline ? 'whitespace-pre-wrap break-words' : 'truncate'}`}>
          {plain != null ? plain : value !== null ? value : <span className="tracking-widest text-neutral-400">••••••••</span>}
          {isTotp && value !== null && <span className="ml-2 text-xs text-neutral-500">({t('vault.seconds_short', { n: left })})</span>}
        </div>
        {plain == null && (
          <button type="button" className="btn-ghost btn-sm min-h-11 sm:min-h-9" onClick={() => void show()} disabled={busy} aria-label={t(value !== null ? 'vault.hide_aria' : 'vault.show_aria', { label })}>
            {value !== null ? t('vault.hide') : t('vault.view')}
          </button>
        )}
        <button type="button" className="btn-outline btn-sm min-h-11 sm:min-h-9" onClick={() => void copy()} disabled={busy} aria-label={t('vault.copy_aria', { label })}>
          {t('vault.copy')}
        </button>
      </div>
      {msg && <p className="text-xs text-neutral-600">{msg}</p>}
    </div>
  );
}

const IDENTITY_KEYS: Record<string, MessageKey> = {
  title: 'vault.id.title',
  firstName: 'vault.id.firstName',
  middleName: 'vault.id.middleName',
  lastName: 'vault.id.lastName',
  username: 'vault.id.username',
  company: 'vault.id.company',
  email: 'vault.id.email',
  phone: 'vault.id.phone',
  address1: 'vault.id.address1',
  address2: 'vault.id.address2',
  address3: 'vault.id.address3',
  city: 'vault.id.city',
  state: 'vault.id.state',
  postalCode: 'vault.id.postalCode',
  country: 'vault.id.country',
  ssn: 'vault.id.ssn',
  passportNumber: 'vault.id.passportNumber',
  licenseNumber: 'vault.id.licenseNumber',
};

function ItemDetail({
  item,
  hideTitle,
  onEdit,
  onDelete,
  onShare,
  onChanged,
}: {
  item: ItemMeta;
  hideTitle?: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onShare: () => void;
  onChanged: (msg: string) => void;
}) {
  const t = useT();
  const { call } = useVault();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const canHermes = item.type === 'login' || item.type === 'card' || item.type === 'identity';

  const hermesAct = async (action: 'resync' | 'revoke') => {
    setBusy(action);
    setErr('');
    try {
      await call('/api/vault/hermes', { method: 'POST', body: { action, id: item.id } });
      onChanged(t(action === 'resync' ? 'vault.hs.resynced' : 'vault.hs.revoked', { name: item.name }));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setErr(e instanceof Error ? e.message : t('vault.failed'));
    } finally {
      setBusy('');
    }
  };

  return (
    <div>
      {!hideTitle && (
        <div className="mb-2 flex items-center gap-3">
          <KindIcon kind={item.type} />
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-ink-950">{item.name}</h2>
            <p className="text-xs text-neutral-500">
              {kindLabel(t, item.type)}
              {item.folder ? ` · ${item.folder}` : ''}
            </p>
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-wrap gap-1.5">
        {hideTitle && <span className="badge-gray">{kindLabel(t, item.type)}</span>}
        {hideTitle && item.folder && <span className="badge-gray">{item.folder}</span>}
        {item.favorite && <span className="badge-amber">{t('vault.fav_badge')}</span>}
        {item.reprompt && <span className="badge-red">{t('vault.reprompt')}</span>}
        {item.sharedWithHermes && (item.needsSync ? <span className="badge-amber">{t('vault.hermes_needs_sync')}</span> : <span className="badge-dark">{t('vault.used_by_hermes')}</span>)}
      </div>

      <div>
        {item.type === 'login' && (
          <>
            {item.username && <SecretRow label={t('vault.f.username')} item={item} field="username" plain={item.username} />}
            {item.hasPassword && <SecretRow label={t('vault.f.password')} item={item} field="password" />}
            {item.hasTotp && <SecretRow label={t('vault.f.totp')} item={item} field="totp" />}
            {item.uris.map((u) => (
              <div key={u.index} className="flex items-center gap-2 border-b border-neutral-100 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-neutral-500">{t('vault.f.site')}</div>
                  <div className="truncate text-sm">{u.display}</div>
                </div>
                {/^https?:\/\//.test(u.display) && (
                  <a className="btn-outline btn-sm min-h-11 sm:min-h-9" href={u.display} target="_blank" rel="noopener noreferrer">
                    {t('vault.f.open')}
                  </a>
                )}
              </div>
            ))}
          </>
        )}
        {item.type === 'card' && (
          <>
            {item.cardBrand && <SecretRow label={t('vault.f.brand')} item={item} field="-" plain={item.cardBrand} mono={false} />}
            <SecretRow label={t('vault.f.holder')} item={item} field="cardholderName" mono={false} />
            {item.hasCardNumber && <SecretRow label={t('vault.f.number')} item={item} field="cardNumber" />}
            <SecretRow label={t('vault.f.expiry')} item={item} field="cardExpiry" />
            <SecretRow label={t('vault.f.cvv')} item={item} field="cardCode" />
          </>
        )}
        {item.type === 'identity' &&
          item.identityFields.map((f) => <SecretRow key={f} label={IDENTITY_KEYS[f] ? t(IDENTITY_KEYS[f]) : f} item={item} field={`identity:${f}`} mono={false} />)}
        {item.type === 'ssh' && (
          <>
            <SecretRow label={t('vault.f.pubkey')} item={item} field="sshPublicKey" multiline />
            <SecretRow label={t('vault.f.privkey')} item={item} field="sshPrivateKey" multiline />
          </>
        )}
        {item.fields.map((f, i) =>
          f.type === 3 ? null : <SecretRow key={i} label={f.name || t('vault.f.field_n', { n: i + 1 })} item={item} field={`field:${i}`} mono={f.type === 1} />,
        )}
        {item.hasNotes && <SecretRow label={t('vault.f.notes')} item={item} field="notes" mono={false} multiline />}
      </div>
      <p className="mt-2 text-xs text-neutral-400">{t('vault.updated', { date: fmtDate(item.revisionDate) })}</p>

      {canHermes && (
        <div className="mt-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
          <p className="text-sm font-semibold">{t('vault.hm.title')}</p>
          <p className="text-xs text-neutral-600">
            {item.sharedWithHermes
              ? item.needsSync
                ? t('vault.hm.changed')
                : t('vault.hm.ok')
              : t('vault.hm.not_shared')}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!item.sharedWithHermes ? (
              <button type="button" className="btn-dark btn-sm flex-1" onClick={onShare}>
                {t('vault.hm.use')}
              </button>
            ) : (
              <>
                <button type="button" className="btn-outline btn-sm flex-1" onClick={() => void hermesAct('resync')} disabled={!!busy}>
                  {busy === 'resync' ? t('vault.hm.resyncing') : t('vault.hm.resync')}
                </button>
                <button type="button" className="btn-outline btn-sm flex-1" onClick={onShare} disabled={!!busy}>
                  {t('vault.hm.change_site')}
                </button>
                <button type="button" className="btn-danger btn-sm flex-1" onClick={() => void hermesAct('revoke')} disabled={!!busy}>
                  {busy === 'revoke' ? t('vault.hs.revoking') : t('vault.hs.revoke')}
                </button>
              </>
            )}
          </div>
          {err && (
            <p className="mt-1 text-xs font-medium text-brand-700" role="alert">
              {err}
            </p>
          )}
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-outline flex-1" onClick={onEdit}>
          {t('vault.edit')}
        </button>
        <button type="button" className="btn-danger flex-1" onClick={onDelete}>
          {t('vault.delete')}
        </button>
      </div>
    </div>
  );
}

function DeleteSheet({ item, onClose, onDeleted }: { item: ItemMeta; onClose: () => void; onDeleted: (m: string) => void }) {
  const t = useT();
  const { call } = useVault();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await call<{ hermesRevoked?: boolean; hermesError?: string }>(`/api/vault/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      let m = t('vault.del.done', { name: item.name });
      if (r.hermesRevoked) m += t('vault.del.hermes_gone');
      if (r.hermesError) m += t('vault.del.hermes_err', { err: r.hermesError });
      onDeleted(m);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setErr(e instanceof Error ? e.message : t('vault.del.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t('vault.del.title')} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-neutral-700">
          {t('vault.del.body', { name: item.name })}
          {item.sharedWithHermes && t('vault.del.hermes_note')}
        </p>
        {err && (
          <p className="text-sm font-medium text-brand-700" role="alert">
            {err}
          </p>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            {t('vault.cancel')}
          </button>
          <button type="button" className="btn-danger flex-1" onClick={() => void go()} disabled={busy}>
            {busy ? t('vault.deleting') : t('vault.delete')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

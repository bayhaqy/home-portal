'use client';

// Hermes "Vault" tab: compact view of what Hermes may use.
//  - Bitwarden lock state + link to /vault
//  - Bitwarden items shared with Hermes (copied into Hermes' own encrypted vault
//    so browser_vault can fill them server-side; the model never sees secrets)
//  - "Bagikan item ke Hermes" picker (needs Bitwarden unlocked)
//  - Legacy items added directly to Hermes' vault ("Hanya di Hermes")
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import { ht } from './i18n-helper';
import {
  ApiError,
  CodeInput,
  HermesShareSheet,
  StepUpProvider,
  fmtDate,
  hostOf,
  useVault,
  vapi,
  type HermesLinkInfo,
  type HermesOnlyItem,
  type ItemMeta,
  type StatusInfo,
} from '../vault/shared';

const HV_KIND: Record<string, MessageKey> = { login: 'hermes.vp.kind.login', payment: 'hermes.vp.kind.payment', address: 'hermes.vp.kind.address' };

export default function VaultPanel({ mfaEnabled }: { mfaEnabled: boolean }) {
  const tr = useT();
  if (!mfaEnabled) {
    return (
      <div className="p-3 sm:p-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          {tr('hermes.vp.mfa_a')}{' '}
          <a href="/settings" className="font-semibold underline">
            Settings
          </a>{' '}
          {tr('hermes.vp.mfa_b')}
        </div>
      </div>
    );
  }
  return (
    <StepUpProvider>
      <PanelInner />
    </StepUpProvider>
  );
}

function PanelInner() {
  const tr = useT();
  const { call } = useVault();
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [links, setLinks] = useState<HermesLinkInfo[] | null>(null);
  const [hermesOnly, setHermesOnly] = useState<HermesOnlyItem[]>([]);
  const [hermesError, setHermesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [busy, setBusy] = useState('');
  const [picker, setPicker] = useState(false);
  const [pickItems, setPickItems] = useState<ItemMeta[] | null>(null);
  const [pickQ, setPickQ] = useState('');
  const [share, setShare] = useState<{ id: string; name: string } | null>(null);
  const [del, setDel] = useState<{ item: HermesOnlyItem; code: string; busy: boolean; error: string } | null>(null);

  const say = (m: string) => {
    setFlash(m);
    setTimeout(() => setFlash(''), 6000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [s, h] = await Promise.all([
        vapi<StatusInfo>('/api/vault/status'),
        vapi<{ links: HermesLinkInfo[]; hermesOnly: HermesOnlyItem[]; hermesError: string | null }>('/api/vault/hermes'),
      ]);
      setStatus(s);
      setLinks(h.links);
      setHermesOnly(h.hermesOnly);
      setHermesError(h.hermesError);
    } catch (e) {
      setError(e instanceof Error ? e.message : ht('hermes.vp.load_fail'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openPicker = async () => {
    setPicker(true);
    setPickQ('');
    if (pickItems) return;
    try {
      const r = await call<{ items: ItemMeta[] }>('/api/vault/items');
      setPickItems(r.items.filter((i) => i.type === 'login' || i.type === 'card' || i.type === 'identity'));
    } catch (e) {
      setPicker(false);
      setError(e instanceof Error ? e.message : ht('hermes.vp.bw_load_fail'));
      if (e instanceof ApiError && e.code === 'locked') void load();
    }
  };

  const act = async (l: HermesLinkInfo, action: 'resync' | 'revoke') => {
    setBusy(`${action}:${l.bwId}`);
    setError('');
    try {
      await call('/api/vault/hermes', { method: 'POST', body: { action, id: l.bwId } });
      say(ht(action === 'resync' ? 'hermes.vp.resynced' : 'hermes.vp.revoked', { label: l.label }));
      setPickItems(null);
      await load();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setError(e instanceof Error ? e.message : ht('hermes.vp.fail'));
    } finally {
      setBusy('');
    }
  };

  const confirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!del) return;
    setDel({ ...del, busy: true, error: '' });
    try {
      await vapi(`/api/hermes/vault/${encodeURIComponent(del.item.id)}`, {
        method: 'DELETE',
        body: { code: del.code, label: del.item.label },
      });
      say(ht('hermes.vp.deleted', { label: del.item.label }));
      setDel(null);
      await load();
    } catch (err) {
      setDel((d) => (d ? { ...d, busy: false, code: '', error: err instanceof Error ? err.message : ht('hermes.vp.del_fail') } : d));
    }
  };

  const unlocked = status?.status === 'unlocked';
  const pickFiltered = useMemo(() => {
    const s = pickQ.trim().toLowerCase();
    return (pickItems ?? [])
      .filter((i) => !s || i.name.toLowerCase().includes(s) || (i.username ?? '').toLowerCase().includes(s) || i.uris.some((u) => u.host.includes(s)))
      .slice(0, 50);
  }, [pickItems, pickQ]);

  const stateBadge =
    status?.status === 'unlocked' ? (
      <span className="badge-green">{tr('hermes.vp.bw_open')}</span>
    ) : status?.status === 'locked' ? (
      <span className="badge-gray">{tr('hermes.vp.bw_locked')}</span>
    ) : status?.status === 'unauthenticated' ? (
      <span className="badge-amber">{tr('hermes.vp.bw_unauth')}</span>
    ) : status?.status === 'error' ? (
      <span className="badge-red">{tr('hermes.vp.bw_error')}</span>
    ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{tr('hermes.vp.title')}</h2>
          <p className="text-xs text-fg-muted">{tr('hermes.vp.sub')}</p>
        </div>
        <button type="button" className="btn-ghost btn-sm" onClick={() => void load()} disabled={loading} aria-label={tr('hermes.vp.reload')}>
          ⟳
        </button>
        <a href="/vault" className="btn-outline btn-sm">
          {tr('hermes.vp.manage')}
        </a>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-2">
        {stateBadge}
        <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">
          {status?.status === 'error' ? status.error : (status?.userEmail ?? '')}
        </span>
        {unlocked ? (
          <button type="button" className="btn-primary btn-sm" onClick={() => void openPicker()}>
            {tr('hermes.vp.share')}
          </button>
        ) : (
          status && (
            <a href="/vault" className="btn-dark btn-sm">
              {status.status === 'locked' ? tr('hermes.vp.unlock_in_vault') : tr('hermes.vp.open_vault')}
            </a>
          )
        )}
      </div>

      {flash && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900" role="status">
          {flash}
        </div>
      )}
      {error && (
        <div className="mb-3 rounded-xl border border-brand-200 bg-brand-50 p-2 text-xs text-brand-800" role="alert">
          {error}
        </div>
      )}
      {hermesError && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">{tr('hermes.vp.hermes_vault_err', { err: hermesError })}</div>
      )}

      {picker && (
        <div className="mb-3 space-y-2 rounded-xl border border-line bg-sunken p-3">
          <div className="flex items-center gap-2">
            <input
              className="input"
              type="search"
              placeholder={tr('hermes.vp.search_ph')}
              autoFocus
              value={pickQ}
              onChange={(e) => setPickQ(e.target.value)}
              aria-label={tr('hermes.vp.search_aria')}
            />
            <button type="button" className="btn-ghost btn-sm min-h-11 shrink-0" onClick={() => setPicker(false)}>
              {tr('hermes.vp.close')}
            </button>
          </div>
          {pickItems === null ? (
            <p className="text-xs text-fg-muted">{tr('hermes.vp.loading')}</p>
          ) : pickFiltered.length === 0 ? (
            <p className="text-xs text-fg-muted">{tr('hermes.vp.no_items')}</p>
          ) : (
            <ul className="max-h-72 divide-y divide-neutral-100 overflow-y-auto rounded-xl bg-surface">
              {pickFiltered.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left hover:bg-sunken"
                    onClick={() => setShare({ id: i.id, name: i.name })}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{i.name}</span>
                      <span className="block truncate text-xs text-fg-muted">{i.username || i.uris[0]?.host || i.type}</span>
                    </span>
                    {i.sharedWithHermes && <span className="badge-dark">{tr('hermes.vp.shared_already')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">{tr('hermes.vp.from_bw')}</h3>
      {links === null ? (
        <p className="text-sm text-fg-muted">{loading ? tr('hermes.vp.loading') : ''}</p>
      ) : links.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong p-4 text-center text-sm text-fg-muted">
          {tr('hermes.vp.none_shared')}
        </div>
      ) : (
        <ul className="space-y-2">
          {links.map((l) => (
            <li key={l.bwId} className="rounded-xl border border-line bg-surface p-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-semibold">{l.label}</span>
                <span className="badge-gray">{HV_KIND[l.kind] ? tr(HV_KIND[l.kind]) : l.kind}</span>
                {l.needsSync && <span className="badge-amber">{tr('hermes.vp.needs_sync')}</span>}
                {l.missingInBitwarden && <span className="badge-red">{tr('hermes.vp.missing_bw')}</span>}
                {l.missingInHermes && <span className="badge-red">{tr('hermes.vp.missing_hermes')}</span>}
              </div>
              <p className="mt-1 text-xs text-fg-muted">
                {tr('hermes.vp.synced', { host: hostOf(l.origin), date: fmtDate(l.syncedAt) })}
              </p>
              <p className="mt-1 rounded-lg bg-sunken px-2 py-1 text-[11px] text-fg-muted">
                {tr('hermes.vp.example')}{' '}
                <span className="font-mono text-fg">
                  {l.kind === 'login' ? tr('hermes.vp.example_login', { site: hostOf(l.origin) || tr('hermes.vp.site'), label: l.label }) : tr('hermes.vp.example_fill', { label: l.label })}
                </span>
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-outline btn-sm flex-1"
                  disabled={!unlocked || !!busy || l.missingInBitwarden === true}
                  title={unlocked ? undefined : tr('hermes.vp.unlock_first')}
                  onClick={() => void act(l, 'resync')}
                >
                  {busy === `resync:${l.bwId}` ? tr('hermes.vp.syncing') : tr('hermes.vp.resync')}
                </button>
                <button type="button" className="btn-danger btn-sm flex-1" disabled={!!busy} onClick={() => void act(l, 'revoke')}>
                  {busy === `revoke:${l.bwId}` ? tr('hermes.vp.revoking') : tr('hermes.vp.revoke')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {hermesOnly.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">{tr('hermes.vp.only_hermes')}</h3>
          {del && (
            <form onSubmit={confirmDelete} className="mb-2 space-y-2 rounded-xl border border-brand-200 bg-brand-50 p-3" role="alertdialog" aria-label={tr('hermes.vp.del_item')}>
              <p className="text-sm font-semibold text-brand-800">{tr('hermes.vp.del_confirm', { label: del.item.label })}</p>
              <div className="grid items-end gap-2 sm:grid-cols-2">
                <CodeInput id="hv-del-code" value={del.code} onChange={(v) => setDel((d) => (d ? { ...d, code: v } : d))} />
                <div className="flex gap-2">
                  <button type="button" className="btn-outline flex-1" onClick={() => setDel(null)}>
                    {tr('hermes.vp.cancel')}
                  </button>
                  <button type="submit" className="btn-danger flex-1" disabled={del.busy || del.code.length !== 6}>
                    {del.busy ? tr('hermes.vp.deleting') : tr('hermes.vp.delete')}
                  </button>
                </div>
              </div>
              {del.error && (
                <p className="text-xs font-medium text-brand-700" role="alert">
                  {del.error}
                </p>
              )}
            </form>
          )}
          <ul className="space-y-2">
            {hermesOnly.map((it) => (
              <li key={it.id} className="flex items-start gap-2 rounded-xl border border-line bg-surface p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold">{it.label}</span>
                    <span className="badge-amber">{tr('hermes.vp.only_hermes')}</span>
                    <span className="badge-gray">{HV_KIND[it.kind] ? tr(HV_KIND[it.kind]) : it.kind}</span>
                    {it.has_otp && <span className="badge-dark">2FA</span>}
                  </div>
                  <p className="mt-1 truncate text-xs text-fg-muted">
                    {hostOf(it.origin)}
                    {it.identifier ? ` · ${it.identifier}` : ''} · {fmtDate(it.created_at)}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-danger btn-sm shrink-0"
                  onClick={() => setDel({ item: it, code: '', busy: false, error: '' })}
                  aria-label={tr('hermes.vp.delete_item_n', { label: it.label })}
                >
                  {tr('hermes.vp.delete')}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-fg-muted">
            {tr('hermes.vp.legacy')}
          </p>
        </>
      )}

      {share && (
        <HermesShareSheet
          item={share}
          onClose={() => setShare(null)}
          onChanged={(m) => {
            say(m);
            setPicker(false);
            setPickItems(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

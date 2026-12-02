'use client';

import { useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { ApiError, copyText, kindLabel, Sheet, useVault, type FolderMeta, type ItemMeta } from './shared';

// ---------------------------------------------------------------- generator

interface GenOpts {
  passphrase: boolean;
  length: number;
  upper: boolean;
  lower: boolean;
  number: boolean;
  special: boolean;
  words: number;
  separator: string;
  capitalize: boolean;
  includeNumber: boolean;
}

const DEFAULT_GEN: GenOpts = {
  passphrase: false,
  length: 20,
  upper: true,
  lower: true,
  number: true,
  special: true,
  words: 4,
  separator: '-',
  capitalize: true,
  includeNumber: true,
};

export function Generator({ onUse }: { onUse?: (v: string) => void }) {
  const t = useT();
  const { call } = useVault();
  const [o, setO] = useState<GenOpts>(DEFAULT_GEN);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = <K extends keyof GenOpts>(k: K, v: GenOpts[K]) => setO((p) => ({ ...p, [k]: v }));

  const gen = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await call<{ value: string }>('/api/vault/generate', { method: 'POST', body: o });
      setValue(r.value);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t('vault.failed'));
    } finally {
      setBusy(false);
    }
  };

  const check = (k: 'upper' | 'lower' | 'number' | 'special' | 'capitalize' | 'includeNumber', label: string) => (
    <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
      <input type="checkbox" checked={o[k]} onChange={(e) => set(k, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <div className="space-y-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
      <div className="flex gap-1 rounded-lg bg-white p-1">
        {[false, true].map((pp) => (
          <button
            key={String(pp)}
            type="button"
            className={`min-h-10 flex-1 rounded-md text-sm font-semibold ${o.passphrase === pp ? 'bg-ink-950 text-white' : 'text-neutral-600'}`}
            onClick={() => set('passphrase', pp)}
          >
            {pp ? t('vault.gen.passphrase') : t('vault.gen.password')}
          </button>
        ))}
      </div>
      {!o.passphrase ? (
        <>
          <label className="block text-sm">
            {t('vault.gen.length')} <span className="font-semibold">{o.length}</span>
            <input type="range" min={8} max={64} value={o.length} onChange={(e) => set('length', Number(e.target.value))} className="mt-1 w-full accent-brand-600" />
          </label>
          <div className="grid grid-cols-2 gap-x-3">
            {check('upper', 'A-Z')}
            {check('lower', 'a-z')}
            {check('number', '0-9')}
            {check('special', '!@#$%^&*')}
          </div>
        </>
      ) : (
        <>
          <label className="block text-sm">
            {t('vault.gen.words')} <span className="font-semibold">{o.words}</span>
            <input type="range" min={3} max={10} value={o.words} onChange={(e) => set('words', Number(e.target.value))} className="mt-1 w-full accent-brand-600" />
          </label>
          <div className="grid grid-cols-2 gap-x-3">
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
              {t('vault.gen.separator')}
              <select className="input min-h-9! w-20" value={o.separator} onChange={(e) => set('separator', e.target.value)}>
                {['-', '_', '.', ','].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            {check('capitalize', t('vault.gen.capitalize'))}
            {check('includeNumber', t('vault.gen.include_number'))}
          </div>
        </>
      )}
      {value && (
        <div className="break-all rounded-lg border border-neutral-200 bg-white p-2 font-mono text-sm" aria-live="polite">
          {value}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-dark btn-sm flex-1" onClick={() => void gen()} disabled={busy}>
          {busy ? t('vault.gen.making') : value ? t('vault.gen.again') : t('vault.gen.make')}
        </button>
        {value && (
          <button
            type="button"
            className="btn-outline btn-sm flex-1"
            onClick={() => void copyText(value).then((ok) => setMsg(ok ? t('vault.copied') : t('vault.copy_failed')))}
          >
            {t('vault.copy')}
          </button>
        )}
        {value && onUse && (
          <button type="button" className="btn-primary btn-sm flex-1" onClick={() => onUse(value)}>
            {t('vault.gen.use')}
          </button>
        )}
      </div>
      {msg && <p className="text-xs text-neutral-600">{msg}</p>}
    </div>
  );
}

// -------------------------------------------------------------------- form

interface UriRow {
  key: number;
  keep: number | null; // index of an existing URI kept unchanged
  text: string;
}

export function ItemForm({
  item,
  folders,
  onClose,
  onSaved,
}: {
  item: ItemMeta | null; // null = create
  folders: FolderMeta[];
  onClose: () => void;
  onSaved: (msg: string, id?: string) => void;
}) {
  const t = useT();
  const { call } = useVault();
  const editing = !!item;
  const [type, setType] = useState<'login' | 'note'>(item?.type === 'note' ? 'note' : 'login');
  const isLogin = editing ? item.type === 'login' : type === 'login';
  const [name, setName] = useState(item?.name ?? '');
  const [folderId, setFolderId] = useState(item?.folderId ?? '');
  const [favorite, setFavorite] = useState(item?.favorite ?? false);
  const [username, setUsername] = useState(item?.username ?? '');
  const [changePw, setChangePw] = useState(!editing);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [changeTotp, setChangeTotp] = useState(!editing);
  const [totp, setTotp] = useState('');
  const [changeNotes, setChangeNotes] = useState(!editing || !item?.hasNotes);
  const [notes, setNotes] = useState('');
  const [uris, setUris] = useState<UriRow[]>(
    item?.uris.length ? item.uris.map((u, i) => ({ key: i, keep: u.index, text: u.display })) : [{ key: 0, keep: null, text: '' }],
  );
  const [urisDirty, setUrisDirty] = useState(false);
  const [showGen, setShowGen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const body: Record<string, unknown> = { name, folderId: folderId || null, favorite };
    if (!editing) body.type = type;
    if (isLogin) {
      if (!editing || username !== (item?.username ?? '')) body.username = username;
      if (changePw) body.password = password;
      if (changeTotp) body.totp = totp.trim();
      if (!editing || urisDirty) body.uris = uris.filter((u) => u.keep !== null || u.text.trim()).map((u) => (u.keep !== null ? { keep: u.keep } : u.text.trim()));
    }
    if (changeNotes && (editing || notes)) body.notes = notes;
    try {
      const r = await call<{ id?: string; hermes?: { resynced: boolean; error?: string } | null }>(
        editing ? `/api/vault/items/${encodeURIComponent(item.id)}` : '/api/vault/items',
        { method: editing ? 'PUT' : 'POST', body },
      );
      setPassword('');
      setTotp('');
      setNotes('');
      let msg = t(editing ? 'vault.form.saved_edit' : 'vault.form.saved_new', { name });
      if (r.hermes?.resynced) msg += t('vault.form.hermes_synced');
      if (r.hermes && !r.hermes.resynced) msg += t('vault.form.hermes_failed', { err: r.hermes.error ?? '' });
      onSaved(msg, r.id ?? item?.id);
    } catch (x) {
      if (!(x instanceof ApiError && x.code === 'cancelled')) setErr(x instanceof Error ? x.message : t('vault.form.save_failed'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (on: boolean, set: (v: boolean) => void, label: string, stored: string) =>
    editing && (
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-neutral-500">{on ? t('vault.form.new_value') : stored}</span>
        <button type="button" className="btn-ghost btn-sm" onClick={() => set(!on)}>
          {on ? t('vault.form.undo_change') : label}
        </button>
      </div>
    );

  return (
    <Sheet title={editing ? t('vault.form.title_edit', { name: item.name }) : t('vault.form.title_new')} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4" autoComplete="off">
        {!editing && (
          <div className="flex gap-1 rounded-lg bg-neutral-100 p-1">
            {(['login', 'note'] as const).map((ty) => (
              <button
                key={ty}
                type="button"
                className={`min-h-10 flex-1 rounded-md text-sm font-semibold ${type === ty ? 'bg-white text-ink-950 shadow-sm' : 'text-neutral-600'}`}
                onClick={() => setType(ty)}
              >
                {kindLabel(t, ty)}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="f-name">
              {t('vault.form.name')}
            </label>
            <input id="f-name" className="input" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="f-folder">
              Folder
            </label>
            <select id="f-folder" className="input" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value="">{t('vault.no_folder')}</option>
              {folders
                .filter((f) => f.id)
                .map((f) => (
                  <option key={f.id} value={f.id ?? ''}>
                    {f.name}
                  </option>
                ))}
            </select>
          </div>
          <label className="flex min-h-11 items-center gap-2 self-end text-sm">
            <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
            {t('vault.favorite')}
          </label>
        </div>

        {isLogin && (
          <div className="space-y-3">
            <div>
              <label className="label" htmlFor="f-user">
                {t('vault.form.user')}
              </label>
              <input id="f-user" className="input" autoCapitalize="off" spellCheck={false} maxLength={500} value={username} onChange={(e) => setUsername(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="f-pass">
                {t('vault.f.password')}
              </label>
              {toggle(changePw, setChangePw, t('vault.form.change_pw'), item?.hasPassword ? t('vault.form.pw_stored') : t('vault.form.pw_none'))}
              {changePw && (
                <>
                  <div className="flex gap-2">
                    <input
                      id="f-pass"
                      className="input font-mono"
                      type={showPw ? 'text' : 'password'}
                      autoComplete="new-password"
                      maxLength={1000}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => setShowPw((s) => !s)}>
                      {showPw ? t('vault.hide') : t('vault.view')}
                    </button>
                    <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => setShowGen((s) => !s)}>
                      {t('vault.generator')}
                    </button>
                  </div>
                  {showGen && (
                    <div className="mt-2">
                      <Generator
                        onUse={(v) => {
                          setPassword(v);
                          setShowGen(false);
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
            <div>
              <label className="label" htmlFor="f-totp">
                {t('vault.form.totp_label')}
              </label>
              {toggle(changeTotp, setChangeTotp, t('vault.form.change_totp'), item?.hasTotp ? t('vault.form.totp_stored') : t('vault.form.totp_none'))}
              {changeTotp && (
                <input
                  id="f-totp"
                  className="input font-mono"
                  type="password"
                  autoComplete="off"
                  placeholder={t('vault.form.totp_ph')}
                  maxLength={1000}
                  value={totp}
                  onChange={(e) => setTotp(e.target.value)}
                />
              )}
            </div>
            <div>
              <span className="label">{t('vault.form.sites')}</span>
              <div className="space-y-2">
                {uris.map((u, i) => (
                  <div key={u.key} className="flex gap-2">
                    <input
                      className="input"
                      inputMode="url"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder={t('vault.form.uri_ph')}
                      aria-label={`URI ${i + 1}`}
                      value={u.text}
                      onChange={(e) => {
                        const text = e.target.value;
                        setUrisDirty(true);
                        setUris((rows) => rows.map((r) => (r.key === u.key ? { ...r, text, keep: null } : r)));
                      }}
                    />
                    <button
                      type="button"
                      className="btn-ghost btn-sm min-h-11 shrink-0"
                      aria-label={t('vault.form.remove_uri', { n: i + 1 })}
                      onClick={() => {
                        setUrisDirty(true);
                        setUris((rows) => rows.filter((r) => r.key !== u.key));
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    setUrisDirty(true);
                    setUris((rows) => [...rows, { key: Date.now(), keep: null, text: '' }]);
                  }}
                >
                  {t('vault.form.add_uri')}
                </button>
              </div>
            </div>
          </div>
        )}

        <div>
          <label className="label" htmlFor="f-notes">
            {t('vault.f.notes')}
          </label>
          {toggle(changeNotes, setChangeNotes, t('vault.form.replace_notes'), t('vault.form.notes_stored'))}
          {changeNotes && (
            <textarea id="f-notes" className="input min-h-24 py-2" maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          )}
        </div>

        {err && (
          <p className="text-sm font-medium text-brand-700" role="alert">
            {err}
          </p>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            {t('vault.cancel')}
          </button>
          <button type="submit" className="btn-primary flex-1" disabled={busy || !name.trim()}>
            {busy ? t('vault.form.saving') : t('vault.form.save')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

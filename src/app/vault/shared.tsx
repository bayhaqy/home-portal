'use client';

// Client helpers shared by /vault and the Hermes "Vault" tab.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { LANG_COOKIE, intlTag, normalizeLocale, type TFn } from '@/lib/i18n/core';

export type Kind = 'login' | 'note' | 'card' | 'identity' | 'ssh';

export interface ItemMeta {
  id: string;
  type: Kind;
  name: string;
  folderId: string | null;
  folder: string | null;
  username: string | null;
  uris: { host: string; display: string; index: number }[];
  hasPassword: boolean;
  hasTotp: boolean;
  hasNotes: boolean;
  favorite: boolean;
  reprompt: boolean;
  revisionDate: string | null;
  fields: { name: string; type: number }[];
  cardBrand: string | null;
  hasCardNumber: boolean;
  identityFields: string[];
  sharedWithHermes: boolean;
  needsSync: boolean;
}

export interface FolderMeta {
  id: string | null;
  name: string;
}

export interface StatusInfo {
  status: 'unauthenticated' | 'locked' | 'unlocked' | 'error';
  userEmail?: string | null;
  serverUrl?: string | null;
  lastSync?: string | null;
  idleMsLeft?: number | null;
  stepUpMsLeft?: number;
  /** Bitwarden was unlocked by this same portal session: writes need no extra TOTP. */
  unlockedByYou?: boolean;
  error?: string;
  code?: string;
}

export interface HermesLinkInfo {
  bwId: string;
  hermesId: string;
  kind: string;
  label: string;
  origin: string | null;
  bwRevision: string | null;
  syncedAt: string;
  sharedBy: string | null;
  needsSync: boolean | null;
  missingInBitwarden: boolean | null;
  missingInHermes: boolean | null;
}

export interface HermesOnlyItem {
  id: string;
  kind: 'login' | 'payment' | 'address';
  label: string;
  origin: string | null;
  created_at: string;
  identifier?: string;
  has_otp?: boolean;
}

export function kindLabel(t: TFn, k: Kind): string {
  return t(`vault.kind.${k}` as const);
}

/** Intl tag for the visitor's chosen language (client only; falls back to Indonesian). */
function clientTag(): string {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`));
    return intlTag(normalizeLocale(m ? decodeURIComponent(m[1]) : null) ?? 'id');
  } catch {
    return 'id-ID';
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

export async function vapi<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    cache: 'no-store',
    headers: init.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `HTTP ${res.status}`,
      res.status,
      typeof data.code === 'string' ? data.code : undefined,
    );
  }
  return data as T;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(clientTag(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
}

export function hostOf(origin: string | null): string {
  if (!origin) return '';
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Write to the clipboard and try to clear it again after 30 s (best-effort). */
export async function copyText(v: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(v);
    setTimeout(() => {
      void navigator.clipboard.writeText('').catch(() => undefined);
    }, 30_000);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Sheet

/** Bottom sheet on phones, centered dialog from sm. */
export function Sheet({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const t = useT();
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:rounded-2xl sm:p-5 ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-ink-950">{title}</h2>
          <button type="button" className="btn-ghost btn-sm min-h-11 min-w-11 sm:min-h-9" onClick={onClose} aria-label={t('vault.close')}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function CodeInput({ value, onChange, id, autoFocus }: { value: string; onChange: (v: string) => void; id: string; autoFocus?: boolean }) {
  const t = useT();
  return (
    <div>
      <label className="label" htmlFor={id}>
        {t('vault.code_label')}
      </label>
      <input
        id={id}
        className="input font-mono tracking-widest"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
    </div>
  );
}

// ---------------------------------------------------------------- step-up

interface StepUpApi {
  /** vapi() that transparently asks for a TOTP when the server wants a step-up, then retries once. */
  call: <T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
}

const StepUpCtx = createContext<StepUpApi | null>(null);

export function useVault(): StepUpApi {
  const c = useContext(StepUpCtx);
  if (!c) throw new Error('StepUpProvider missing');
  return c;
}

export function StepUpProvider({ children, onLocked }: { children: ReactNode; onLocked?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const onLockedRef = useRef(onLocked);
  useEffect(() => {
    onLockedRef.current = onLocked;
  }, [onLocked]);

  const ask = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setCode('');
        setErr('');
        setOpen(true);
      }),
    [],
  );

  const finish = (ok: boolean) => {
    setOpen(false);
    setCode('');
    const r = resolver.current;
    resolver.current = null;
    r?.(ok);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await vapi('/api/vault/stepup', { method: 'POST', body: { code } });
      finish(true);
    } catch (x) {
      setErr(x instanceof Error ? x.message : t('vault.verify_failed'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const call = useCallback(
    async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      try {
        return await vapi<T>(path, init);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'stepup_required') {
          const ok = await ask();
          if (!ok) throw new ApiError(t('vault.cancelled'), 0, 'cancelled');
          return await vapi<T>(path, init);
        }
        if (e instanceof ApiError && (e.code === 'locked' || e.code === 'unauthenticated')) onLockedRef.current?.();
        throw e;
      }
    },
    [ask, t],
  );

  return (
    <StepUpCtx.Provider value={{ call }}>
      {children}
      {open && (
        <Sheet title={t('vault.stepup_title')} onClose={() => finish(false)}>
          <form onSubmit={submit} className="space-y-3">
            <p className="text-sm text-neutral-600">
              {t('vault.stepup_body')}
            </p>
            <CodeInput id="stepup-code" value={code} onChange={setCode} autoFocus />
            {err && (
              <p className="text-sm font-medium text-brand-700" role="alert">
                {err}
              </p>
            )}
            <div className="flex gap-2">
              <button type="button" className="btn-outline flex-1" onClick={() => finish(false)}>
                {t('vault.cancel')}
              </button>
              <button type="submit" className="btn-primary flex-1" disabled={busy || code.length !== 6}>
                {busy ? t('vault.checking') : t('vault.verify')}
              </button>
            </div>
          </form>
        </Sheet>
      )}
    </StepUpCtx.Provider>
  );
}

// ------------------------------------------------------------ Hermes share

/** Share / re-sync / revoke one Bitwarden item with Hermes. Must be inside StepUpProvider. */
export function HermesShareSheet({
  item,
  onClose,
  onChanged,
}: {
  item: { id: string; name: string };
  onClose: () => void;
  onChanged: (msg: string) => void;
}) {
  const t = useT();
  const { call } = useVault();
  const [info, setInfo] = useState<{ origins: string[]; kind: string | null; link: HermesLinkInfo | null } | null>(null);
  const [err, setErr] = useState('');
  const [choice, setChoice] = useState('');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let alive = true;
    vapi<{ origins: string[]; kind: string | null; link: HermesLinkInfo | null }>('/api/vault/hermes', {
      method: 'POST',
      body: { action: 'origins', id: item.id },
    })
      .then((r) => {
        if (!alive) return;
        setInfo(r);
        setChoice(r.link?.origin && r.origins.includes(r.link.origin) ? r.link.origin : (r.origins[0] ?? '__custom'));
        if (r.link?.origin && !r.origins.includes(r.link.origin)) setCustom(r.link.origin);
      })
      .catch((e) => alive && setErr(e instanceof Error ? e.message : t('vault.hs.load_failed')));
    return () => {
      alive = false;
    };
  }, [item.id, t]);

  const act = async (action: 'share' | 'resync' | 'revoke') => {
    setBusy(action);
    setErr('');
    try {
      const origin = choice === '__custom' ? custom : choice;
      await call('/api/vault/hermes', { method: 'POST', body: { action, id: item.id, origin } });
      onChanged(
        action === 'revoke'
          ? t('vault.hs.revoked', { name: item.name })
          : action === 'resync'
            ? t('vault.hs.resynced', { name: item.name })
            : t('vault.hs.shared', { name: item.name }),
      );
      onClose();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setErr(e instanceof Error ? e.message : t('vault.hs.failed'));
    } finally {
      setBusy('');
    }
  };

  const kindText = info?.kind === 'login' ? t('vault.hs.kind_login') : info?.kind === 'payment' ? t('vault.hs.kind_payment') : t('vault.hs.kind_address');

  return (
    <Sheet title={t('vault.hs.title', { name: item.name })} onClose={onClose}>
      {!info && !err && <p className="text-sm text-neutral-500">{t('vault.loading')}</p>}
      {info && !info.kind && <p className="text-sm text-neutral-600">{t('vault.hs.unsupported')}</p>}
      {info?.kind && (
        <div className="space-y-3">
          <p className="text-sm text-neutral-600">
            {t('vault.hs.explain', { kind: kindText })}
          </p>
          {info.link && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
              {t('vault.hs.already')} <span className="font-mono">{hostOf(info.link.origin)}</span> · {t('vault.hs.last_synced')} {fmtDate(info.link.syncedAt)}
            </div>
          )}
          <fieldset className="space-y-1">
            <legend className="label">{t('vault.hs.sites')}</legend>
            {info.origins.map((o) => (
              <label key={o} className="flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-neutral-50">
                <input type="radio" name="hs-origin" checked={choice === o} onChange={() => setChoice(o)} />
                <span className="truncate font-mono text-sm">{o}</span>
              </label>
            ))}
            <label className="flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-neutral-50">
              <input type="radio" name="hs-origin" checked={choice === '__custom'} onChange={() => setChoice('__custom')} />
              <span className="text-sm">{t('vault.hs.other_site')}</span>
            </label>
            {choice === '__custom' && (
              <input
                className="input"
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={t('vault.hs.placeholder')}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            )}
            <p className="text-[11px] text-neutral-500">{t('vault.hs.exact_origin')}</p>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {!info.link ? (
              <button type="button" className="btn-primary flex-1" disabled={!!busy} onClick={() => void act('share')}>
                {busy === 'share' ? t('vault.hs.copying') : t('vault.hs.share')}
              </button>
            ) : (
              <>
                <button type="button" className="btn-primary flex-1" disabled={!!busy} onClick={() => void act('share')}>
                  {busy === 'share' ? t('vault.hs.saving') : t('vault.hs.save_sync')}
                </button>
                <button type="button" className="btn-danger flex-1" disabled={!!busy} onClick={() => void act('revoke')}>
                  {busy === 'revoke' ? t('vault.hs.revoking') : t('vault.hs.revoke')}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {err && (
        <p className="mt-3 text-sm font-medium text-brand-700" role="alert">
          {err}
        </p>
      )}
    </Sheet>
  );
}

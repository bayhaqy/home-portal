'use client';

// Secure credential prompt for the Hermes chat ("Muse-style"): the user types a
// site login into this modal, it is stored in Bitwarden and shared into Hermes'
// own vault (or only into Hermes' vault), and Hermes is then told — WITHOUT any
// secret — that the login now exists so it can continue with browser_vault.
//
// Auth rules (server-enforced, see api/vault/_shared.ts requireWriteAuth):
//  - Bitwarden unlocked by this same portal session  -> no extra TOTP
//  - Bitwarden locked -> inline unlock (master password + portal TOTP) is the only prompt
//  - "Simpan hanya di Hermes" without such an unlock -> one portal TOTP
// Secrets live only in this component's state and are cleared on save/close.
import { useCallback, useEffect, useId, useState } from 'react';
import { Dialog } from '@/components/ui';
import { ApiError, CodeInput, StepUpProvider, useVault, vapi, type StatusInfo } from '../vault/shared';
import { hostOfOrigin, originOf } from './credentials';
import { useT } from '@/lib/i18n/client';
import { ht } from './i18n-helper';

export interface SavedCredential {
  origin: string;
  name: string;
  where: 'bitwarden' | 'hermes';
}

type Mode = 'bitwarden' | 'hermes';

function idType(identifier: string): 'email' | 'username' | 'phone' {
  if (identifier.includes('@')) return 'email';
  if (/^\+?[\d\s().-]{6,}$/.test(identifier.trim())) return 'phone';
  return 'username';
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog title={title} onClose={onClose} size="lg">
      {children}
    </Dialog>
  );
}

export default function CredentialModal(props: {
  origin: string | null;
  mfaEnabled: boolean;
  onClose: () => void;
  onSaved: (c: SavedCredential) => void;
  /** suggested item name (e.g. from Hermes' NEED_CREDENTIAL marker or a site word) */
  nameHint?: string;
  /** short context line shown at the top (why the form opened) */
  intro?: string;
  /** a chat message is waiting: show "Kirim tanpa kredensial" and label the save "Simpan & lanjutkan" */
  onSkip?: () => void;
}) {
  const tr = useT();
  if (!props.mfaEnabled) {
    return (
      <Sheet title={tr('hermes.cm.title')} onClose={props.onClose}>
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {tr('hermes.cm.mfa_a')}{' '}
          <a href="/settings" className="font-semibold underline">
            Settings
          </a>{' '}
          {tr('hermes.cm.mfa_b')}
        </p>
        {props.onSkip && (
          <button type="button" className="btn-outline mt-3 w-full" onClick={props.onSkip}>
            {tr('hermes.cm.skip')}
          </button>
        )}
      </Sheet>
    );
  }
  return (
    <StepUpProvider>
      <ModalInner {...props} />
    </StepUpProvider>
  );
}

function ModalInner({
  origin: initialOrigin,
  onClose,
  onSaved,
  nameHint,
  intro,
  onSkip,
}: {
  origin: string | null;
  onClose: () => void;
  onSaved: (c: SavedCredential) => void;
  nameHint?: string;
  intro?: string;
  onSkip?: () => void;
}) {
  const tr = useT();
  const { call } = useVault();
  const uid = useId();
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [mode, setMode] = useState<Mode>('bitwarden');
  const [origin, setOrigin] = useState(initialOrigin ?? '');
  const [name, setName] = useState(nameHint?.trim().slice(0, 80) || hostOfOrigin(originOf(initialOrigin)).replace(/^www\./, ''));
  const [nameTouched, setNameTouched] = useState(!!nameHint?.trim());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [totpSecret, setTotpSecret] = useState('');
  const [master, setMaster] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const clearSecrets = useCallback(() => {
    setPassword('');
    setTotpSecret('');
    setMaster('');
    setCode('');
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const s = await vapi<StatusInfo>('/api/vault/status');
      setStatus(s);
      if (s.status !== 'unlocked' && s.status !== 'locked') setMode('hermes');
    } catch {
      setStatus({ status: 'error', error: ht('hermes.cm.bw_status_fail') });
      setMode('hermes');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void loadStatus();
  }, [loadStatus]);

  const close = () => {
    if (busy) return;
    clearSecrets();
    onClose();
  };

  const unlocked = status?.status === 'unlocked';
  const locked = status?.status === 'locked';
  const bwUsable = unlocked || locked;
  const sameSession = unlocked && status?.unlockedByYou === true;
  const needUnlock = mode === 'bitwarden' && locked;
  const needCode = needUnlock || (mode === 'hermes' && !sameSession);
  const normOrigin = originOf(origin);

  const generate = async () => {
    setBusy('gen');
    setErr('');
    try {
      const r = await vapi<{ value: string }>('/api/vault/generate', { method: 'POST', body: { length: 20, upper: true, lower: true, number: true, special: true } });
      setPassword(r.value);
      setShowPw(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.cm.gen_fail'));
    } finally {
      setBusy('');
    }
  };

  const valid =
    !!normOrigin &&
    name.trim().length > 0 &&
    name.trim().length <= 80 &&
    username.trim().length > 0 &&
    (password.length > 0 || !!createdId) &&
    (!needUnlock || master.length > 0) &&
    (!needCode || code.length === 6);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !normOrigin || busy) return;
    setErr('');
    const label = name.trim().replace(/[\r\n]+/g, ' ');
    try {
      if (mode === 'hermes') {
        setBusy(ht('hermes.cm.busy_hermes'));
        await vapi('/api/hermes/vault', {
          method: 'POST',
          body: {
            kind: 'login',
            label,
            origin: normOrigin,
            secret: { identifier_type: idType(username), identifier: username.trim(), password, ...(totpSecret.trim() ? { otp_secret: totpSecret.trim() } : {}) },
            ...(needCode ? { code } : {}),
          },
        });
        clearSecrets();
        onSaved({ origin: normOrigin, name: label, where: 'hermes' });
        return;
      }
      if (needUnlock) {
        setBusy(ht('hermes.cm.busy_unlock'));
        await vapi('/api/vault/unlock', { method: 'POST', body: { password: master, totp: code } });
        setMaster('');
        setCode('');
        await loadStatus();
      }
      let id = createdId;
      if (!id) {
        setBusy(ht('hermes.cm.busy_bw'));
        const r = await call<{ id: string }>('/api/vault/items', {
          method: 'POST',
          body: { type: 'login', name: label, username: username.trim(), password, totp: totpSecret.trim() || null, uris: [normOrigin] },
        });
        id = r.id;
        setCreatedId(id);
        setPassword('');
        setTotpSecret('');
      }
      setBusy(ht('hermes.cm.busy_share'));
      await call('/api/vault/hermes', { method: 'POST', body: { action: 'share', id, origin: normOrigin } });
      clearSecrets();
      onSaved({ origin: normOrigin, name: label, where: 'bitwarden' });
    } catch (x) {
      if (x instanceof ApiError && x.code === 'cancelled') setErr(ht('hermes.cm.cancelled'));
      else if (x instanceof ApiError && x.code === 'locked') {
        setErr(ht('hermes.cm.locked'));
        void loadStatus();
      } else setErr(x instanceof Error ? x.message : ht('hermes.cm.save_fail'));
      setCode('');
    } finally {
      setBusy('');
    }
  };

  return (
    <Sheet title={tr('hermes.cm.title')} onClose={close}>
      <form onSubmit={save} className="space-y-3" autoComplete="off">
        {intro && (
          <p className="rounded-xl border border-brand-200 bg-brand-50/60 p-2.5 text-sm text-fg" role="status">
            {intro}
          </p>
        )}
        <p className="text-xs text-fg-muted">
          {tr('hermes.cm.intro_a')} <span className="font-mono">browser_vault</span>.
        </p>

        {createdId && (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900" role="status">
            {tr('hermes.cm.created')}
          </p>
        )}

        {!createdId && (
          <fieldset className="space-y-1">
            <legend className="label">{tr('hermes.cm.save_to')}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${mode === 'bitwarden' ? 'border-brand-600 bg-brand-50/50' : 'border-line'} ${bwUsable ? '' : 'opacity-50'}`}>
                <input type="radio" name={`${uid}-mode`} className="mt-1" checked={mode === 'bitwarden'} disabled={!bwUsable} onChange={() => setMode('bitwarden')} />
                <span>
                  <span className="block font-semibold">Bitwarden + Hermes</span>
                  <span className="block text-[11px] text-fg-muted">
                    {unlocked ? tr('hermes.cm.bw_open') : locked ? tr('hermes.cm.bw_locked_here') : tr('hermes.cm.bw_na')}
                  </span>
                </span>
              </label>
              <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${mode === 'hermes' ? 'border-brand-600 bg-brand-50/50' : 'border-line'}`}>
                <input type="radio" name={`${uid}-mode`} className="mt-1" checked={mode === 'hermes'} onChange={() => setMode('hermes')} />
                <span>
                  <span className="block font-semibold">{tr('hermes.cm.only_hermes')}</span>
                  <span className="block text-[11px] text-fg-muted">{tr('hermes.cm.only_hermes_sub')}</span>
                </span>
              </label>
            </div>
          </fieldset>
        )}

        <div>
          <label className="label" htmlFor={`${uid}-origin`}>
            {tr('hermes.cm.origin')}
          </label>
          <input
            id={`${uid}-origin`}
            className="input font-mono"
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={tr('hermes.cm.origin_ph')}
            value={origin}
            disabled={!!createdId}
            onChange={(e) => {
              setOrigin(e.target.value);
              if (!nameTouched) setName(hostOfOrigin(originOf(e.target.value)).replace(/^www\./, ''));
            }}
            required
          />
          {origin && !normOrigin && <p className="mt-1 text-[11px] text-brand-700">{tr('hermes.cm.origin_bad')}</p>}
          {normOrigin && normOrigin !== origin.trim() && <p className="mt-1 text-[11px] text-fg-muted">{tr('hermes.cm.saved_as', { origin: normOrigin })}</p>}
        </div>

        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            {tr('hermes.cm.item_name')}
          </label>
          <input
            id={`${uid}-name`}
            className="input"
            maxLength={80}
            value={name}
            disabled={!!createdId}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            required
          />
        </div>

        {!createdId && (
          <>
            <div>
              <label className="label" htmlFor={`${uid}-user`}>
                Username / email
              </label>
              <input id={`${uid}-user`} className="input" autoCapitalize="off" spellCheck={false} autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} required />
            </div>

            <div>
              <label className="label" htmlFor={`${uid}-pw`}>
                {tr('hermes.cm.pw')}
              </label>
              <div className="flex gap-2">
                <input
                  id={`${uid}-pw`}
                  className="input font-mono"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => setShowPw((s) => !s)} aria-pressed={showPw} aria-label={showPw ? tr('hermes.cm.hide_pw') : tr('hermes.cm.show_pw')}>
                  {showPw ? tr('hermes.cm.hide') : tr('hermes.cm.show')}
                </button>
                {unlocked && (
                  <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => void generate()} disabled={!!busy} title={tr('hermes.cm.gen_title')}>
                    {busy === 'gen' ? '…' : tr('hermes.cm.gen')}
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5">
                <label className="label !mb-0" htmlFor={`${uid}-totp`}>
                  {tr('hermes.cm.totp_label')}
                </label>
                <button
                  type="button"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-xs font-semibold text-fg-muted hover:bg-hover"
                  aria-label={tr('hermes.cm.totp_help_aria')}
                  aria-expanded={showHelp}
                  aria-controls={`${uid}-totp-help`}
                  title={tr('hermes.cm.totp_help_title')}
                  onClick={() => setShowHelp((h) => !h)}
                >
                  ?
                </button>
              </div>
              {showHelp && (
                <p id={`${uid}-totp-help`} className="mt-1 rounded-lg bg-sunken p-2 text-[11px] text-fg-muted">
                  {tr('hermes.cm.help_a')} <span className="font-mono">JBSWY3DPEHPK3PXP</span> {tr('hermes.cm.help_b')} <span className="font-mono">otpauth://…</span> {tr('hermes.cm.help_c')}
                </p>
              )}
              <input
                id={`${uid}-totp`}
                className="input mt-1 font-mono"
                type="password"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={tr('hermes.cm.totp_ph')}
                value={totpSecret}
                onChange={(e) => setTotpSecret(e.target.value)}
              />
            </div>
          </>
        )}

        {needUnlock && !createdId && (
          <div className="space-y-2 rounded-xl border border-line bg-sunken p-3">
            <p className="text-xs font-semibold text-fg">{tr('hermes.cm.unlock_bw')}</p>
            <div>
              <label className="label" htmlFor={`${uid}-master`}>
                {tr('hermes.cm.master')}
              </label>
              <input id={`${uid}-master`} className="input" type="password" autoComplete="off" value={master} onChange={(e) => setMaster(e.target.value)} required />
            </div>
            <CodeInput id={`${uid}-code`} value={code} onChange={setCode} />
            <p className="text-[11px] text-fg-muted">{tr('hermes.cm.after_unlock')}</p>
          </div>
        )}
        {mode === 'hermes' && needCode && (
          <div className="rounded-xl border border-line bg-sunken p-3">
            <CodeInput id={`${uid}-code-h`} value={code} onChange={setCode} />
          </div>
        )}

        {err && (
          <p className="text-sm font-medium text-brand-700" role="alert">
            {err}
          </p>
        )}
        {busy && busy !== 'gen' && (
          <p className="text-xs text-fg-muted" role="status">
            {busy}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          {onSkip ? (
            <button
              type="button"
              className="btn-outline flex-1"
              onClick={() => {
                if (busy && busy !== 'gen') return;
                clearSecrets();
                onSkip();
              }}
              disabled={!!busy && busy !== 'gen'}
            >
              {tr('hermes.cm.skip')}
            </button>
          ) : (
            <button type="button" className="btn-outline flex-1" onClick={close} disabled={!!busy && busy !== 'gen'}>
              {tr('hermes.cm.cancel')}
            </button>
          )}
          <button type="submit" className="btn-primary flex-1" disabled={!valid || (!!busy && busy !== 'gen') || status === null}>
            {onSkip ? tr('hermes.cm.b1') : createdId ? tr('hermes.cm.b2') : mode === 'hermes' ? tr('hermes.cm.b3') : needUnlock ? tr('hermes.cm.b4') : tr('hermes.cm.b5')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

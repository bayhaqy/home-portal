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
  if (!props.mfaEnabled) {
    return (
      <Sheet title="Simpan kredensial dengan aman" onClose={props.onClose}>
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Penyimpanan kredensial mewajibkan MFA. Aktifkan MFA di{' '}
          <a href="/settings" className="font-semibold underline">
            Settings
          </a>{' '}
          terlebih dahulu.
        </p>
        {props.onSkip && (
          <button type="button" className="btn-outline mt-3 w-full" onClick={props.onSkip}>
            Kirim tanpa kredensial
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
      setStatus({ status: 'error', error: 'Status Bitwarden tidak dapat dibaca.' });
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
      setErr(e instanceof Error ? e.message : 'Gagal membuat password.');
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
        setBusy('Menyimpan ke vault Hermes…');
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
        setBusy('Membuka Bitwarden…');
        await vapi('/api/vault/unlock', { method: 'POST', body: { password: master, totp: code } });
        setMaster('');
        setCode('');
        await loadStatus();
      }
      let id = createdId;
      if (!id) {
        setBusy('Menyimpan ke Bitwarden…');
        const r = await call<{ id: string }>('/api/vault/items', {
          method: 'POST',
          body: { type: 'login', name: label, username: username.trim(), password, totp: totpSecret.trim() || null, uris: [normOrigin] },
        });
        id = r.id;
        setCreatedId(id);
        setPassword('');
        setTotpSecret('');
      }
      setBusy('Membagikan ke Hermes…');
      await call('/api/vault/hermes', { method: 'POST', body: { action: 'share', id, origin: normOrigin } });
      clearSecrets();
      onSaved({ origin: normOrigin, name: label, where: 'bitwarden' });
    } catch (x) {
      if (x instanceof ApiError && x.code === 'cancelled') setErr('Dibatalkan.');
      else if (x instanceof ApiError && x.code === 'locked') {
        setErr('Bitwarden terkunci. Buka kunci dulu atau pilih "Simpan hanya di Hermes".');
        void loadStatus();
      } else setErr(x instanceof Error ? x.message : 'Gagal menyimpan.');
      setCode('');
    } finally {
      setBusy('');
    }
  };

  return (
    <Sheet title="Simpan kredensial dengan aman" onClose={close}>
      <form onSubmit={save} className="space-y-3" autoComplete="off">
        {intro && (
          <p className="rounded-xl border border-brand-200 bg-brand-50/60 p-2.5 text-sm text-fg" role="status">
            {intro}
          </p>
        )}
        <p className="text-xs text-fg-muted">
          Isian ini tidak masuk ke chat dan tidak pernah dilihat model AI. Hermes hanya mendapat pesan bahwa login untuk situs ini sudah tersedia, lalu mengisinya langsung ke halaman lewat <span className="font-mono">browser_vault</span>.
        </p>

        {createdId && (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900" role="status">
            Sudah tersimpan di Bitwarden. Tinggal dibagikan ke Hermes — tekan simpan lagi.
          </p>
        )}

        {!createdId && (
          <fieldset className="space-y-1">
            <legend className="label">Simpan ke</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${mode === 'bitwarden' ? 'border-brand-600 bg-brand-50/50' : 'border-line'} ${bwUsable ? '' : 'opacity-50'}`}>
                <input type="radio" name={`${uid}-mode`} className="mt-1" checked={mode === 'bitwarden'} disabled={!bwUsable} onChange={() => setMode('bitwarden')} />
                <span>
                  <span className="block font-semibold">Bitwarden + Hermes</span>
                  <span className="block text-[11px] text-fg-muted">
                    {unlocked ? 'Bitwarden terbuka' : locked ? 'Bitwarden terkunci — buka di sini' : 'Bitwarden tidak tersedia'}
                  </span>
                </span>
              </label>
              <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${mode === 'hermes' ? 'border-brand-600 bg-brand-50/50' : 'border-line'}`}>
                <input type="radio" name={`${uid}-mode`} className="mt-1" checked={mode === 'hermes'} onChange={() => setMode('hermes')} />
                <span>
                  <span className="block font-semibold">Simpan hanya di Hermes</span>
                  <span className="block text-[11px] text-fg-muted">Vault terenkripsi Hermes saja</span>
                </span>
              </label>
            </div>
          </fieldset>
        )}

        <div>
          <label className="label" htmlFor={`${uid}-origin`}>
            Situs (origin)
          </label>
          <input
            id={`${uid}-origin`}
            className="input font-mono"
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="https://contoh.com"
            value={origin}
            disabled={!!createdId}
            onChange={(e) => {
              setOrigin(e.target.value);
              if (!nameTouched) setName(hostOfOrigin(originOf(e.target.value)).replace(/^www\./, ''));
            }}
            required
          />
          {origin && !normOrigin && <p className="mt-1 text-[11px] text-brand-700">Situs tidak valid. Contoh: https://github.com</p>}
          {normOrigin && normOrigin !== origin.trim() && <p className="mt-1 text-[11px] text-fg-muted">Disimpan sebagai {normOrigin}</p>}
        </div>

        <div>
          <label className="label" htmlFor={`${uid}-name`}>
            Nama item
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
                Password situs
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
                <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => setShowPw((s) => !s)} aria-pressed={showPw} aria-label={showPw ? 'Sembunyikan password' : 'Tampilkan password'}>
                  {showPw ? 'Sembunyikan' : 'Tampilkan'}
                </button>
                {unlocked && (
                  <button type="button" className="btn-outline btn-sm min-h-11 shrink-0" onClick={() => void generate()} disabled={!!busy} title="Buat password acak yang kuat (Bitwarden)">
                    {busy === 'gen' ? '…' : 'Buat'}
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5">
                <label className="label !mb-0" htmlFor={`${uid}-totp`}>
                  Kunci 2FA situs (opsional) — isi jika akun situs ini memakai aplikasi authenticator; ini BUKAN kode MFA Home Portal
                </label>
                <button
                  type="button"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong text-xs font-semibold text-fg-muted hover:bg-hover"
                  aria-label="Bantuan kunci 2FA situs"
                  aria-expanded={showHelp}
                  aria-controls={`${uid}-totp-help`}
                  title="Kunci rahasia (seed) TOTP milik situs tujuan, biasanya teks seperti JBSWY3DPEHPK3PXP atau tautan otpauth://. Dengan ini Hermes bisa mengisi kode 2FA situs secara otomatis. Kosongkan jika situs tidak memakai 2FA."
                  onClick={() => setShowHelp((h) => !h)}
                >
                  ?
                </button>
              </div>
              {showHelp && (
                <p id={`${uid}-totp-help`} className="mt-1 rounded-lg bg-sunken p-2 text-[11px] text-fg-muted">
                  Kunci rahasia (seed) TOTP milik situs tujuan — biasanya teks seperti <span className="font-mono">JBSWY3DPEHPK3PXP</span> atau tautan <span className="font-mono">otpauth://…</span> yang muncul saat
                  mengaktifkan 2FA di situs itu. Dengan ini Hermes bisa mengisi kode 2FA situs otomatis. Bukan kode 6 digit dari authenticator portal ini.
                </p>
              )}
              <input
                id={`${uid}-totp`}
                className="input mt-1 font-mono"
                type="password"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Kosongkan jika tidak ada"
                value={totpSecret}
                onChange={(e) => setTotpSecret(e.target.value)}
              />
            </div>
          </>
        )}

        {needUnlock && !createdId && (
          <div className="space-y-2 rounded-xl border border-line bg-sunken p-3">
            <p className="text-xs font-semibold text-fg">Buka Bitwarden</p>
            <div>
              <label className="label" htmlFor={`${uid}-master`}>
                Master password Bitwarden
              </label>
              <input id={`${uid}-master`} className="input" type="password" autoComplete="off" value={master} onChange={(e) => setMaster(e.target.value)} required />
            </div>
            <CodeInput id={`${uid}-code`} value={code} onChange={setCode} />
            <p className="text-[11px] text-fg-muted">Setelah terbuka, simpan & bagikan berikutnya tidak meminta kode lagi selama Bitwarden tetap terbuka di sesi ini.</p>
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
              Kirim tanpa kredensial
            </button>
          ) : (
            <button type="button" className="btn-outline flex-1" onClick={close} disabled={!!busy && busy !== 'gen'}>
              Batal
            </button>
          )}
          <button type="submit" className="btn-primary flex-1" disabled={!valid || (!!busy && busy !== 'gen') || status === null}>
            {onSkip ? 'Simpan & lanjutkan' : createdId ? 'Bagikan ke Hermes' : mode === 'hermes' ? 'Simpan di Hermes' : needUnlock ? 'Buka & simpan' : 'Simpan & bagikan'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

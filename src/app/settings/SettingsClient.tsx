'use client';

import { useCallback, useEffect, useState } from 'react';
import { checkPassword } from '@/lib/password-policy';
import { useIntlTag, useT } from '@/lib/i18n/client';

interface SessionInfo {
  id: string;
  device: string;
  mobile: boolean;
  ip: string | null;
  createdAt: string | null;
  lastSeen: string | null;
  current: boolean;
  trusted: boolean;
}

function fmt(iso: string | null, tag: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(tag, {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

type Msg = { ok: boolean; text: string } | null;

function Notice({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p
      role="status"
      className={'mt-3 text-sm ' + (msg.ok ? 'text-emerald-700' : 'text-brand-700')}
    >
      {msg.text}
    </p>
  );
}

async function post(url: string, body?: unknown, netError = 'Network problem'): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { error: netError } };
  }
}

export default function SettingsClient({
  username,
  mfaEnabled,
  enrollmentRequired = false,
}: {
  username: string;
  mfaEnabled: boolean;
  /** MFA is mandatory: the account has none yet and is restricted to enrolling. */
  enrollmentRequired?: boolean;
}) {
  const t = useT();
  const tag = useIntlTag();
  // ---- password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwMsg, setPwMsg] = useState<Msg>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const checks = checkPassword(newPassword, username, t);
  const pwValid = checks.every((c) => c.ok) && newPassword === confirm && currentPassword.length > 0;

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    setPwBusy(true);
    const r = await post('/api/auth/password', { currentPassword, newPassword }, t('settings.net'));
    setPwBusy(false);
    if (!r.ok) {
      setPwMsg({ ok: false, text: String(r.data.error ?? t('settings.pw.fail')) });
      return;
    }
    const n = Number(r.data.revokedSessions ?? 0);
    setPwMsg({ ok: true, text: t('settings.pw.changed') + (n ? t('settings.pw.revoked', { n }) : '') });
    setCurrentPassword('');
    setNewPassword('');
    setConfirm('');
    void loadSessions();
  }

  // ---- MFA
  const [enabled, setEnabled] = useState(mfaEnabled);
  const [secret, setSecret] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaMsg, setMfaMsg] = useState<Msg>(null);
  const [mfaBusy, setMfaBusy] = useState(false);

  async function setupMfa() {
    setMfaMsg(null);
    setMfaBusy(true);
    const r = await post('/api/auth/mfa/setup', undefined, t('settings.net'));
    setMfaBusy(false);
    if (!r.ok) {
      setMfaMsg({ ok: false, text: String(r.data.error ?? t('common.failed')) });
      return;
    }
    setSecret(String(r.data.secret ?? ''));
    setQr(typeof r.data.qr === 'string' ? r.data.qr : null);
  }

  async function verifyMfa(action: 'enable' | 'disable') {
    setMfaMsg(null);
    setMfaBusy(true);
    const r = await post(
      '/api/auth/mfa/verify',
      action === 'disable' ? { token, action, password: mfaPassword } : { token, action },
      t('settings.net'),
    );
    setMfaBusy(false);
    if (!r.ok) {
      setMfaMsg({ ok: false, text: String(r.data.error ?? t('settings.mfa.verify_fail')) });
      return;
    }
    setMfaPassword('');
    if (action === 'enable' && enrollmentRequired) {
      // Enrollment done: the session now has full access.
      window.location.assign('/');
      return;
    }
    if (action === 'disable') {
      // MFA is mandatory: the account is now restricted to re-enrolling.
      window.location.reload();
      return;
    }
    setMfaMsg({ ok: true, text: t('settings.mfa.enabled_msg') });
    setEnabled(action === 'enable');
    setSecret('');
    setQr(null);
    setToken('');
    void loadSessions();
  }

  // ---- sessions
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [sesMsg, setSesMsg] = useState<Msg>(null);
  const [sesBusy, setSesBusy] = useState(false);

  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- intentional: React Compiler rule; fixing would alter runtime behaviour
  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/sessions', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { sessions: SessionInfo[] };
      setSessions(data.sessions);
    } catch {
      setSessions([]);
      setSesMsg({ ok: false, text: t('settings.ses.load_fail') });
    }
  }, [t]);

  useEffect(() => {
    if (!enrollmentRequired) void loadSessions();
  }, [loadSessions, enrollmentRequired]);

  async function logout() {
    await post('/api/auth/logout');
    window.location.assign('/login');
  }

  async function revoke(id: string) {
    setSesMsg(null);
    setSesBusy(true);
    try {
      const res = await fetch(`/api/auth/sessions/${id}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setSesMsg(res.ok ? { ok: true, text: t('settings.ses.revoked') } : { ok: false, text: data.error ?? t('common.failed') });
    } catch {
      setSesMsg({ ok: false, text: t('settings.net') });
    }
    setSesBusy(false);
    void loadSessions();
  }

  async function trust(id: string, trusted: boolean) {
    setSesBusy(true);
    setSesMsg(null);
    try {
      const res = await fetch(`/api/auth/sessions/${id}/trust`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trusted }) });
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setSesMsg(res.ok ? { ok: true, text: trusted ? t('settings.ses.trusted_msg') : t('settings.ses.untrusted_msg') } : { ok: false, text: d.error ?? t('settings.ses.change_fail') });
      await loadSessions();
    } catch {
      setSesMsg({ ok: false, text: t('settings.ses.server_fail') });
    } finally {
      setSesBusy(false);
    }
  }
  async function revokeOthers() {
    if (!window.confirm(t('settings.ses.confirm_others'))) return;
    setSesMsg(null);
    setSesBusy(true);
    const r = await post('/api/auth/sessions/revoke-others', undefined, t('settings.net'));
    setSesBusy(false);
    setSesMsg(
      r.ok
        ? { ok: true, text: t('settings.ses.others_done', { n: Number(r.data.revoked ?? 0) }) }
        : { ok: false, text: String(r.data.error ?? t('common.failed')) },
    );
    void loadSessions();
  }

  const others = sessions?.filter((s) => !s.current).length ?? 0;

  return (
    <div className="space-y-5">
      {enrollmentRequired && (
        <div role="alert" className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800">
          <strong className="block">{t('settings.mfa.required_title')}</strong>
          {t('settings.mfa.required_body')}
          <button type="button" onClick={() => void logout()} className="btn-outline btn-sm mt-3 block">
            {t('shell.logout')}
          </button>
        </div>
      )}

      {/* Password */}
      {!enrollmentRequired && (
      <form onSubmit={changePassword} className="card">
        <h2 className="card-title">{t('settings.pw.title')}</h2>
        <p className="card-sub">{t('settings.pw.sub')}</p>
        <div className="mt-4 grid max-w-md gap-3">
          <div>
            <label className="label" htmlFor="pw-cur">{t('settings.pw.current')}</label>
            <input
              id="pw-cur"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="input"
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="pw-new">{t('settings.pw.new')}</label>
            <input
              id="pw-new"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input"
              required
            />
            <ul className="mt-2 space-y-0.5 text-xs">
              {checks.map((c) => (
                <li key={c.id} className={c.ok ? 'text-emerald-700' : 'text-neutral-500'}>
                  {c.ok ? '✓' : '○'} {c.label}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <label className="label" htmlFor="pw-conf">{t('settings.pw.repeat')}</label>
            <input
              id="pw-conf"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="input"
              required
            />
            {confirm && newPassword !== confirm && (
              <p className="mt-1 text-xs text-brand-700">{t('settings.pw.mismatch')}</p>
            )}
          </div>
        </div>
        <button className="btn-primary mt-4" disabled={!pwValid || pwBusy}>
          {pwBusy ? t('settings.pw.saving') : t('settings.pw.title')}
        </button>
        <Notice msg={pwMsg} />
      </form>
      )}

      {/* MFA */}
      <div className="card">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="card-title">{t('settings.mfa.title')}</h2>
          <span className={enabled ? 'badge-green' : 'badge-amber'}>{enabled ? t('settings.mfa.on') : t('settings.mfa.off')}</span>
        </div>

        {!enabled && !secret && (
          <>
            <p className="card-sub">{t('settings.mfa.intro')}</p>
            <button onClick={() => void setupMfa()} className="btn-dark mt-4" disabled={mfaBusy}>
              {t('settings.mfa.setup')}
            </button>
          </>
        )}

        {!enabled && secret && (
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-neutral-600">
              {t('settings.mfa.scan')}
            </p>
            {qr && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt={t('settings.mfa.qr_alt')} width={208} height={208} className="rounded-xl border border-neutral-200" />
            )}
            <div>
              <span className="label">{t('settings.mfa.manual')}</span>
              <input readOnly value={secret} onFocus={(e) => e.currentTarget.select()} className="input max-w-md font-mono text-xs" />
            </div>
            <div className="max-w-xs">
              <label className="label" htmlFor="mfa-code">{t('settings.mfa.code')}</label>
              <input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={7}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="input"
              />
            </div>
            <button onClick={() => void verifyMfa('enable')} className="btn-primary" disabled={mfaBusy || token.replace(/\s/g, '').length !== 6}>
              {t('settings.mfa.verify_enable')}
            </button>
          </div>
        )}

        {enabled && (
          <div className="mt-4 max-w-xs space-y-3 text-sm">
            <p className="text-neutral-600">
              {t('settings.mfa.reset_info')}
            </p>
            <div>
              <label className="label" htmlFor="mfa-off-pw">{t('settings.pw.current')}</label>
              <input
                id="mfa-off-pw"
                type="password"
                autoComplete="current-password"
                value={mfaPassword}
                onChange={(e) => setMfaPassword(e.target.value)}
                className="input"
              />
            </div>
            <div>
              <label className="label" htmlFor="mfa-off">{t('settings.mfa.code')}</label>
              <input
                id="mfa-off"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={7}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="input"
              />
            </div>
            <button
              onClick={() => void verifyMfa('disable')}
              className="btn-danger"
              disabled={mfaBusy || !mfaPassword || token.replace(/\s/g, '').length !== 6}
            >
              {t('settings.mfa.reset')}
            </button>
          </div>
        )}
        <Notice msg={mfaMsg} />
      </div>

      {/* Sessions */}
      {!enrollmentRequired && (
      <div className="card">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="card-title">{t('settings.ses.title')}</h2>
            <p className="card-sub">{t('settings.ses.sub')}</p>
          </div>
          <button onClick={() => void revokeOthers()} className="btn-danger sm:ml-auto" disabled={sesBusy || others === 0}>
            {t('settings.ses.revoke_others')}
          </button>
        </div>

        <ul className="mt-4 divide-y divide-neutral-100">
          {sessions === null && <li className="py-4 text-sm text-neutral-500">{t('common.loading')}</li>}
          {sessions?.length === 0 && <li className="py-4 text-sm text-neutral-500">{t('settings.ses.none')}</li>}
          {sessions?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  {s.device}
                  {s.mobile && <span className="badge-gray">Mobile</span>}
                  {s.current && <span className="badge-green">{t('settings.ses.this')}</span>}
                  {s.trusted && <span className="badge-dark">{t('settings.ses.trusted')}</span>}
                </div>
                <div className="mt-0.5 text-xs text-neutral-500">
                  {t('settings.ses.line', { ip: s.ip ?? '—', created: fmt(s.createdAt, tag), seen: fmt(s.lastSeen, tag) })}
                </div>
              </div>
              {(s.current || s.trusted) && (
                <button onClick={() => void trust(s.id, !s.trusted)} className="btn-outline btn-sm" disabled={sesBusy}>
                  {s.trusted ? t('settings.ses.untrust') : t('settings.ses.trust')}
                </button>
              )}
              {!s.current && (
                <button onClick={() => void revoke(s.id)} className="btn-outline btn-sm" disabled={sesBusy}>
                  {t('settings.ses.revoke')}
                </button>
              )}
            </li>
          ))}
        </ul>
        <Notice msg={sesMsg} />
      </div>
      )}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BrandMark, Icon } from '../components/Icons';
import { useT, useLocale } from '@/lib/i18n/client';
import LanguageSwitcher from '@/lib/i18n/LanguageSwitcher';

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id?: string): void;
  remove(id?: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}
const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export default function LoginClient({ brand }: { brand: string }) {
  const router = useRouter();
  const t = useT();
  const locale = useLocale();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retryIn, setRetryIn] = useState(0);
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState('');
  const captchaEl = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  // Site key comes from the server (null = CAPTCHA off -> page behaves as before).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/captcha', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { siteKey?: string | null } | null) => {
        if (!cancelled && d?.siteKey) setSiteKey(d.siteKey);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    const mount = () => {
      if (cancelled || widgetId.current !== null || !captchaEl.current || !window.turnstile) return;
      widgetId.current = window.turnstile.render(captchaEl.current, {
        sitekey: siteKey,
        theme: 'auto',
        language: locale,
        callback: (t: string) => setCaptchaToken(t),
        'expired-callback': () => setCaptchaToken(''),
        'error-callback': () => {
          setCaptchaToken('');
          setError(t('login.captcha_failed'));
        },
      });
    };
    if (window.turnstile) mount();
    else {
      let s = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
      if (!s) {
        s = document.createElement('script');
        s.src = TURNSTILE_SRC;
        s.async = true;
        s.defer = true;
        s.dataset.turnstile = '1';
        document.head.appendChild(s);
      }
      s.addEventListener('load', mount);
      s.addEventListener('error', () => !cancelled && setError(t('login.captcha_unreachable')));
    }
    return () => {
      cancelled = true;
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, locale, t]);

  const resetCaptcha = useCallback(() => {
    setCaptchaToken('');
    if (widgetId.current !== null) window.turnstile?.reset(widgetId.current);
  }, []);

  // A signed-in account that has not enrolled MFA yet is bounced here by every
  // page (MFA is mandatory); send it to the enrollment screen instead.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { mfaEnrollmentRequired?: boolean } | null) => {
        if (!cancelled && d?.mfaEnrollmentRequired) router.replace('/settings');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    if (retryIn <= 0) return;
    const t = setTimeout(() => setRetryIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [retryIn]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || retryIn > 0 || (siteKey && !captchaToken)) return;
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          totp: mfaRequired ? totp : undefined,
          captchaToken: siteKey ? captchaToken : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (siteKey && !(res.ok && !data.mfaRequired)) resetCaptcha(); // tokens are single-use
      if (data.mfaRequired) {
        setMfaRequired(true);
        return;
      }
      if (res.status === 429) {
        const secs = Math.max(1, Math.ceil(Number(data.retryAfterSeconds) || 30));
        setRetryIn(secs);
        setError(data.error || t('login.too_many'));
        return;
      }
      if (!res.ok) {
        setError(data.error || t('login.failed'));
        return;
      }
      if (data.mfaEnrollmentRequired) {
        // MFA is mandatory: the session is restricted until enrollment.
        window.location.assign('/settings');
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError(t('common.network_error'));
    } finally {
      setBusy(false);
    }
  }

  function backToPassword() {
    setMfaRequired(false);
    setTotp('');
    setError('');
  }

  const locked = retryIn > 0;

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <aside className="relative hidden overflow-hidden bg-ink-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -bottom-24 -left-24 h-96 w-96 rounded-full bg-brand-600/30 blur-3xl" aria-hidden="true" />
        <div className="absolute top-0 right-0 h-full w-1.5 bg-brand-600" aria-hidden="true" />
        <div className="relative flex items-center gap-3">
          <BrandMark className="h-11 w-11" />
          <span className="text-lg font-bold">{brand}</span>
        </div>
        <div className="relative max-w-md">
          <h2 className="text-4xl leading-tight font-bold tracking-tight">
            {t('login.hero1')}<span className="text-brand-500">{t('login.hero2')}</span>.
          </h2>
          <p className="mt-4 text-neutral-300">
            {t('login.hero_sub')}
          </p>
        </div>
        <p className="relative text-xs text-neutral-400">{t('login.restricted')}</p>
      </aside>

      <main className="relative flex flex-col items-center justify-center bg-ink-950 px-4 py-8 lg:bg-neutral-50" style={{ paddingTop: 'max(2rem, env(safe-area-inset-top))', paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
        <div className="absolute top-3 right-3 z-10 sm:top-4 sm:right-4" style={{ marginTop: 'env(safe-area-inset-top)' }}>
          <LanguageSwitcher variant="login" />
        </div>
        <div className="mb-6 flex items-center gap-3 text-white lg:hidden">
          <BrandMark className="h-11 w-11" />
          <span className="text-lg font-bold">{brand}</span>
        </div>

        <form
          onSubmit={submit}
          className="w-full max-w-sm rounded-2xl border border-neutral-200 bg-white p-6 shadow-xl sm:p-8"
          aria-busy={busy}
        >
          <h1 className="text-xl font-bold tracking-tight">
            {mfaRequired ? t('login.title_mfa') : t('login.title')}
          </h1>
          <p className="mt-1 text-sm text-neutral-600">
            {mfaRequired
              ? t('login.sub_mfa')
              : t('login.sub')}
          </p>

          {!mfaRequired ? (
            <div className="mt-5 space-y-4">
              <div>
                <label htmlFor="username" className="label">{t('login.username')}</label>
                <input
                  id="username"
                  className="input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  autoFocus
                />
              </div>
              <div>
                <label htmlFor="password" className="label">{t('login.password')}</label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPw ? 'text' : 'password'}
                    className="input pr-12"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? t('login.hide_pw') : t('login.show_pw')}
                    aria-pressed={showPw}
                    className="absolute top-0 right-0 inline-flex h-full w-11 items-center justify-center text-neutral-500 hover:text-ink-950"
                  >
                    <Icon name={showPw ? 'eyeOff' : 'eye'} className="h-5 w-5" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-5">
              <label htmlFor="totp" className="label">{t('login.totp')}</label>
              <input
                id="totp"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                className="input text-center font-mono text-2xl tracking-[0.5em]"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                autoComplete="one-time-code"
                placeholder="000000"
                required
                autoFocus
              />
            </div>
          )}

          {siteKey && (
            <div className="mt-4 flex min-h-[65px] justify-center">
              <div ref={captchaEl} />
            </div>
          )}

          <div aria-live="polite" className="mt-4 empty:hidden">
            {error && (
              <p role="alert" className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-brand-800">
                {error}
                {locked && <strong className="block">{t('login.retry_in', { s: retryIn })}</strong>}
              </p>
            )}
          </div>

          <button
            disabled={busy || locked || (!!siteKey && !captchaToken) || (mfaRequired && totp.length < 6)}
            className="btn-primary mt-5 w-full"
          >
            {busy
              ? t('common.processing')
              : locked
                ? t('login.retry_in', { s: retryIn })
                : mfaRequired
                  ? t('login.verify')
                  : t('login.title')}
          </button>

          {mfaRequired ? (
            <button type="button" onClick={backToPassword} className="btn-ghost mt-2 w-full">
              {t('common.back')}
            </button>
          ) : (
            <>
              <div className="my-4 flex items-center gap-3 text-xs text-neutral-500">
                <span className="h-px flex-1 bg-neutral-200" />
                {t('login.or')}
                <span className="h-px flex-1 bg-neutral-200" />
              </div>
              <a href="/api/auth/access" className="btn-outline w-full">
                {t('login.access')}
              </a>
            </>
          )}
        </form>
      </main>
    </div>
  );
}

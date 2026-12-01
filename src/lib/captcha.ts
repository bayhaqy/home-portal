// Cloudflare Turnstile. Edge-safe (no node imports): csp.ts uses captchaEnabled() too.
// The secret key stays server-side; the site key reaches the browser via GET /api/auth/captcha.
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function captchaEnabled(): boolean {
  return !!(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY) && process.env.HOME_CAPTCHA_ENFORCE !== '0';
}

export function captchaSiteKey(): string | null {
  return captchaEnabled() ? (process.env.TURNSTILE_SITE_KEY as string) : null;
}

/**
 * Direct loopback client (the server only listens on 127.0.0.1; server.js strips proxy headers from
 * non-loopback peers). Everything arriving via cloudflared carries cf-connecting-ip / x-forwarded-for,
 * so a request with none of them is local to this PC. Skipped as lockout safety.
 */
export function isDirectLoopback(headers: { get(name: string): string | null }): boolean {
  return !headers.get('cf-connecting-ip') && !headers.get('x-forwarded-for') && !headers.get('x-real-ip');
}

export type CaptchaResult = 'ok' | 'invalid' | 'unavailable';

/** 'unavailable' = siteverify unreachable / timed out / non-2xx (caller fails open and audits). */
export async function verifyCaptcha(token: unknown, ip: string | null): Promise<CaptchaResult> {
  if (typeof token !== 'string' || !token || token.length > 4096) return 'invalid';
  try {
    const form = new URLSearchParams();
    form.set('secret', process.env.TURNSTILE_SECRET_KEY as string);
    form.set('response', token);
    if (ip) form.set('remoteip', ip);
    const res = await fetch(SITEVERIFY, { method: 'POST', body: form, signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (!res.ok) return 'unavailable';
    const data = (await res.json()) as { success?: boolean };
    return data.success === true ? 'ok' : 'invalid';
  } catch {
    return 'unavailable';
  }
}

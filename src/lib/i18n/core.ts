// Dependency-free i18n core, safe to import from both server and client code.
import { en } from './en';
import { id } from './id';

export type Locale = 'en' | 'id';
export const LOCALES: readonly Locale[] = ['en', 'id'];
export const LANG_COOKIE = 'portal.lang';
export type MessageKey = keyof typeof en;
export type Vars = Record<string, string | number>;

const DICTS: Record<Locale, Record<string, string>> = { en, id };

export function normalizeLocale(v: string | null | undefined): Locale | null {
  const s = (v ?? '').trim().toLowerCase().slice(0, 2);
  return s === 'en' || s === 'id' ? s : null;
}

/** Locale used when the visitor has not chosen one (env HOME_DEFAULT_LOCALE, default "id"). Server only. */
export function defaultLocale(): Locale {
  return normalizeLocale(process.env.HOME_DEFAULT_LOCALE) ?? 'id';
}

export function translate(locale: Locale, key: MessageKey, vars?: Vars): string {
  const raw = DICTS[locale][key] ?? en[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export type TFn = (key: MessageKey, vars?: Vars) => string;

export function makeT(locale: Locale): TFn {
  return (key, vars) => translate(locale, key, vars);
}

/** BCP-47 tag for Intl formatting. */
export function intlTag(locale: Locale): string {
  return locale === 'id' ? 'id-ID' : 'en-GB';
}

/** Translator for an API request (reads the "portal.lang" cookie, else HOME_DEFAULT_LOCALE). Server only. */
export function reqT(req: { cookies: { get(name: string): { value: string } | undefined } }): TFn {
  return makeT(normalizeLocale(req.cookies.get(LANG_COOKIE)?.value) ?? defaultLocale());
}

/** Persist the visitor's choice (browser only; the cookie holds just "en" or "id"). */
export function writeLangCookie(l: Locale): void {
  document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
}

// Browser-side translator for non-React camera helpers (formatters, canvas drawing, hooks).
import { LANG_COOKIE, intlTag, makeT, normalizeLocale, type Locale, type TFn } from '@/lib/i18n/core';

export function clientLocale(): Locale {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`));
    return normalizeLocale(m ? decodeURIComponent(m[1]) : null) ?? 'id';
  } catch {
    return 'id';
  }
}

/** Translator for the visitor's chosen language (reads the cookie at call time). */
export function ct(): TFn {
  return makeT(clientLocale());
}

/** BCP-47 tag for Intl formatting in the visitor's language. */
export function ctag(): string {
  return intlTag(clientLocale());
}

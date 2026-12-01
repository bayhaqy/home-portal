import { cookies } from 'next/headers';
import { LANG_COOKIE, defaultLocale, makeT, normalizeLocale, type Locale, type TFn } from './core';

/** Resolve the request locale: cookie "portal.lang", else HOME_DEFAULT_LOCALE, else "en". */
export async function getLocale(): Promise<Locale> {
  try {
    const store = await cookies();
    return normalizeLocale(store.get(LANG_COOKIE)?.value) ?? defaultLocale();
  } catch {
    return defaultLocale();
  }
}

export async function getT(): Promise<TFn> {
  return makeT(await getLocale());
}

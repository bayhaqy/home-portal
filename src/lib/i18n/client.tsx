'use client';

import { createContext, useContext, useMemo } from 'react';
import { intlTag, makeT, type Locale, type TFn } from './core';

interface Ctx {
  locale: Locale;
  t: TFn;
}
const I18nContext = createContext<Ctx>({ locale: 'id', t: makeT('id') });

export function I18nProvider({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  const value = useMemo(() => ({ locale, t: makeT(locale) }), [locale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Translation function for client components. */
export function useT(): TFn {
  return useContext(I18nContext).t;
}

export function useLocale(): Locale {
  return useContext(I18nContext).locale;
}

export function useIntlTag(): string {
  return intlTag(useContext(I18nContext).locale);
}

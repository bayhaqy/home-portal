'use client';

import { useRouter } from 'next/navigation';
import { LOCALES, writeLangCookie, type Locale } from './core';
import { useLocale, useT } from './client';

/** Small EN | ID toggle. Persists the choice in the "portal.lang" cookie (no personal data). */
export default function LanguageSwitcher({ dark = false }: { dark?: boolean }) {
  const router = useRouter();
  const locale = useLocale();
  const t = useT();

  function choose(l: Locale) {
    if (l === locale) return;
    writeLangCookie(l);
    router.refresh();
  }

  return (
    <div role="group" aria-label={t('lang.label')} className="inline-flex items-center gap-0.5 text-xs font-semibold">
      {LOCALES.map((l) => {
        const on = l === locale;
        return (
          <button
            key={l}
            type="button"
            onClick={() => choose(l)}
            aria-pressed={on}
            lang={l}
            className={`inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg px-2 uppercase ${
              on
                ? dark
                  ? 'bg-white/15 text-white'
                  : 'bg-ink-950 text-white'
                : dark
                  ? 'text-neutral-400 hover:text-white'
                  : 'text-neutral-600 hover:bg-neutral-100'
            }`}
          >
            {l}
          </button>
        );
      })}
    </div>
  );
}

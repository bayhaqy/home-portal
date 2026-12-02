'use client';

import { useRouter } from 'next/navigation';
import { writeLangCookie, type Locale } from './core';
import { useLocale, useT } from './client';

// Display order: Indonesian first (the portal default), then English.
const ORDER: readonly Locale[] = ['id', 'en'];

type Variant = 'light' | 'dark' | 'login';

const WRAP: Record<Variant, string> = {
  light: 'border-neutral-200 bg-white',
  dark: 'border-white/20 bg-white/5',
  // Login: dark panel on small screens, light panel from lg up.
  login: 'border-white/20 bg-white/5 lg:border-neutral-200 lg:bg-white',
};
const ON: Record<Variant, string> = {
  light: 'bg-ink-950 text-white',
  dark: 'bg-white/20 text-white',
  login: 'bg-white/20 text-white lg:bg-ink-950',
};
const OFF: Record<Variant, string> = {
  light: 'text-neutral-600 hover:bg-neutral-100',
  dark: 'text-neutral-300 hover:text-white',
  login: 'text-neutral-300 hover:text-white lg:text-neutral-600 lg:hover:bg-neutral-100 lg:hover:text-ink-950',
};

/**
 * Compact "ID | EN" toggle. Persists the choice in the "portal.lang" cookie (no personal data) and
 * refreshes the server components so the page re-renders in the new language without a reload.
 */
export default function LanguageSwitcher({ variant = 'light' }: { variant?: Variant }) {
  const router = useRouter();
  const locale = useLocale();
  const t = useT();

  function choose(l: Locale) {
    if (l === locale) return;
    writeLangCookie(l);
    router.refresh();
  }

  return (
    <div
      role="group"
      aria-label={t('lang.label')}
      className={`inline-flex shrink-0 items-center rounded-lg border p-0.5 text-xs font-semibold ${WRAP[variant]}`}
    >
      {ORDER.map((l, i) => {
        const on = l === locale;
        return (
          <span key={l} className="inline-flex items-center">
            {i > 0 && <span aria-hidden="true" className="px-px text-[10px] opacity-40">|</span>}
            <button
              type="button"
              onClick={() => choose(l)}
              aria-pressed={on}
              lang={l}
              title={l === 'id' ? 'Bahasa Indonesia' : 'English'}
              className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 uppercase focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 ${on ? ON[variant] : OFF[variant]}`}
            >
              {l}
            </button>
          </span>
        );
      })}
    </div>
  );
}

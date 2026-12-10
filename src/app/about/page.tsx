import type { Metadata } from 'next';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import { CHANGES, STACK } from './content';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: makeT(await getLocale())('about.title') };
}

export default async function AboutPage() {
  const loc = await getLocale();
  const t = makeT(loc);
  const l = loc === 'en' ? 'en' : 'id';
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">{t('about.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('about.desc')}</p>
      </header>

      <section className="card space-y-2 p-5">
        <h2 className="text-lg font-semibold">{t('about.owner_h')}</h2>
        <p className="text-sm leading-relaxed">{t('about.owner_p1')}</p>
        <p className="text-sm leading-relaxed">{t('about.owner_p2')}</p>
        <p className="text-sm leading-relaxed text-fg-muted">
          <strong>{t('about.public')}:</strong> {t('about.public_p')}
        </p>
      </section>

      <section className="card space-y-2 p-5">
        <h2 className="text-lg font-semibold">{t('about.stack_h')}</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {STACK.map((s) => (
            <li key={s.en}>{s[l]}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">{t('about.changes_h')}</h2>
          <p className="text-xs text-fg-subtle">{t('about.changes_note')}</p>
        </div>
        <ol className="space-y-3">
          {CHANGES.map((c, i) => (
            <li key={i} className="card p-5">
              <div className="flex flex-wrap items-baseline gap-2">
                <time className="tnum text-xs font-semibold text-fg-subtle" dateTime={c.date}>
                  {c.date}
                </time>
                <h3 className="text-base font-semibold">{c.title[l]}</h3>
              </div>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed">
                {c.items[l].map((it, j) => (
                  <li key={j}>{it}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

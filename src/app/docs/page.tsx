import type { Metadata } from 'next';
import { GUIDE_MD_ID, GUIDE_MD_EN } from './content';
import { getLocale } from '@/lib/i18n/server';
import { makeT } from '@/lib/i18n/core';
import { parseDocs } from './render';
import DocsSearch from './DocsSearch';

export async function generateMetadata(): Promise<Metadata> {
  return { title: makeT(await getLocale())('docs.title') };
}

function TocList({ toc }: { toc: ReturnType<typeof parseDocs>['sections'] }) {
  return (
    <ol className="space-y-0.5 text-sm">
      {toc.map(({ toc: t }) => (
        <li key={t.id}>
          <a
            href={`#${t.id}`}
            className="block rounded-lg px-3 py-2 font-medium text-neutral-700 hover:bg-neutral-100 hover:text-brand-700"
          >
            {t.title}
          </a>
        </li>
      ))}
    </ol>
  );
}

export default async function DocsPage() {
  const locale = await getLocale();
  const t = makeT(locale);
  const { title, intro, sections } = parseDocs(locale === 'id' ? GUIDE_MD_ID : GUIDE_MD_EN);

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-5">
        <h1 className="page-title">{title}</h1>
        <p className="page-sub">{t('docs.sub')}</p>
      </header>

      <DocsSearch markdown={locale === 'id' ? GUIDE_MD_ID : GUIDE_MD_EN} />

      <div className="lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8">
        {/* Mobile: collapsible table of contents */}
        <details className="card mb-4 p-0! lg:hidden">
          <summary className="cursor-pointer list-none px-4 py-3 text-sm font-semibold text-ink-950 marker:hidden">
            {t('docs.toc')} <span className="font-normal text-neutral-500">{t('docs.toc_hint')}</span>
          </summary>
          <nav aria-label={t('docs.toc')} className="border-t border-neutral-200 p-2">
            <TocList toc={sections} />
          </nav>
        </details>

        {/* Desktop: sticky table of contents */}
        <aside className="hidden lg:block">
          <nav aria-label={t('docs.toc')} className="sticky top-0 max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-2 shadow-sm">
            <p className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">{t('docs.toc')}</p>
            <TocList toc={sections} />
          </nav>
        </aside>

        <div className="min-w-0 space-y-5">
          {intro.length > 0 && <div className="card">{intro}</div>}
          {sections.map(({ toc, body }) => (
            <section key={toc.id} id={toc.id} aria-labelledby={`${toc.id}-h`} className="card scroll-mt-4">
              <h2 id={`${toc.id}-h`} className="text-lg font-bold tracking-tight text-ink-950">
                {toc.title}
              </h2>
              {body}
              <p className="mt-5 text-right text-xs">
                <a href="#konten" className="font-medium text-neutral-500 hover:text-brand-700">{t('docs.top')}</a>
              </p>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

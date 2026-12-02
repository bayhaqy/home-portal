'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { buildIndex, search, snippet, tokenize } from './search';

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const out: ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    if (s > pos) out.push(text.slice(pos, s));
    out.push(
      <mark key={i} className="rounded bg-amber-200 px-0.5 text-ink-950">
        {text.slice(s, e)}
      </mark>,
    );
    pos = e;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return <>{out}</>;
}

export default function DocsSearch({ markdown }: { markdown: string }) {
  const t = useT();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const index = useMemo(() => buildIndex(markdown), [markdown]);

  // Debounce the query.
  useEffect(() => {
    const h = setTimeout(() => setQuery(value), 150);
    return () => clearTimeout(h);
  }, [value]);

  // '/' focuses the box (not while typing elsewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const active = tokenize(query).length > 0;
  const { hits, total } = useMemo(() => search(index, query), [index, query]);

  const clear = () => {
    setValue('');
    setQuery('');
    inputRef.current?.focus();
  };

  const status = !active ? '' : total === 0 ? t('docs.search.none', { q: query.trim() }) : t('docs.search.count', { n: total });

  return (
    <div className="sticky top-0 z-20 -mx-1 mb-4 bg-white/95 px-1 py-2 backdrop-blur lg:static lg:mx-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
      <label htmlFor={id} className="sr-only">
        {t('docs.search.label')}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          type="search"
          value={value}
          autoComplete="off"
          spellCheck={false}
          placeholder={t('docs.search.placeholder')}
          aria-controls={`${id}-results`}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value) {
              e.preventDefault();
              clear();
            }
          }}
          className="input pr-24 [&::-webkit-search-cancel-button]:appearance-none"
        />
        <div className="absolute inset-y-0 right-2 flex items-center gap-1.5">
          {value ? (
            <button type="button" onClick={clear} className="rounded-lg px-2 py-1 text-xs font-semibold text-neutral-600 hover:bg-neutral-100 hover:text-brand-700">
              {t('docs.search.clear')}
            </button>
          ) : (
            <kbd aria-hidden="true" className="hidden rounded border border-neutral-300 px-1.5 text-xs text-neutral-500 sm:inline">/</kbd>
          )}
        </div>
      </div>
      <p role="status" aria-live="polite" className={active ? 'mt-1.5 px-1 text-xs text-neutral-600' : 'sr-only'}>
        {status}
      </p>
      {active && hits.length > 0 && (
        <ul id={`${id}-results`} className="mt-2 max-h-[50dvh] divide-y divide-neutral-100 overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-sm">
          {hits.map(({ entry, ranges }, i) => {
            const sn = snippet(entry.text, ranges);
            return (
              <li key={`${entry.anchor}-${i}`}>
                <a
                  href={`#${entry.anchor}`}
                  onClick={() => document.getElementById(entry.anchor)?.scrollIntoView({ block: 'start' })}
                  className="block px-3 py-2 text-sm hover:bg-neutral-100"
                >
                  <span className="block text-[11px] font-semibold tracking-wide text-brand-700 uppercase">{entry.sectionTitle}</span>
                  <span className="block leading-snug text-neutral-700">
                    <Highlighted text={sn.text} ranges={sn.ranges} />
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {active && total > hits.length && (
        <p className="mt-1 px-1 text-xs text-neutral-500">{t('docs.search.more', { n: total - hits.length })}</p>
      )}
    </div>
  );
}

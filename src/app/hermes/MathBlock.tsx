'use client';

// KaTeX rendering (trust:false, throwOnError:false). This module is loaded
// lazily (next/dynamic from Markdown) so katex + its CSS/fonts stay out of the
// first bundle. KaTeX's own HTML output is the only HTML injected here.
import 'katex/dist/katex.min.css';
import katex from 'katex';
import { useMemo } from 'react';

export default function MathBlock({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        trust: false,
        throwOnError: false,
        output: 'htmlAndMathml',
        maxSize: 20,
        maxExpand: 500,
        strict: 'ignore',
      });
    } catch {
      return null;
    }
  }, [tex, display]);
  if (html === null) return <code className="font-mono text-[0.85em]">{tex}</code>;
  return display ? (
    <div className="my-3 overflow-x-auto overflow-y-hidden py-1 text-center" role="math" aria-label={tex} dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span role="math" aria-label={tex} dangerouslySetInnerHTML={{ __html: html }} />
  );
}

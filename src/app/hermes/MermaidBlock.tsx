'use client';

// Mermaid diagrams, rendered client-side with securityLevel:'strict' (labels
// sanitised, no click handlers / scripts). Lazy-loaded (next/dynamic) so the
// library never touches the first bundle. Mermaid does not need 'unsafe-eval':
// if rendering still fails (syntax error, CSP), the source is shown as a code
// block with a note. The SVG is library output from strict mode.
import { useEffect, useId, useState } from 'react';
import { CodeBlock } from './Markdown';
import { ht } from './i18n-helper';

let initialised = false;

export default function MermaidBlock({ code }: { code: string }) {
  const rid = useId().replace(/[^A-Za-z0-9]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let dead = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setError(null);
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        if (!initialised) {
          mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: 'inherit', deterministicIds: false });
          initialised = true;
        }
        const { svg: out } = await mermaid.render(`mmd${rid}${Math.random().toString(36).slice(2, 8)}`, code);
        if (!dead) setSvg(out);
      } catch (e) {
        document.getElementById(`dmmd${rid}`)?.remove();
        if (!dead) setError(e instanceof Error ? e.message.split('\n')[0]?.slice(0, 160) ?? 'error' : 'error');
      }
    })();
    return () => {
      dead = true;
    };
  }, [code, rid]);

  if (error) {
    return (
      <div>
        <p className="mt-3 text-[11px] text-neutral-500">{ht('hermes.mm.fail', { error })}</p>
        <CodeBlock code={code} lang="mermaid" />
      </div>
    );
  }
  const download = () => {
    if (!svg) return;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.svg';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-neutral-200">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-50 px-3 py-2">
        <span className="text-xs font-semibold">{ht('hermes.mm.diagram')}</span>
        <span className="flex flex-wrap gap-1.5">
          <button type="button" className="btn-outline btn-sm" onClick={() => setShowSource((s) => !s)} aria-pressed={showSource}>
            {showSource ? ht('hermes.mm.see_diagram') : ht('hermes.mm.see_src')}
          </button>
          <button type="button" className="btn-outline btn-sm" onClick={download} disabled={!svg}>
            {ht('hermes.mm.dl')}
          </button>
        </span>
      </div>
      {showSource ? (
        <CodeBlock code={code} lang="mermaid" />
      ) : svg ? (
        <div className="overflow-x-auto bg-white p-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <p className="px-3 py-4 text-xs text-neutral-500">{ht('hermes.mm.making')}</p>
      )}
    </div>
  );
}

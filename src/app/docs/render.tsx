import type { ReactNode } from 'react';

// Minimal Markdown renderer for docs/en/GUIDE.md and docs/id/GUIDE.id.md (the only inputs). Supports:
// "## Title {#id}", "### Sub", paragraphs, "-" and "1." lists, tables,
// ``` code fences, "> **Label:** text" callouts, `code`, **bold**, [t](#a).

export interface TocEntry {
  id: string;
  title: string;
  subs: { id: string; title: string }[];
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function inline(text: string, keyBase: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((p, i) => {
    const key = `${keyBase}-${i}`;
    if (p.startsWith('`') && p.endsWith('`') && p.length > 1) {
      return (
        <code key={key} className="rounded bg-neutral-100 px-1 py-0.5 font-mono text-[0.85em] break-words text-ink-950">
          {p.slice(1, -1)}
        </code>
      );
    }
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
      return <strong key={key} className="font-semibold text-ink-950">{p.slice(2, -2)}</strong>;
    }
    const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
    if (m) {
      return (
        <a key={key} href={m[2]} className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800">
          {m[1]}
        </a>
      );
    }
    return p;
  });
}

function splitRow(line: string): string[] {
  return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

const CALLOUT: Record<string, { box: string; label: string }> = {
  Penting: { box: 'border-amber-300 bg-amber-50', label: 'text-amber-800' },
  Peringatan: { box: 'border-brand-300 bg-brand-50', label: 'text-brand-800' },
  'Peringatan risiko': { box: 'border-brand-300 bg-brand-50', label: 'text-brand-800' },
  Tips: { box: 'border-emerald-300 bg-emerald-50', label: 'text-emerald-800' },
  Catatan: { box: 'border-neutral-300 bg-neutral-100', label: 'text-neutral-700' },
};

export function parseDocs(md: string): { title: string; intro: ReactNode[]; sections: { toc: TocEntry; body: ReactNode[] }[] } {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let title = 'Panduan';
  const intro: ReactNode[] = [];
  const sections: { toc: TocEntry; body: ReactNode[] }[] = [];
  let current: ReactNode[] = intro;
  let k = 0;
  const key = () => `b${k++}`;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith('# ')) {
      title = line.slice(2).trim();
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      const m = /^##\s+(.*?)(?:\s*\{#([\w-]+)\})?\s*$/.exec(line)!;
      const t = m[1];
      const id = m[2] ?? slug(t);
      const entry: TocEntry = { id, title: t, subs: [] };
      const body: ReactNode[] = [];
      sections.push({ toc: entry, body });
      current = body;
      i++;
      continue;
    }
    if (line.startsWith('### ')) {
      const t = line.slice(4).trim();
      const last = sections[sections.length - 1];
      const id = `${last ? last.toc.id : 'x'}-${slug(t)}`;
      last?.toc.subs.push({ id, title: t });
      current.push(
        <h3 key={key()} id={id} className="mt-6 scroll-mt-4 text-base font-bold text-ink-950">
          {t}
        </h3>,
      );
      i++;
      continue;
    }
    if (line.startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      current.push(
        <pre key={key()} className="my-3 overflow-x-auto rounded-xl bg-ink-950 p-3 text-xs leading-relaxed text-neutral-100">
          <code className="font-mono">{buf.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    if (line.startsWith('>')) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) buf.push(lines[i++].replace(/^>\s?/, ''));
      const text = buf.join(' ');
      const lm = /^\*\*([^*:]+):\*\*\s*(.*)$/.exec(text);
      const style = (lm && CALLOUT[lm[1]]) || CALLOUT.Catatan;
      current.push(
        <div key={key()} role="note" className={`my-3 rounded-xl border p-3 text-sm leading-relaxed ${style.box}`}>
          {lm ? (
            <>
              <span className={`font-bold ${style.label}`}>{lm[1]}: </span>
              {inline(lm[2], `c${k}`)}
            </>
          ) : (
            inline(text, `c${k}`)
          )}
        </div>,
      );
      continue;
    }
    if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        const r = lines[i++];
        if (/^\|[\s:|-]+\|$/.test(r)) continue;
        rows.push(splitRow(r));
      }
      const [head, ...rest] = rows;
      current.push(
        <div key={key()} className="my-3 overflow-x-auto rounded-xl border border-neutral-200">
          <table className="w-full min-w-max text-left text-sm">
            <thead className="bg-neutral-100 text-xs font-semibold tracking-wide text-neutral-600 uppercase">
              <tr>
                {head.map((c, ci) => (
                  <th key={ci} scope="col" className="px-3 py-2">{inline(c, `th${k}-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rest.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci} className="px-3 py-2 align-top">
                      {c === 'ya' || c === 'yes' ? <span className="badge-green">{c}</span> : c === 'tidak' || c === 'no' ? <span className="badge-gray">{c}</span> : inline(c, `td${k}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const ul = /^-\s+/.test(line);
    const ol = /^\d+\.\s+/.test(line);
    if (ul || ol) {
      const re = ul ? /^-\s+/ : /^\d+\.\s+/;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) items.push(lines[i++].replace(re, ''));
      const lk = k;
      const lis = items.map((t, ii) => (
        <li key={ii} className="pl-1">{inline(t, `li${lk}-${ii}`)}</li>
      ));
      current.push(
        ul ? (
          <ul key={key()} className="my-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-neutral-700 marker:text-brand-600">{lis}</ul>
        ) : (
          <ol key={key()} className="my-3 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-neutral-700 marker:font-semibold marker:text-brand-700">{lis}</ol>
        ),
      );
      continue;
    }
    // paragraph
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s|```|>|\||-\s|\d+\.\s)/.test(lines[i])
    ) {
      buf.push(lines[i++]);
    }
    if (buf.length === 0) {
      i++;
      continue;
    }
    current.push(
      <p key={key()} className="my-3 text-sm leading-relaxed text-neutral-700">
        {inline(buf.join(' '), `p${k}`)}
      </p>,
    );
  }
  return { title, intro, sections };
}

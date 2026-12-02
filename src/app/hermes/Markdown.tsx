'use client';
import { IconCheck, IconCopy, cn } from '@/components/ui';

// Tiny, safe markdown renderer: builds React elements only (React escapes all
// text), never injects HTML. Supports fenced code (syntax highlight + copy),
// headings, ordered/unordered/task lists, blockquotes, tables, rules,
// paragraphs, and inline `code`, **bold**, *italic*, ~~strike~~,
// [links](https://...) and bare URLs.
//
// Loop safety: inline() uses a FRESH RegExp per call (it recurses — a shared
// /g regex once had its lastIndex reset by the inner call and froze the tab),
// and both the inline and the block loop are guarded so the index always
// advances.
import dynamic from 'next/dynamic';
import { memo, useState, type ReactNode } from 'react';
import { highlight } from './highlight';
import { GalleryProvider } from './Lightbox';
import { MediaRef } from './MediaView';
import { BLOCK_KINDS, RichMedia } from './RichMedia';
import { artifactKind, extractArtifacts, mediaKind, type ArtifactKind } from './media';
import { ht } from './i18n-helper';

// KaTeX and Mermaid are heavy: load them only when a message actually uses them.
const MathLazy = dynamic(() => import('./MathBlock'), { ssr: false, loading: () => <span className="text-xs text-neutral-400">…</span> });
const MermaidLazy = dynamic(() => import('./MermaidBlock'), { ssr: false, loading: () => <p className="my-3 text-xs text-neutral-400">{ht('hermes.md.diagram_loading')}</p> });

/** Block-level previews (PDF / CSV / text) for the files a paragraph or list mentions. */
function blockMedia(text: string, keyBase: string): ReactNode[] {
  if (!/\.(pdf|csv|txt|md|markdown)\b/i.test(text)) return [];
  return extractArtifacts(text, 6)
    .filter((a) => BLOCK_KINDS.has(a.kind))
    .map((a, i) => <RichMedia key={`${keyBase}-bm${i}`} src={a.url} kind={a.kind} name={a.name} />);
}

/** $$ … $$ display math: one line, or opened and closed on later lines (must be closed). */
function readMathBlock(lines: string[], i: number): { tex: string; next: number } | null {
  const first = (lines[i] ?? '').trim();
  if (!first.startsWith('$$')) return null;
  const rest = first.slice(2);
  if (rest.length > 2 && rest.endsWith('$$')) return { tex: rest.slice(0, -2).trim(), next: i + 1 };
  const parts = [rest];
  for (let j = i + 1; j < lines.length && j <= i + 200; j++) {
    const l = (lines[j] ?? '').trim();
    if (l.endsWith('$$')) {
      parts.push(l.slice(0, -2));
      return { tex: parts.join('\n').trim(), next: j + 1 };
    }
    parts.push(lines[j] ?? '');
  }
  return null;
}

function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const INLINE_SRC =
  /(`[^`\n]+`)|(\*\*(?:[^*\n]|\*(?!\*))+\*\*)|(__[^_\n]+__)|(~~[^~\n]+~~)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])|(!\[[^\]\n]*\]\([^)\s]+\))|(MEDIA:\s*(?:`[^`\n]+`|"[^"\n]+"|(?:[A-Za-z]:[\\/]|\/|~[\\/])[^\s"'`<>|]+))|(\$\$[^$\n]+\$\$|\$(?!\s)[^$\n]*?[^\s$\\]\$(?!\d))/
    .source;

const MAX_INLINE_DEPTH = 6;

function inline(text: string, keyBase: string, depth = 0): ReactNode[] {
  if (depth > MAX_INLINE_DEPTH) return [text];
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  // Fresh RegExp per call — never hoist this to module scope.
  const re = new RegExp(INLINE_SRC, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0].length === 0) {
      re.lastIndex = m.index + 1;
      continue;
    }
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${keyBase}-${i++}`;
    if (m[1]) {
      out.push(
        <code key={k} className="rounded-md bg-hover px-1.5 py-0.5 font-mono text-[0.85em] text-fg">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (m[2] || m[3]) {
      out.push(<strong key={k}>{inline(tok.slice(2, -2), k, depth + 1)}</strong>);
    } else if (m[4]) {
      out.push(<del key={k}>{inline(tok.slice(2, -2), k, depth + 1)}</del>);
    } else if (m[5]) {
      out.push(<em key={k}>{inline(tok.slice(1, -1), k, depth + 1)}</em>);
    } else if (m[6]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      const href = lm ? safeHref(lm[2] ?? '') : null;
      if (lm && href) {
        out.push(
          <a key={k} href={href} target="_blank" rel="noopener noreferrer nofollow" className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800">
            {lm[1]}
          </a>,
        );
        if (/^https:/i.test(href) && mediaKind(href)) out.push(<MediaRef key={`${k}-m`} refStr={href} />);
      } else {
        out.push(tok);
      }
    } else if (m[8]) {
      // ![alt](src) — data:image, https or a Hermes media path
      const im = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(tok);
      const src = im?.[2] ?? '';
      // https images without an extension (CDN URLs) are still images here
      const kind: ArtifactKind | null = artifactKind(src) ?? (/^https:\/\//i.test(src) ? 'image' : null);
      if (im && kind && !BLOCK_KINDS.has(kind)) out.push(<MediaRef key={k} refStr={src} kind={kind} alt={im[1] || 'gambar'} />);
      else if (im && kind) {
        out.push(
          <a key={k} href={safeHref(src) ?? '#'} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-700 underline">
            {im[1] || src}
          </a>,
        );
      } else out.push(tok);
    } else if (m[9]) {
      // MEDIA:<path> — Hermes' attachment convention (images, TTS audio)
      let ref = tok.replace(/^MEDIA:\s*/, '').replace(/^[`"']|[`"']$/g, '');
      const trail = /[.,;:!?)\]]+$/.exec(ref)?.[0] ?? '';
      if (trail) ref = ref.slice(0, -trail.length);
      if (mediaKind(ref)) {
        out.push(<MediaRef key={k} refStr={ref} />);
        if (trail) out.push(trail);
      } else out.push(tok);
    } else if (m[10]) {
      out.push(<MathLazy key={k} tex={tok.startsWith('$$') ? tok.slice(2, -2) : tok.slice(1, -1)} />);
    } else if (m[7]) {
      const href = safeHref(tok);
      const bareKind = /^https:\/\//i.test(tok) ? mediaKind(tok) : null;
      if (bareKind) out.push(<MediaRef key={k} refStr={tok} kind={bareKind} />);
      else
      out.push(
        href ? (
          <a key={k} href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-brand-700 underline underline-offset-2 hover:text-brand-800">
            {tok}
          </a>
        ) : (
          tok
        ),
      );
    }
    last = m.index + tok.length;
    // lastIndex is owned by this call's private regex; make sure it moved.
    if (re.lastIndex <= m.index) re.lastIndex = m.index + 1;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function inlineLines(lines: string[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((l, idx) => {
    if (idx > 0) out.push(<br key={`${keyBase}-br${idx}`} />);
    out.push(...inline(l, `${keyBase}-l${idx}`));
  });
  return out;
}

export function CopyButton({ text, label = ht('hermes.md.copy'), className = '', iconOnly = false }: { text: string; label?: string; className?: string; iconOnly?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };
  return (
    <button type="button" onClick={copy} className={cn('inline-flex items-center gap-1.5', className)} aria-label={copied ? ht('hermes.md.copied') : label} title={label}>
      {copied ? <IconCheck size={14} className="text-ok" /> : <IconCopy size={14} />}
      <span className={iconOnly ? 'sr-only' : undefined}>{copied ? ht('hermes.md.copied') : label}</span>
    </button>
  );
}

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [wrap, setWrap] = useState(false);
  return (
    <div className="group/code my-3 overflow-hidden rounded-lg bg-ink-950 text-neutral-100 shadow-[0_0_0_1px_rgb(10_10_10/0.9)]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-1 text-[11px] text-neutral-400">
        <span className="font-mono">{lang || 'kode'}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="ui-press rounded-md px-2 py-1 font-medium text-neutral-400 hover:bg-white/10 hover:text-white [@media(pointer:coarse)]:py-2.5"
            onClick={() => setWrap((w) => !w)}
            aria-pressed={wrap}
          >
            {wrap ? ht('hermes.md.nowrap') : 'Wrap'}
          </button>
          <CopyButton text={code} label={ht('hermes.md.copy_code')} className="ui-press rounded-md px-2 py-1 font-medium text-neutral-300 hover:bg-white/10 hover:text-white [@media(pointer:coarse)]:py-2.5" />
        </div>
      </div>
      <pre className={`max-h-[28rem] overflow-auto p-3 font-mono text-[12.5px] leading-relaxed ${wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}`}>
        <code>{highlight(code, lang)}</code>
      </pre>
    </div>
  );
}

const SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(r: string): string[] {
  return r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function MarkdownImpl({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  const isSpecial = (l: string) =>
    /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*([-*+]|\d+[.)])\s+/.test(l) || /^\s*>/.test(l) || /^\s*\|/.test(l) || /^\s*(---+|\*\*\*+|___+)\s*$/.test(l);

  let guard = 0;
  while (i < lines.length) {
    if (++guard > lines.length * 4 + 100) break; // absolute safety net
    const start = i;
    const line = lines[i] ?? '';
    const key = `b${b++}`;
    const fence = /^\s*```\s*([\w+#.-]*)/.exec(line);
    const mathBlock = !fence && /^\s*\$\$/.test(line) ? readMathBlock(lines, i) : null;
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? '')) code.push(lines[i++] ?? '');
      const closed = i < lines.length; // false while a fence is still streaming in
      i++; // closing fence (or EOF while streaming)
      const lang = (fence[1] ?? '').toLowerCase();
      if (closed && (lang === 'math' || lang === 'latex' || lang === 'katex')) blocks.push(<MathLazy key={key} tex={code.join('\n')} display />);
      else if (closed && lang === 'mermaid') blocks.push(<MermaidLazy key={key} code={code.join('\n')} />);
      else blocks.push(<CodeBlock key={key} code={code.join('\n')} lang={fence[1]} />);
    } else if (!line.trim()) {
      i++;
    } else if (mathBlock) {
      blocks.push(<MathLazy key={key} tex={mathBlock.tex} display />);
      i = mathBlock.next;
    } else if (/^(#{1,6})\s+/.test(line)) {
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      const level = (h?.[1] ?? '#').length;
      const cls =
        level === 1 ? 'mt-6 mb-2 text-xl font-semibold tracking-tight text-balance' : level === 2 ? 'mt-5 mb-1.5 text-[1.0625rem] font-semibold tracking-tight text-balance' : 'mt-4 mb-1 text-[0.938rem] font-semibold';
      blocks.push(
        <p key={key} className={cls} role="heading" aria-level={level}>
          {inline(h?.[2] ?? '', key)}
        </p>,
      );
      i++;
    } else if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={key} className="my-5 border-line" />);
      i++;
    } else if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) q.push((lines[i++] ?? '').replace(/^\s*>\s?/, ''));
      blocks.push(
        <blockquote key={key} className="my-3 border-l-2 border-line-strong py-0.5 pl-4 text-fg-muted">
          {inlineLines(q, key)}
        </blockquote>,
      );
    } else if (/^\s*\|/.test(line)) {
      const t: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i] ?? '')) t.push(lines[i++] ?? '');
      const hasHeader = t.length > 1 && SEP_RE.test(t[1] ?? '');
      const rows = t.filter((r) => !SEP_RE.test(r)).map(splitRow);
      const head = hasHeader ? rows[0] : undefined;
      const body = hasHeader ? rows.slice(1) : rows;
      blocks.push(
        <div key={key} className="my-3 overflow-x-auto rounded-lg border border-line">
          <table className="min-w-full border-collapse text-xs">
            {head && (
              <thead className="bg-sunken">
                <tr>
                  {head.map((c, ci) => (
                    <th key={ci} scope="col" className="border-b border-line px-3 py-2 text-left font-medium text-fg-muted">
                      {inline(c, `${key}-h-${ci}`)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri} className="even:bg-sunken/60">
                  {r.map((c, ci) => (
                    <td key={ci} className="border-t border-line px-3 py-1.5 align-top">
                      {inline(c, `${key}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const li = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
      const ordered = /\d/.test(li?.[1] ?? '');
      const startNum = ordered ? Number.parseInt(li?.[1] ?? '1', 10) || 1 : undefined;
      const items: { lines: string[]; task?: boolean; done?: boolean; indent: number }[] = [];
      while (i < lines.length) {
        const l = lines[i] ?? '';
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
        if (m) {
          let body = m[3] ?? '';
          const task = /^\[( |x|X)\]\s+/.exec(body);
          if (task) body = body.slice(task[0].length);
          items.push({ lines: [body], task: !!task, done: task ? task[1] !== ' ' : undefined, indent: Math.min(3, Math.floor((m[1] ?? '').length / 2)) });
          i++;
        } else if (l.trim() && /^\s{2,}/.test(l) && items.length) {
          items[items.length - 1]?.lines.push(l.trim());
          i++;
        } else break;
      }
      const ListTag = ordered ? 'ol' : 'ul';
      blocks.push(
        <ListTag key={key} start={startNum} className={`my-2 space-y-1 pl-5 ${ordered ? 'list-decimal' : 'list-disc'} marker:text-fg-subtle`}>
          {items.map((it, ii) => (
            <li key={ii} className={it.task ? 'list-none -ml-5' : ''} style={it.indent ? { marginLeft: `${it.indent * 1.1}rem` } : undefined}>
              {it.task && (
                <span aria-hidden="true" className={`mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded border align-[-2px] text-[10px] ${it.done ? 'border-brand-600 bg-brand-600 text-white' : 'border-neutral-300'}`}>
                  {it.done ? <IconCheck size={11} strokeWidth={3} /> : null}
                </span>
              )}
              {it.task && <span className="sr-only">{it.done ? ht('hermes.md.task_done') : ht('hermes.md.task_todo')}</span>}
              {inlineLines(it.lines, `${key}-${ii}`)}
            </li>
          ))}
        </ListTag>,
        ...blockMedia(items.map((it) => it.lines.join(' ')).join('\n'), key),
      );
    } else {
      const para: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim() && !isSpecial(lines[i] ?? '')) para.push(lines[i++] ?? '');
      if (para.length === 0) {
        para.push(line);
        i++;
      }
      blocks.push(
        <p key={key} className="my-2.5 leading-[1.7] text-pretty">
          {inlineLines(para, key)}
        </p>,
        ...blockMedia(para.join('\n'), key),
      );
    }
    if (i <= start) i = start + 1; // every branch must consume at least one line
  }
  return (
    <GalleryProvider>
      <div className="min-w-0 break-words text-[0.938rem] leading-relaxed text-fg">{blocks}</div>
    </GalleryProvider>
  );
}

const Markdown = memo(MarkdownImpl);
export default Markdown;

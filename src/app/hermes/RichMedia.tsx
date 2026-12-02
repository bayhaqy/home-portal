'use client';
import { IconChevronRight } from '@/components/ui';

// One component to show every kind of media / file inline, always with the
// same "Buka" + "Unduh" buttons. Remote https sources are transparently routed
// through /api/hermes/proxy by mediaUrl(); local Hermes files through
// /api/hermes/media. Inline kinds (image, audio, video) only use <span> so they
// can sit inside a markdown paragraph; pdf / csv / text are block-level.
import { useEffect, useRef, useState } from 'react';
import { useLightbox } from './Lightbox';
import { artifactKind, fileName, mediaUrl, type ArtifactKind } from './media';
import { ht } from './i18n-helper';

export interface RichMediaProps {
  /** https URL, local Hermes path, data:image or an existing /api/hermes/(media|proxy) URL */
  src: string;
  kind?: ArtifactKind;
  name?: string;
  alt?: string;
  /** smaller thumbnail (tool-result galleries) */
  compact?: boolean;
}

const OPEN = 'btn-outline btn-sm';

function Actions({ open, download, name, noOpen }: { open: string; download: string; name: string; noOpen?: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {!noOpen && (
        <a href={open} target="_blank" rel="noopener noreferrer" className={OPEN}>
          {ht('hermes.rm.open')}
        </a>
      )}
      <a href={download} download={name} className={OPEN}>
        {ht('hermes.rm.dl')}
      </a>
    </span>
  );
}

function Unavailable({ name, href }: { name: string; href?: string }) {
  return (
    <span className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-neutral-200 px-2 text-[11px] text-neutral-500">
      {ht('hermes.rm.unavailable')}
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="font-semibold text-brand-700 underline">
          {name}
        </a>
      ) : (
        <span className="font-mono">{name}</span>
      )}
    </span>
  );
}

function ImageView({ src, name, alt, compact }: { src: string; name: string; alt: string; compact?: boolean }) {
  const [broken, setBroken] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const url = mediaUrl(src);
  const download = mediaUrl(src, { download: true });
  const { open, node } = useLightbox({ src: url, download, alt, name }, ref);
  if (!url) return <Unavailable name={name} />;
  if (broken) return <Unavailable name={name} href={url.startsWith('data:') ? undefined : url} />;
  return (
    <span ref={ref} className={`inline-flex max-w-full flex-col gap-1 align-top ${compact ? '' : 'my-1'}`}>
      <button type="button" onClick={open} aria-label={ht('hermes.rm.zoom', { alt })} className="cursor-zoom-in rounded-lg text-left focus-visible:outline-2 focus-visible:outline-brand-600">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className={`rounded-lg border border-neutral-200 bg-neutral-50 object-contain ${compact ? 'h-28 max-w-[14rem]' : 'max-h-[28rem] w-auto max-w-full'}`}
        />
      </button>
      <Actions open={url} download={download} name={name} noOpen={url.startsWith('data:')} />
      {node}
    </span>
  );
}

function AudioView({ src, name }: { src: string; name: string }) {
  const url = mediaUrl(src);
  if (!url || url.startsWith('data:')) return <Unavailable name={name} />;
  return (
    <span className="my-1 flex w-full flex-wrap items-center gap-2">
      <audio controls preload="metadata" src={url} className="h-10 max-w-full min-w-0 flex-1" aria-label={ht('hermes.rm.audio', { name })}>
        <a href={url}>{ht('hermes.rm.play')}</a>
      </audio>
      <Actions open={url} download={mediaUrl(src, { download: true })} name={name} />
    </span>
  );
}

function VideoView({ src, name }: { src: string; name: string }) {
  const url = mediaUrl(src);
  if (!url || url.startsWith('data:')) return <Unavailable name={name} />;
  return (
    <span className="my-1 flex max-w-full flex-col gap-1">
      <video controls preload="metadata" playsInline src={url} className="max-h-96 max-w-full rounded-lg border border-neutral-200 bg-black" aria-label={name} />
      <Actions open={url} download={mediaUrl(src, { download: true })} name={name} />
    </span>
  );
}

function useWideScreen(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px) and (pointer: fine)');
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

export function PdfView({ src, name }: { src: string; name: string }) {
  const url = mediaUrl(src);
  const wide = useWideScreen();
  if (!url || url.startsWith('data:')) return <Unavailable name={name} />;
  const download = mediaUrl(src, { download: true });
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-neutral-200">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-50 px-3 py-2">
        <span className="min-w-0 truncate text-xs font-semibold" title={name}>
          PDF · {name}
        </span>
        <Actions open={url} download={download} name={name} />
      </div>
      {wide ? (
        <iframe title={`PDF ${name}`} src={url} loading="lazy" className="block h-[min(70vh,40rem)] w-full bg-neutral-100" />
      ) : (
        <p className="px-3 py-3 text-xs text-neutral-500">{ht('hermes.rm.pdf_small')}</p>
      )}
    </div>
  );
}

/** Simple, robust CSV parser: quotes, "" escapes, CRLF, auto delimiter. Stops after maxRows. */
export function parseCsv(text: string, maxRows = 51): { rows: string[][]; truncated: boolean } {
  const first = text.slice(0, text.search(/\r?\n|$/));
  const count = (c: string) => first.split(c).length - 1;
  const delim = ([',', ';', '\t'] as const).reduce((best, c) => (count(c) > count(best) ? c : best), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  let i = 0;
  let truncated = false;
  const push = () => {
    row.push(cell);
    cell = '';
  };
  for (; i < text.length; i++) {
    const ch = text[i] as string;
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') q = true;
    else if (ch === delim) push();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      push();
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      if (rows.length >= maxRows) {
        truncated = i < text.length - 1 && text.slice(i + 1).trim() !== '';
        return { rows, truncated };
      }
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    push();
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return { rows, truncated };
}

function useRemoteText(url: string, enabled: boolean, max = 2_000_000) {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  useEffect(() => {
    if (!enabled || !url) return;
    const ac = new AbortController();
    (async () => {
      try {
        const r = await fetch(url, { signal: ac.signal, credentials: 'same-origin' });
        if (!r.ok) throw new Error(String(r.status));
        const t = await r.text();
        setState({ text: t.length > max ? t.slice(0, max) : t });
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setState({ error: ht('hermes.rm.load_fail') });
      }
    })();
    return () => ac.abort();
  }, [url, enabled, max]);
  return state;
}

export function CsvView({ src, name }: { src: string; name: string }) {
  const url = mediaUrl(src);
  const { text, error } = useRemoteText(url, !!url && !url.startsWith('data:'));
  if (!url) return <Unavailable name={name} />;
  const parsed = text !== undefined ? parseCsv(text) : null;
  const head = parsed?.rows[0];
  const body = parsed?.rows.slice(1) ?? [];
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-neutral-200">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-50 px-3 py-2">
        <span className="min-w-0 truncate text-xs font-semibold" title={name}>
          CSV · {name}
        </span>
        <Actions open={url} download={mediaUrl(src, { download: true })} name={name} />
      </div>
      {error && <p className="px-3 py-2 text-xs text-neutral-500">{error}</p>}
      {!parsed && !error && <p className="px-3 py-2 text-xs text-neutral-500">{ht('hermes.rm.loading')}</p>}
      {parsed && head && (
        <div className="max-h-80 overflow-auto">
          <table className="min-w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-neutral-50">
              <tr>
                {head.map((c, ci) => (
                  <th key={ci} scope="col" className="border-b border-neutral-200 px-3 py-1.5 text-left font-semibold whitespace-nowrap">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri} className="even:bg-neutral-50/60">
                  {r.map((c, ci) => (
                    <td key={ci} className="max-w-[16rem] truncate border-t border-neutral-100 px-3 py-1 align-top" title={c}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {parsed && !head && <p className="px-3 py-2 text-xs text-neutral-500">{ht('hermes.rm.empty')}</p>}
      {parsed?.truncated && <p className="border-t border-neutral-100 px-3 py-1.5 text-[11px] text-neutral-500">{ht('hermes.rm.first50')}</p>}
    </div>
  );
}

export function TextView({ src, name }: { src: string; name: string }) {
  const url = mediaUrl(src);
  const [openState, setOpen] = useState(false);
  const { text, error } = useRemoteText(url, openState && !!url);
  if (!url) return <Unavailable name={name} />;
  const MAX = 20_000;
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-neutral-200">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-neutral-50 px-3 py-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={openState} className="min-w-0 truncate text-left text-xs font-semibold" title={name}>
          <IconChevronRight size={13} className={`mr-1 inline transition-transform ${openState ? 'rotate-90' : ''}`} />Teks · {name}
        </button>
        <Actions open={url} download={mediaUrl(src, { download: true })} name={name} />
      </div>
      {openState && (
        <div className="max-h-80 overflow-auto bg-white p-3">
          {error && <p className="text-xs text-neutral-500">{error}</p>}
          {text === undefined && !error && <p className="text-xs text-neutral-500">{ht('hermes.rm.loading')}</p>}
          {text !== undefined && (
            <>
              <pre className="font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap">{text.slice(0, MAX)}</pre>
              {text.length > MAX && <p className="mt-2 text-[11px] text-neutral-500">{ht('hermes.rm.cut')}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Documents (docx, xlsx, pptx, zip, json ...): a card with a download button (the browser never opens them). */
export function FileView({ src, name }: { src: string; name: string }) {
  const download = mediaUrl(src, { download: true });
  if (!download || download.startsWith('data:')) return <Unavailable name={name} />;
  return (
    <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
      <span className="min-w-0 truncate text-xs font-semibold" title={name}>
        {name}
      </span>
      <Actions open={download} download={download} name={name} noOpen />
    </div>
  );
}

/** Any media / file: renders it inline with Buka + Unduh. */
export function RichMedia({ src, kind, name, alt, compact }: RichMediaProps) {
  const k = kind ?? artifactKind(src) ?? 'file';
  const n = name || fileName(src);
  switch (k) {
    case 'image':
      return <ImageView src={src} name={n} alt={alt || n} compact={compact} />;
    case 'audio':
      return <AudioView src={src} name={n} />;
    case 'video':
      return <VideoView src={src} name={n} />;
    case 'pdf':
      return <PdfView src={src} name={n} />;
    case 'csv':
      return <CsvView src={src} name={n} />;
    case 'text':
      return <TextView src={src} name={n} />;
    default:
      return <FileView src={src} name={n} />;
  }
}

/** Kinds that must not be rendered inside a <p> (block-level previews). */
export const BLOCK_KINDS: ReadonlySet<ArtifactKind> = new Set(['pdf', 'csv', 'text']);

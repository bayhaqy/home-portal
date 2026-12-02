'use client';
import { IconChevronRight, IconLock } from '@/components/ui';

// Tool-renderer registry for the Hermes chat. Each Hermes tool (or family) gets
// a summary line for the card header, a detail body, and — for things the user
// should see without expanding (generated images, audio, todo list, clarify,
// "credential needed") — an always-visible inline view. Unknown tools fall
// back to the generic args/result view.
//
// Results arrive (a) from the transcript (role 'tool' rows) and (b) live, from
// run.completed.messages (merged in HermesClient). Everything tolerates
// truncated/non-JSON results.
import { useState, type ComponentType, type ReactNode } from 'react';
import Markdown, { CodeBlock, CopyButton } from './Markdown';
import { highlight } from './highlight';
import { useChatActions } from './actions';
import { credNeedFromTool, hostOfOrigin, type CredNeed } from './credentials';
import { asObj, prettyMaybeJson, toolFamily, tryJson, type ToolFamily, type ToolItem } from './lib';
import { extractMediaRefs, fileName, mediaFromJson, mediaKind } from './media';
import { AudioPlayer, MediaThumb } from './MediaView';
import { ht } from './i18n-helper';

// ---------------------------------------------------------------- types

export interface ToolCtx {
  item: ToolItem;
  args: Record<string, unknown> | null;
  res: unknown;
  resObj: Record<string, unknown> | null;
  text: string;
  /** last URL the browser visited in this turn (for browser_vault) */
  ctxUrl: string | null;
}

export interface ToolRenderer {
  label: string;
  summary?: (c: ToolCtx) => string;
  Body?: ComponentType<ToolCtx>;
  /** Shown even when the card/group is collapsed. `when` decides if there is anything to show. */
  inline?: { when: (c: ToolCtx) => boolean; View: ComponentType<ToolCtx> };
}

export function makeCtx(item: ToolItem, ctxUrl: string | null = null): ToolCtx {
  const res = tryJson(item.result);
  return { item, args: asObj(tryJson(item.args)), res, resObj: asObj(res), text: item.result ?? '', ctxUrl };
}

// ---------------------------------------------------------------- small helpers

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const firstLine = (s: string, max = 90) => {
  const l = s.trim().split('\n')[0] ?? '';
  return l.length > max ? `${l.slice(0, max - 1)}…` : l;
};

function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function errorOf(c: ToolCtx): string {
  const e = c.resObj?.error;
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return (e as { message: string }).message;
  if (c.item.status === 'failed' && !c.resObj && c.text) return c.text.slice(0, 600);
  return '';
}

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold text-neutral-500">
        <span>{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

function Collapsible({ label, children, defaultOpen = false }: { label: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button
        type="button"
        className="inline-flex min-h-8 items-center gap-1 rounded-lg px-1 text-[11px] font-semibold text-neutral-500 hover:text-ink-950"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevronRight size={13} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        {label}
      </button>
      {open && <div className="mt-1">{children}</div>}
    </div>
  );
}

export function PathChip({ path, line }: { path: string; line?: number | string }) {
  const name = fileName(path);
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 font-mono text-[11px] text-ink-950" title={path}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3 w-3 shrink-0 text-neutral-400" aria-hidden="true">
        <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
        <path d="M14 3v5h5" />
      </svg>
      <span className="truncate">
        {path.length > 70 ? `…${path.slice(-68)}` : path}
        {line !== undefined && line !== '' ? <span className="text-brand-700">:{line}</span> : null}
      </span>
      <span className="sr-only">{name}</span>
    </span>
  );
}

function ErrorBox({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="rounded-lg border border-brand-200 bg-brand-50 px-2 py-1.5 text-[12px] whitespace-pre-wrap break-words text-brand-800" role="note">
      {text.slice(0, 1500)}
    </div>
  );
}

function Pre({ text, max = 'max-h-64' }: { text: string; max?: string }) {
  return <pre className={`${max} overflow-auto rounded-lg bg-neutral-50 p-2 font-mono text-[11px] whitespace-pre-wrap break-all`}>{text}</pre>;
}

function langOf(path: string): string {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(path)?.[1] ?? '').toLowerCase();
  const map: Record<string, string> = { ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', py: 'python', ps1: 'powershell', sh: 'bash', json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml', css: 'css', html: 'html', sql: 'sql', go: 'go', rs: 'rust' };
  return map[ext] ?? ext;
}

// ---------------------------------------------------------------- terminal

export function TerminalOutput({ text, exitCode }: { text: string; exitCode?: number | null }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const long = lines.length > 30 || text.length > 4000;
  const [all, setAll] = useState(false);
  const shown = long && !all ? `${lines.slice(0, 30).join('\n').slice(0, 4000)}\n…` : text;
  return (
    <div className="overflow-hidden rounded-lg border border-ink-800 bg-ink-950 text-neutral-100">
      <div className="flex items-center gap-2 border-b border-ink-800 px-2 py-1 text-[11px] text-neutral-400">
        <span className="font-mono">output</span>
        {typeof exitCode === 'number' && (
          <span className={`rounded px-1.5 py-0.5 font-mono font-semibold ${exitCode === 0 ? 'bg-emerald-900/60 text-emerald-300' : 'bg-brand-900/70 text-brand-200'}`}>
            exit {exitCode}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {long && (
            <button type="button" className="rounded px-1.5 py-0.5 font-semibold hover:bg-ink-800 hover:text-white" onClick={() => setAll((a) => !a)} aria-expanded={all}>
              {all ? ht('hermes.tr.collapse') : ht('hermes.tr.all_lines', { n: lines.length })}
            </button>
          )}
          <CopyButton text={text} className="rounded px-1.5 py-0.5 font-semibold hover:bg-ink-800 hover:text-white" />
        </span>
      </div>
      <pre className="max-h-96 overflow-auto p-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all">{shown || <span className="text-neutral-500">{ht('hermes.tr.no_output')}</span>}</pre>
    </div>
  );
}

// ---------------------------------------------------------------- diff

type DiffLine = { t: '+' | '-' | ' ' | '@' | 'h'; s: string };

function lineDiff(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n * m > 200_000) return [...a.map((s) => ({ t: '-' as const, s })), ...b.map((s) => ({ t: '+' as const, s }))];
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i] as Int32Array;
    const below = dp[i + 1] as Int32Array;
    for (let j = m - 1; j >= 0; j--) row[j] = a[i] === b[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: ' ', s: a[i] ?? '' });
      i++;
      j++;
    } else if (((dp[i + 1] as Int32Array)[j] ?? 0) >= ((dp[i] as Int32Array)[j + 1] ?? 0)) out.push({ t: '-', s: a[i++] ?? '' });
    else out.push({ t: '+', s: b[j++] ?? '' });
  }
  while (i < n) out.push({ t: '-', s: a[i++] ?? '' });
  while (j < m) out.push({ t: '+', s: b[j++] ?? '' });
  return out;
}

function parseUnified(text: string): DiffLine[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l): DiffLine => {
      if (/^(\+\+\+|---|\*\*\*|diff |index )/.test(l)) return { t: 'h', s: l };
      if (l.startsWith('@@')) return { t: '@', s: l };
      if (l.startsWith('+')) return { t: '+', s: l.slice(1) };
      if (l.startsWith('-')) return { t: '-', s: l.slice(1) };
      return { t: ' ', s: l.startsWith(' ') ? l.slice(1) : l };
    });
}

export function DiffView({ lines, title }: { lines: DiffLine[]; title?: string }) {
  const add = lines.filter((l) => l.t === '+').length;
  const del = lines.filter((l) => l.t === '-').length;
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, 200);
  return (
    <div className="overflow-hidden rounded-lg border border-neutral-200">
      <div className="flex items-center gap-2 border-b border-neutral-200 bg-neutral-50 px-2 py-1 text-[11px]">
        <span className="font-semibold text-neutral-600">{title ?? 'Perubahan'}</span>
        <span className="font-mono font-semibold text-emerald-700">+{add}</span>
        <span className="font-mono font-semibold text-brand-700">−{del}</span>
        {lines.length > 200 && (
          <button type="button" className="ml-auto rounded px-1.5 font-semibold text-neutral-500 hover:bg-neutral-200" onClick={() => setAll((a) => !a)}>
            {all ? ht('hermes.tr.collapse') : ht('hermes.tr.all_lines', { n: lines.length })}
          </button>
        )}
      </div>
      <div className="max-h-96 overflow-auto bg-white font-mono text-[11.5px] leading-[1.45]" role="table" aria-label="Diff">
        {shown.map((l, i) => (
          <div
            key={i}
            role="row"
            className={`flex whitespace-pre-wrap break-all ${
              l.t === '+' ? 'bg-emerald-50 text-emerald-900' : l.t === '-' ? 'bg-brand-50 text-brand-900' : l.t === '@' ? 'bg-sky-50 text-sky-800' : l.t === 'h' ? 'bg-neutral-100 font-semibold text-neutral-600' : 'text-neutral-700'
            }`}
          >
            <span className="w-5 shrink-0 text-center select-none opacity-70" aria-label={l.t === '+' ? ht('hermes.tr.added') : l.t === '-' ? ht('hermes.tr.removed') : undefined}>
              {l.t === '+' || l.t === '-' ? l.t : ''}
            </span>
            <span className="min-w-0 flex-1 pr-2">{l.s || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- media

function allMedia(c: ToolCtx): string[] {
  const out: string[] = [...(c.item.images ?? [])];
  for (const r of mediaFromJson(c.res)) if (!out.includes(r)) out.push(r);
  if (!c.resObj) for (const r of extractMediaRefs(c.text)) if (!out.includes(r)) out.push(r);
  return out.slice(0, 8);
}

function Thumbs({ refs, alt }: { refs: string[]; alt: string }) {
  const imgs = refs.filter((r) => mediaKind(r) === 'image');
  if (!imgs.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {imgs.map((r, i) => (
        <MediaThumb key={`${i}-${r.slice(0, 60)}`} refStr={r} alt={`${alt} ${i + 1}`} />
      ))}
    </div>
  );
}

function PanelButton({ mode }: { mode: 'cdp' | 'screen' }) {
  const { openPanel } = useChatActions();
  return (
    <button type="button" className="btn-outline btn-sm" onClick={() => openPanel(mode)}>
      {mode === 'cdp' ? ht('hermes.tr.view_panel') : ht('hermes.tr.open_screen')}
    </button>
  );
}

// ---------------------------------------------------------------- generic

function KV({ rows }: { rows: [string, ReactNode][] }) {
  const r = rows.filter(([, v]) => v !== '' && v !== null && v !== undefined);
  if (!r.length) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
      {r.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-neutral-500">{k}</dt>
          <dd className="min-w-0 font-mono break-all text-ink-950">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RawDetails({ c, defaultOpen = false }: { c: ToolCtx; defaultOpen?: boolean }) {
  const { item } = c;
  if (!item.args && !item.result) return null;
  const inner = (
    <div className="space-y-2">
      {item.args && (
        <Section title={ht('hermes.tr.args')} right={<CopyButton text={item.args} className="rounded px-1.5 text-[11px] text-neutral-500 hover:bg-neutral-100" />}>
          <Pre text={prettyMaybeJson(item.args, 8000)} max="max-h-48" />
        </Section>
      )}
      {item.result && (
        <Section title={ht('hermes.tr.result')} right={<CopyButton text={item.result} className="rounded px-1.5 text-[11px] text-neutral-500 hover:bg-neutral-100" />}>
          <Pre text={prettyMaybeJson(item.result, 12000)} />
        </Section>
      )}
    </div>
  );
  return defaultOpen ? inner : <Collapsible label={ht('hermes.tr.raw')}>{inner}</Collapsible>;
}

function GenericBody(c: ToolCtx) {
  return (
    <div className="space-y-2">
      <Thumbs refs={allMedia(c)} alt={ht('hermes.tr.tool_img')} />
      <RawDetails c={c} defaultOpen />
    </div>
  );
}

// ---------------------------------------------------------------- web

interface LinkRow {
  title: string;
  url: string;
  snippet: string;
}

function findLinkRows(v: unknown, depth = 0): LinkRow[] {
  if (depth > 4 || !v) return [];
  if (Array.isArray(v)) {
    const rows = v
      .map((x) => asObj(x))
      .filter((o): o is Record<string, unknown> => !!o && typeof (o.url ?? o.link ?? o.href) === 'string')
      .map((o) => ({
        title: str(o.title) || str(o.name) || str(o.url ?? o.link ?? o.href),
        url: str(o.url ?? o.link ?? o.href),
        snippet: str(o.description) || str(o.snippet) || str(o.summary) || str(o.text),
      }));
    if (rows.length) return rows;
    for (const x of v) {
      const r = findLinkRows(x, depth + 1);
      if (r.length) return r;
    }
    return [];
  }
  const o = asObj(v);
  if (!o) return [];
  for (const k of ['web', 'results', 'data', 'items', 'organic', 'news']) {
    const r = findLinkRows(o[k], depth + 1);
    if (r.length) return r;
  }
  return [];
}

function hostOf(u: string): string {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return u;
  }
}

function WebSearchBody(c: ToolCtx) {
  const rows = findLinkRows(c.res).slice(0, 15);
  return (
    <div className="space-y-2">
      <ErrorBox text={errorOf(c)} />
      {rows.length > 0 ? (
        <ol className="space-y-2">
          {rows.map((r, i) => {
            const href = safeHref(r.url);
            return (
              <li key={i} className="rounded-lg border border-neutral-200 bg-white p-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-600">{hostOf(r.url)}</span>
                </div>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="mt-0.5 block text-[13px] font-semibold text-brand-700 underline-offset-2 hover:underline">
                    {r.title}
                  </a>
                ) : (
                  <span className="mt-0.5 block text-[13px] font-semibold">{r.title}</span>
                )}
                {r.snippet && <p className="mt-0.5 line-clamp-3 text-[12px] text-neutral-600">{r.snippet}</p>}
              </li>
            );
          })}
        </ol>
      ) : (
        !errorOf(c) && c.item.status !== 'running' && <p className="text-[12px] text-neutral-500">{c.item.result ? ht('hermes.tr.no_show') : ht('hermes.tr.no_result_yet')}</p>
      )}
      <RawDetails c={c} />
    </div>
  );
}

function WebExtractBody(c: ToolCtx) {
  const list = Array.isArray(c.resObj?.results) ? (c.resObj?.results as unknown[]) : Array.isArray(c.res) ? (c.res as unknown[]) : [];
  const urls = Array.isArray(c.args?.urls) ? (c.args?.urls as unknown[]).map(str).filter(Boolean) : str(c.args?.url) ? [str(c.args?.url)] : [];
  return (
    <div className="space-y-2">
      <ErrorBox text={errorOf(c)} />
      {list.length === 0 && urls.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {urls.map((u) => (
            <span key={u} className="badge-gray font-mono">
              {hostOf(u)}
            </span>
          ))}
        </div>
      )}
      {list.map((x, i) => {
        const o = asObj(x) ?? {};
        const url = str(o.url);
        const href = safeHref(url);
        const content = str(o.content) || str(o.raw_content) || str(o.text);
        return (
          <div key={i} className="rounded-lg border border-neutral-200 bg-white p-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-600">{hostOf(url)}</span>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 truncate text-[13px] font-semibold text-brand-700 hover:underline">
                  {str(o.title) || url}
                </a>
              ) : (
                <span className="text-[13px] font-semibold">{str(o.title) || url}</span>
              )}
            </div>
            {str(o.error) && <p className="mt-1 text-[12px] text-brand-700">{str(o.error)}</p>}
            {content && (
              <Collapsible label={ht('hermes.tr.extracted', { n: content.length.toLocaleString(ht('hermes.loc')) })}>
                <div className="max-h-80 overflow-auto rounded-lg bg-neutral-50 p-2 text-[12.5px]">
                  <Markdown text={content.slice(0, 20_000)} />
                </div>
              </Collapsible>
            )}
          </div>
        );
      })}
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- browser

function browserSummary(c: ToolCtx): string {
  const a = c.args ?? {};
  const n = c.item.name;
  if (n === 'browser_exec') return firstLine(str(a.code));
  if (n === 'browser_cdp') return str(a.method);
  if (n === 'browser_dialog') return [str(a.action), str(a.dialog_id)].filter(Boolean).join(' · ');
  return str(a.url) || str(a.selector) || str(a.ref) || str(a.element) || str(a.text) || str(a.action) || firstLine(c.item.args);
}

function BrowserBody(c: ToolCtx) {
  const a = c.args ?? {};
  const code = str(a.code);
  const resText = c.resObj ? '' : c.text;
  return (
    <div className="space-y-2">
      <ErrorBox text={errorOf(c)} />
      <KV
        rows={[
          ['Aksi', c.item.name.replace(/^browser_?/, '') || 'browser'],
          ['URL', str(a.url)],
          ['Selector', str(a.selector) || str(a.ref) || str(a.element)],
          ['Metode CDP', str(a.method)],
          ['Dialog', str(a.action) && c.item.name === 'browser_dialog' ? str(a.action) : ''],
          [ht('hermes.tr.session'), str(a.session)],
        ]}
      />
      {code && <CodeBlock code={code} lang="python" />}
      <Thumbs refs={allMedia(c)} alt="Screenshot browser" />
      {resText && (
        <Section title={ht('hermes.tr.result')}>
          <Pre text={resText.slice(0, 12000)} />
        </Section>
      )}
      <div className="flex flex-wrap gap-2">
        <PanelButton mode="cdp" />
      </div>
      <RawDetails c={c} />
    </div>
  );
}

function BrowserInline(c: ToolCtx) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Thumbs refs={allMedia(c)} alt="Screenshot browser" />
      <PanelButton mode="cdp" />
    </div>
  );
}

// ---------------------------------------------------------------- vault

export function CredentialNeedCard({ need, cardKey }: { need: CredNeed; cardKey: string }) {
  const { requestCredential, resolvedCreds, canAct } = useChatActions();
  const host = hostOfOrigin(need.origin);
  const done = resolvedCreds.has(cardKey);
  return (
    <div className={`rounded-xl border p-3 text-sm ${done ? 'border-emerald-200 bg-emerald-50' : 'border-brand-200 bg-brand-50/60'}`} role={done ? 'status' : 'note'}>
      <div className="flex flex-wrap items-center gap-2">
        <IconLock size={16} className={done ? 'text-ok' : 'text-accent'} />
        <span className="font-medium text-fg">{done ? ht('hermes.tr.cred_saved') : ht('hermes.tr.cred_needed', { forhost: host ? ht('hermes.tr.for_host', { host }) : '' })}</span>
      </div>
      {!done && <p className="mt-1 text-xs text-neutral-600">{need.reason} {ht('hermes.tr.cred_note')}</p>}
      {!done && canAct && (
        <button type="button" className="btn-primary btn-sm mt-2" onClick={() => requestCredential(need.origin, cardKey, need.name)}>
          {ht('hermes.tr.cred_save')}
        </button>
      )}
    </div>
  );
}

function vaultNeed(c: ToolCtx): CredNeed | null {
  return credNeedFromTool(c.item, c.ctxUrl);
}

function VaultBody(c: ToolCtx) {
  const a = c.args ?? {};
  const items = Array.isArray(c.resObj?.items) ? (c.resObj?.items as unknown[]) : [];
  const locked = Array.isArray(c.resObj?.locked) ? (c.resObj?.locked as unknown[]) : [];
  return (
    <div className="space-y-2">
      <KV
        rows={[
          ['Aksi', str(a.action)],
          ['Item', str(a.handle) || str(a.label)],
          ['Situs', str(c.resObj?.origin)],
          ['Terisi', typeof c.resObj?.filled_fields === 'number' ? `${String(c.resObj.filled_fields)} kolom` : ''],
        ]}
      />
      <ErrorBox text={errorOf(c)} />
      {items.length > 0 && (
        <ul className="space-y-1">
          {items.slice(0, 20).map((x, i) => {
            const o = asObj(x) ?? {};
            return (
              <li key={i} className="flex flex-wrap items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2 py-1 text-[12px]">
                <span className="font-semibold">{str(o.label) || str(o.handle)}</span>
                <span className="badge-gray">{str(o.kind) || 'login'}</span>
                {str(o.origin) && <span className="font-mono text-neutral-500">{hostOf(str(o.origin))}</span>}
                {str(o.backend) && <span className="text-neutral-400">· {str(o.backend)}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {locked.length > 0 && <p className="text-[12px] text-amber-800">{ht('hermes.tr.pw_locked', { names: locked.map((l) => str(asObj(l)?.display_name) || str(asObj(l)?.backend)).join(', ') })}</p>}
      <p className="text-[11px] text-neutral-500">{ht('hermes.tr.secret_hidden')}</p>
      <RawDetails c={c} />
    </div>
  );
}

function VaultInline(c: ToolCtx) {
  const need = vaultNeed(c);
  return need ? <CredentialNeedCard need={need} cardKey={c.item.key} /> : null;
}

// ---------------------------------------------------------------- computer use

function computerSummary(c: ToolCtx): string {
  const a = c.args ?? {};
  const act = str(a.action);
  const detail =
    act === 'type' ? `"${firstLine(str(a.text), 40)}"` : act === 'key' || act === 'hotkey' ? (Array.isArray(a.keys) ? (a.keys as unknown[]).map(str).join('+') : str(a.keys)) : Array.isArray(a.coordinate) ? `(${(a.coordinate as unknown[]).join(', ')})` : str(a.app) || (a.element !== undefined ? `elemen #${str(a.element)}` : '');
  return [act, detail].filter(Boolean).join(' ');
}

function ComputerBody(c: ToolCtx) {
  const a = c.args ?? {};
  const resText = c.resObj ? str(c.resObj.message) || str(c.resObj.summary) : c.text.slice(0, 3000);
  return (
    <div className="space-y-2">
      <ErrorBox text={errorOf(c)} />
      <KV
        rows={[
          ['Aksi', str(a.action)],
          ['Aplikasi', str(a.app)],
          ['Koordinat', Array.isArray(a.coordinate) ? (a.coordinate as unknown[]).join(', ') : ''],
          ['Elemen', a.element !== undefined ? str(a.element) : ''],
          ['Teks', str(a.text)],
          ['Tombol', Array.isArray(a.keys) ? (a.keys as unknown[]).map(str).join(' + ') : str(a.keys)],
        ]}
      />
      <Thumbs refs={allMedia(c)} alt={ht('hermes.tr.screenshot')} />
      {resText && <Pre text={resText} max="max-h-40" />}
      <div className="flex flex-wrap gap-2">
        <PanelButton mode="screen" />
      </div>
      <RawDetails c={c} />
    </div>
  );
}

function ComputerInline(c: ToolCtx) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Thumbs refs={allMedia(c)} alt={ht('hermes.tr.screenshot')} />
      <PanelButton mode="screen" />
    </div>
  );
}

// ---------------------------------------------------------------- terminal / code

function termOutput(c: ToolCtx): { out: string; exit: number | null; err: string } {
  const o = c.resObj;
  if (!o) return { out: c.text, exit: null, err: '' };
  const out = [str(o.output), str(o.stdout), str(o.result), str(o.text)].filter(Boolean).join('\n');
  const stderr = str(o.stderr);
  const exitRaw = o.exit_code ?? o.returncode ?? o.exitCode;
  const exit = typeof exitRaw === 'number' ? exitRaw : null;
  return { out: [out, stderr].filter(Boolean).join(out && stderr ? '\n' : ''), exit, err: str(o.error) };
}

function TerminalBody(c: ToolCtx) {
  const a = c.args ?? {};
  const cmd = str(a.command) || str(a.cmd) || str(a.input);
  const { out, exit, err } = termOutput(c);
  const shell = /powershell|pwsh|Get-|Set-|\$env:/i.test(cmd) ? 'powershell' : 'bash';
  return (
    <div className="space-y-2">
      {cmd && (
        <div className="overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50">
          <div className="flex items-center justify-between px-2 py-1 text-[11px] text-neutral-500">
            <span className="font-mono">
              $ {ht('hermes.tr.command')}{a.background === true ? ht('hermes.tr.background') : ''}
              {str(a.workdir) || str(a.cwd) ? ` · ${str(a.workdir) || str(a.cwd)}` : ''}
            </span>
            <CopyButton text={cmd} className="rounded px-1.5 font-semibold hover:bg-neutral-200" />
          </div>
          <pre className="max-h-48 overflow-auto px-2 pb-2 font-mono text-[12px] whitespace-pre-wrap break-all">
            <code>{highlight(cmd, shell)}</code>
          </pre>
        </div>
      )}
      {err && <ErrorBox text={err} />}
      {c.item.result ? <TerminalOutput text={out} exitCode={exit} /> : <p className="text-[12px] text-neutral-500">{c.item.status === 'running' ? ht('hermes.tr.running') : ht('hermes.tr.output_later')}</p>}
      <RawDetails c={c} />
    </div>
  );
}

function CodeExecBody(c: ToolCtx) {
  const code = str(c.args?.code);
  const { out, exit, err } = termOutput(c);
  return (
    <div className="space-y-2">
      {code && <CodeBlock code={code} lang={str(c.args?.language) || 'python'} />}
      {err && <ErrorBox text={err} />}
      {c.item.result && <TerminalOutput text={out} exitCode={exit} />}
      <Thumbs refs={allMedia(c)} alt={ht('hermes.tr.code_img')} />
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- files

function filePath(c: ToolCtx): string {
  return str(c.args?.path) || str(c.args?.file_path) || str(c.args?.file) || str(c.resObj?.path);
}

function ReadFileBody(c: ToolCtx) {
  const p = filePath(c);
  const content = c.resObj ? str(c.resObj.content) : c.text;
  const total = c.resObj?.total_lines;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {p && <PathChip path={p} line={str(c.args?.offset) ? `${str(c.args?.offset)}` : undefined} />}
        {typeof total === 'number' && <span className="badge-gray">{total.toLocaleString('id-ID')} baris</span>}
        {c.resObj?.truncated === true && <span className="badge-amber">{ht('hermes.tr.truncated')}</span>}
      </div>
      <ErrorBox text={errorOf(c)} />
      <Thumbs refs={allMedia(c)} alt={ht('hermes.tr.file_img')} />
      {content && (
        <Collapsible label={ht('hermes.tr.file_content', { n: content.split('\n').length })}>
          <CodeBlock code={content.slice(0, 30_000)} lang={langOf(p)} />
        </Collapsible>
      )}
      <RawDetails c={c} />
    </div>
  );
}

function patchDiffLines(c: ToolCtx): DiffLine[] | null {
  const d = str(c.resObj?.diff);
  if (d.trim()) return parseUnified(d);
  const oldS = str(c.args?.old_string) || str(c.args?.old_str) || str(c.args?.old_text);
  const newS = str(c.args?.new_string) || str(c.args?.new_str) || str(c.args?.new_text);
  if (oldS || newS) return lineDiff(oldS.split('\n'), newS.split('\n'));
  const p = str(c.args?.patch) || str(c.args?.diff);
  if (p.trim()) return parseUnified(p);
  return null;
}

function PatchBody(c: ToolCtx) {
  const p = filePath(c);
  const lines = patchDiffLines(c);
  const files = [
    ...(Array.isArray(c.resObj?.files_modified) ? (c.resObj?.files_modified as unknown[]) : []),
    ...(Array.isArray(c.resObj?.files_created) ? (c.resObj?.files_created as unknown[]) : []),
  ]
    .map(str)
    .filter((f) => f && f !== p);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {p && <PathChip path={p} />}
        {files.map((f) => (
          <PathChip key={f} path={f} />
        ))}
        {c.args?.replace_all === true && <span className="badge-gray">{ht('hermes.tr.replace_all')}</span>}
        {c.resObj?.no_change === true && <span className="badge-gray">{ht('hermes.tr.no_change')}</span>}
      </div>
      <ErrorBox text={errorOf(c)} />
      {lines && lines.length > 0 && <DiffView lines={lines} />}
      <RawDetails c={c} />
    </div>
  );
}

function WriteFileBody(c: ToolCtx) {
  const p = filePath(c);
  const d = str(c.resObj?.diff);
  const content = str(c.args?.content);
  const lines = d.trim() ? parseUnified(d) : content ? content.split('\n').map((s): DiffLine => ({ t: '+', s })) : null;
  const bytes = c.resObj?.bytes_written;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {p && <PathChip path={p} />}
        {typeof bytes === 'number' && <span className="badge-gray">{bytes.toLocaleString('id-ID')} byte</span>}
        {c.resObj?.verified === true && <span className="badge-green">{ht('hermes.tr.verified')}</span>}
      </div>
      <ErrorBox text={errorOf(c)} />
      {lines && lines.length > 0 && <DiffView lines={lines} title={d.trim() ? ht('hermes.tr.change') : ht('hermes.tr.new_content')} />}
      <RawDetails c={c} />
    </div>
  );
}

function SearchFilesBody(c: ToolCtx) {
  const o = c.resObj;
  const matches = Array.isArray(o?.matches) ? (o?.matches as unknown[]) : [];
  const files = Array.isArray(o?.files) ? (o?.files as unknown[]).map(str).filter(Boolean) : [];
  const total = o?.total_count;
  return (
    <div className="space-y-2">
      <KV
        rows={[
          ['Pola', str(c.args?.pattern)],
          [ht('hermes.tr.location'), str(c.args?.path)],
          [ht('hermes.tr.kind'), str(c.args?.target) === 'files' ? ht('hermes.tr.file_names') : ht('hermes.tr.file_contents')],
          ['Total', typeof total === 'number' ? total.toLocaleString('id-ID') : ''],
        ]}
      />
      <ErrorBox text={errorOf(c)} />
      {matches.length > 0 && (
        <ul className="max-h-80 space-y-1 overflow-auto">
          {matches.slice(0, 100).map((m, i) => {
            const mo = asObj(m) ?? {};
            const line = mo.line_number ?? mo.line ?? mo.lineno;
            return (
              <li key={i} className="rounded-lg border border-neutral-100 bg-white px-2 py-1">
                <PathChip path={str(mo.path) || str(mo.file)} line={typeof line === 'number' || typeof line === 'string' ? line : undefined} />
                {str(mo.content) || str(mo.text) ? <pre className="mt-0.5 font-mono text-[11px] whitespace-pre-wrap break-all text-neutral-700">{(str(mo.content) || str(mo.text)).slice(0, 400)}</pre> : null}
              </li>
            );
          })}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="flex max-h-60 flex-wrap gap-1 overflow-auto">
          {files.slice(0, 150).map((f) => (
            <li key={f}>
              <PathChip path={f} />
            </li>
          ))}
        </ul>
      )}
      {o?.truncated === true && <p className="text-[11px] text-neutral-500">{ht('hermes.tr.result_truncated', { reason: str(o.limit_reason) ? `: ${str(o.limit_reason)}` : '' })}</p>}
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- memory / sessions

function MemoryBody(c: ToolCtx) {
  const ops = Array.isArray(c.args?.operations) ? (c.args?.operations as unknown[]) : c.args?.action ? [c.args] : [];
  const msg = str(c.resObj?.message) || str(c.resObj?.result);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {str(c.args?.target) && <span className="badge-dark">{str(c.args?.target) === 'user' ? ht('hermes.tr.user_profile') : str(c.args?.target)}</span>}
        {c.resObj?.success === true && <span className="badge-green">{ht('hermes.tr.saved')}</span>}
      </div>
      <ErrorBox text={errorOf(c)} />
      {ops.length > 0 && (
        <ul className="space-y-1">
          {ops.slice(0, 20).map((op, i) => {
            const o = asObj(op) ?? {};
            const act = str(o.action);
            return (
              <li key={i} className="rounded-lg border border-neutral-200 bg-white p-2 text-[12px]">
                <span className={act === 'remove' ? 'badge-red' : act === 'patch' ? 'badge-amber' : 'badge-green'}>{act === 'add' ? ht('hermes.tr.act.add') : act === 'remove' ? ht('hermes.tr.act.remove') : act === 'patch' ? ht('hermes.tr.act.patch') : act || ht('hermes.tr.act.note')}</span>
                {str(o.old_text) && <p className="mt-1 text-neutral-500 line-through">{str(o.old_text).slice(0, 400)}</p>}
                {str(o.content) && <p className="mt-1 whitespace-pre-wrap text-ink-950">{str(o.content).slice(0, 800)}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {msg && <p className="text-[12px] text-neutral-600">{msg.slice(0, 600)}</p>}
      <RawDetails c={c} />
    </div>
  );
}

function SessionSearchBody(c: ToolCtx) {
  const v = c.resObj;
  const list = (['results', 'sessions', 'matches', 'messages'] as const).map((k) => v?.[k]).find((x) => Array.isArray(x)) as unknown[] | undefined;
  return (
    <div className="space-y-2">
      <KV rows={[[ht('hermes.tr.query'), str(c.args?.query)], [ht('hermes.tr.session'), str(c.args?.session_id)]]} />
      <ErrorBox text={errorOf(c)} />
      {list && list.length > 0 ? (
        <ul className="space-y-1">
          {list.slice(0, 12).map((x, i) => {
            const o = asObj(x) ?? {};
            const title = str(o.title) || str(o.session_title) || str(o.session_id) || ht('hermes.tr.result_n', { n: i + 1 });
            const snippet = str(o.snippet) || str(o.summary) || str(o.content) || str(o.preview);
            const when = str(o.started_at) || str(o.timestamp) || str(o.date);
            return (
              <li key={i} className="rounded-lg border border-neutral-200 bg-white p-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold">{title.slice(0, 120)}</span>
                  {str(o.source) && <span className="badge-gray">{str(o.source)}</span>}
                  {when && <span className="text-neutral-400">{when.slice(0, 19)}</span>}
                </div>
                {snippet && <p className="mt-0.5 line-clamp-3 text-neutral-600">{snippet.slice(0, 500)}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        c.item.result && !errorOf(c) && <Pre text={prettyMaybeJson(c.text, 4000)} max="max-h-48" />
      )}
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- delegate

function delegateGoals(c: ToolCtx): string[] {
  const a = c.args ?? {};
  if (Array.isArray(a.tasks)) return (a.tasks as unknown[]).map((t) => str(asObj(t)?.goal) || str(asObj(t)?.task) || str(t)).filter(Boolean);
  const g = str(a.goal) || str(a.task) || str(a.prompt);
  return g ? [g] : [];
}

function DelegateBody(c: ToolCtx) {
  const goals = delegateGoals(c);
  const results = Array.isArray(c.resObj?.results) ? (c.resObj?.results as unknown[]) : Array.isArray(c.res) ? (c.res as unknown[]) : [];
  const single = results.length === 0 ? str(c.resObj?.summary) || str(c.resObj?.result) || str(c.resObj?.output) || (c.resObj ? '' : c.text) : '';
  const n = Math.max(goals.length, results.length, 1);
  return (
    <div className="space-y-2">
      <ErrorBox text={errorOf(c)} />
      {Array.from({ length: n }).map((_, i) => {
        const r = asObj(results[i]) ?? {};
        const status = str(r.status) || (c.item.status === 'running' ? ht('hermes.tr.st.running') : c.item.status === 'failed' ? ht('hermes.tr.st.failed') : c.item.result ? ht('hermes.tr.st.done') : '');
        const body = str(r.summary) || str(r.result) || str(r.output) || str(r.final_response) || (i === 0 ? single : '');
        return (
          <div key={i} className="rounded-lg border border-neutral-200 bg-white p-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="badge-dark">Sub-agen {n > 1 ? i + 1 : ''}</span>
              {status && <span className={/fail|gagal|error/i.test(status) ? 'badge-red' : /run|jalan/i.test(status) ? 'badge-amber' : 'badge-green'}>{status}</span>}
            </div>
            {goals[i] && <p className="mt-1 text-[12.5px] font-medium text-ink-950">{goals[i]}</p>}
            {body && (
              <Collapsible label={ht('hermes.tr.subagent_result')}>
                <div className="max-h-96 overflow-auto rounded-lg bg-neutral-50 p-2 text-[12.5px]">
                  <Markdown text={body.slice(0, 30_000)} />
                </div>
              </Collapsible>
            )}
          </div>
        );
      })}
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- todo

interface Todo {
  id: string;
  content: string;
  status: string;
  parent?: string;
}

function todosOf(c: ToolCtx): Todo[] {
  const src = Array.isArray(c.resObj?.todos) ? c.resObj?.todos : Array.isArray(c.args?.todos) ? c.args?.todos : null;
  if (!Array.isArray(src)) return [];
  return (src as unknown[])
    .map((t) => asObj(t))
    .filter((o): o is Record<string, unknown> => !!o)
    .map((o, i) => ({ id: str(o.id) || String(i), content: str(o.content) || str(o.text) || str(o.title), status: str(o.status) || 'pending', parent: str(o.parent) || undefined }));
}

function TodoInline(c: ToolCtx) {
  const todos = todosOf(c);
  const done = todos.filter((t) => t.status === 'completed').length;
  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-3">
      <div className="mb-1.5 flex items-center gap-2 text-xs">
        <span className="font-semibold text-ink-950">{ht('hermes.tr.todo_title')}</span>
        <span className="text-neutral-500">
          {ht('hermes.tr.todo_done', { done, total: todos.length })}
        </span>
      </div>
      <ul className="space-y-1" aria-label={ht('hermes.tr.todo_list')}>
        {todos.slice(0, 40).map((t) => {
          const isDone = t.status === 'completed';
          const active = t.status === 'in_progress';
          const cancelled = t.status === 'cancelled';
          return (
            <li key={t.id} className={`flex items-start gap-2 text-[13px] ${t.parent ? 'ml-5' : ''}`}>
              <input type="checkbox" checked={isDone} readOnly disabled className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" aria-label={t.content} />
              <span className={`${isDone ? 'text-neutral-400 line-through' : cancelled ? 'text-neutral-400 line-through' : active ? 'font-semibold text-ink-950' : 'text-neutral-700'}`}>{t.content}</span>
              {active && <span className="badge-amber shrink-0 !py-0">{ht('hermes.tr.in_progress')}</span>}
              {cancelled && <span className="badge-gray shrink-0 !py-0">{ht('hermes.tr.cancelled')}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- vision / image / audio

function VisionBody(c: ToolCtx) {
  const img = str(c.args?.image_url) || str(c.args?.image) || str(c.args?.path);
  const analysis = str(c.resObj?.analysis) || str(c.resObj?.description) || (c.resObj ? '' : c.text);
  return (
    <div className="space-y-2">
      {str(c.args?.question) && <p className="text-[12.5px] text-neutral-600">Pertanyaan: {str(c.args?.question)}</p>}
      {img && mediaKind(img) === 'image' ? <MediaThumb refStr={img} alt={ht('hermes.tr.img_analyzed')} /> : img ? <PathChip path={img} /> : null}
      <Thumbs refs={c.item.images ?? []} alt={ht('hermes.tr.img')} />
      <ErrorBox text={errorOf(c)} />
      {analysis && (
        <div className="rounded-lg bg-neutral-50 p-2 text-[13px]">
          <Markdown text={analysis.slice(0, 20_000)} />
        </div>
      )}
      <RawDetails c={c} />
    </div>
  );
}

function imageRefs(c: ToolCtx): string[] {
  const out = allMedia(c).filter((r) => mediaKind(r) === 'image');
  const img = str(c.resObj?.image);
  if (img && !out.includes(img)) out.unshift(img);
  return out;
}

function ImageGenInline(c: ToolCtx) {
  const refs = imageRefs(c);
  return (
    <div className="flex flex-wrap gap-3">
      {refs.map((r, i) => (
        <MediaThumb key={i} refStr={r} alt={ht('hermes.tr.img_by_hermes', { prompt: str(c.args?.prompt) ? `: ${firstLine(str(c.args?.prompt), 80)}` : '' })} large />
      ))}
    </div>
  );
}

function audioRefs(c: ToolCtx): string[] {
  const out: string[] = [];
  const fp = str(c.resObj?.file_path);
  if (fp) out.push(fp);
  for (const r of [...extractMediaRefs(str(c.resObj?.media_tag)), ...mediaFromJson(c.res), ...(c.resObj ? [] : extractMediaRefs(c.text))]) {
    if (mediaKind(r) === 'audio' && !out.includes(r)) out.push(r);
  }
  return out.filter((r) => mediaKind(r) === 'audio').slice(0, 3);
}

function AudioInline(c: ToolCtx) {
  return (
    <div className="space-y-1.5">
      {audioRefs(c).map((r) => (
        <AudioPlayer key={r} refStr={r} />
      ))}
    </div>
  );
}

function TtsBody(c: ToolCtx) {
  return (
    <div className="space-y-2">
      {str(c.args?.text) && <p className="rounded-lg bg-neutral-50 p-2 text-[12.5px] whitespace-pre-wrap">{str(c.args?.text).slice(0, 2000)}</p>}
      <KV rows={[[ht('hermes.tr.provider'), str(c.resObj?.provider)], [ht('hermes.tr.file'), str(c.resObj?.file_path)]]} />
      <ErrorBox text={errorOf(c)} />
      <RawDetails c={c} />
    </div>
  );
}

// ---------------------------------------------------------------- clarify

interface ClarifyQ {
  question: string;
  choices: string[];
  multi: boolean;
}

function clarifyQs(c: ToolCtx): ClarifyQ[] {
  const a = c.args ?? {};
  const raw = Array.isArray(a.questions) ? (a.questions as unknown[]) : str(a.question) ? [a] : [];
  return raw
    .map((q) => asObj(q))
    .filter((o): o is Record<string, unknown> => !!o && !!str(o.question))
    .map((o) => ({
      question: str(o.question),
      choices: Array.isArray(o.choices) ? (o.choices as unknown[]).map(str).filter(Boolean).slice(0, 6) : [],
      multi: o.multi_select === true,
    }));
}

function ClarifyInline(c: ToolCtx) {
  const { answerClarify, canAct } = useChatActions();
  const qs = clarifyQs(c);
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [free, setFree] = useState<Record<number, string>>({});
  const [sent, setSent] = useState<string | null>(null);
  const prior = str(c.resObj?.user_response) || str(c.resObj?.answer);
  const answered = sent ?? (prior || null);

  const toggle = (qi: number, ch: string, multi: boolean) =>
    setPicked((p) => {
      const cur = p[qi] ?? [];
      return { ...p, [qi]: multi ? (cur.includes(ch) ? cur.filter((x) => x !== ch) : [...cur, ch]) : [ch] };
    });

  const compose = (): string =>
    qs
      .map((q, i) => {
        const ans = [...(picked[i] ?? []), ...(free[i]?.trim() ? [free[i]!.trim()] : [])].map((x) => x.replace(/\s*\(Recommended\)\s*$/i, ''));
        return ans.length ? (qs.length > 1 ? `${q.question} → ${ans.join(', ')}` : ans.join(', ')) : '';
      })
      .filter(Boolean)
      .join('\n');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = compose();
    if (!t) return;
    setSent(t);
    answerClarify(t);
  };

  return (
    <form onSubmit={submit} className="rounded-xl border border-sky-200 bg-sky-50/60 p-3 text-sm" aria-label={ht('hermes.tr.q_aria')}>
      <div className="mb-1 text-xs font-semibold text-sky-900">{ht('hermes.tr.q_title')}</div>
      {qs.map((q, qi) => (
        <fieldset key={qi} className="mt-2" disabled={!!answered || !canAct}>
          <legend className="font-semibold text-ink-950">{q.question}</legend>
          {q.choices.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5" role={q.multi ? 'group' : 'radiogroup'}>
              {q.choices.map((ch) => {
                const on = (picked[qi] ?? []).includes(ch);
                return (
                  <button
                    key={ch}
                    type="button"
                    role={q.multi ? 'checkbox' : 'radio'}
                    aria-checked={on}
                    className={`min-h-9 rounded-lg border px-3 text-left text-[13px] ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-neutral-300 bg-white hover:border-brand-300'}`}
                    onClick={() => toggle(qi, ch, q.multi)}
                  >
                    {ch}
                  </button>
                );
              })}
            </div>
          )}
          <label className="sr-only" htmlFor={`clar-${c.item.key}-${qi}`}>
            {ht('hermes.tr.other_answer')}
          </label>
          <input
            id={`clar-${c.item.key}-${qi}`}
            className="input mt-1.5"
            placeholder={q.choices.length ? ht('hermes.tr.ph_other') : ht('hermes.tr.ph_type')}
            value={free[qi] ?? ''}
            onChange={(e) => setFree((f) => ({ ...f, [qi]: e.target.value }))}
          />
        </fieldset>
      ))}
      {answered ? (
        <p className="mt-2 text-xs font-semibold text-sky-900">Dijawab: {answered.slice(0, 300)}</p>
      ) : (
        canAct && (
          <div className="mt-2 flex items-center gap-2">
            <button type="submit" className="btn-primary btn-sm" disabled={!compose()}>
              {ht('hermes.tr.send_answer')}
            </button>
            <span className="text-[11px] text-neutral-500">{ht('hermes.tr.answer_note')}</span>
          </div>
        )
      )}
    </form>
  );
}

// ---------------------------------------------------------------- registry

const R = {
  web_search: { get label() { return ht('hermes.tr.l.web_search'); }, summary: (c) => str(c.args?.query) || str(c.args?.q), Body: WebSearchBody },
  web_extract: {
    get label() { return ht('hermes.tr.l.web_extract'); },
    summary: (c) => (Array.isArray(c.args?.urls) ? (c.args?.urls as unknown[]).map((u) => hostOf(str(u))).join(', ') : hostOf(str(c.args?.url))),
    Body: WebExtractBody,
  },
  browser: {
    label: 'Browser',
    summary: browserSummary,
    Body: BrowserBody,
    inline: { when: (c) => allMedia(c).some((r) => mediaKind(r) === 'image'), View: BrowserInline },
  },
  browser_vault: {
    get label() { return ht('hermes.tr.l.vault'); },
    summary: (c) => [str(c.args?.action), str(c.args?.handle) || str(c.args?.label)].filter(Boolean).join(' · '),
    Body: VaultBody,
    inline: { when: (c) => !!vaultNeed(c), View: VaultInline },
  },
  computer_use: {
    get label() { return ht('hermes.tr.l.screen'); },
    summary: computerSummary,
    Body: ComputerBody,
    inline: { when: (c) => allMedia(c).some((r) => mediaKind(r) === 'image'), View: ComputerInline },
  },
  terminal: { label: 'Terminal', summary: (c) => firstLine(str(c.args?.command) || str(c.args?.cmd) || str(c.args?.action)), Body: TerminalBody },
  execute_code: { get label() { return ht('hermes.tr.l.exec'); }, summary: (c) => firstLine(str(c.args?.code)), Body: CodeExecBody },
  read_file: { get label() { return ht('hermes.tr.l.read'); }, summary: filePath, Body: ReadFileBody },
  write_file: { get label() { return ht('hermes.tr.l.write'); }, summary: filePath, Body: WriteFileBody },
  patch: { get label() { return ht('hermes.tr.l.patch'); }, summary: (c) => filePath(c) || firstLine(str(c.args?.patch)), Body: PatchBody },
  search_files: { get label() { return ht('hermes.tr.l.search'); }, summary: (c) => [str(c.args?.pattern), str(c.args?.path)].filter(Boolean).join(ht('hermes.tr.in')), Body: SearchFilesBody },
  memory: {
    get label() { return ht('hermes.tr.l.memory'); },
    summary: (c) => {
      const ops = Array.isArray(c.args?.operations) ? (c.args?.operations as unknown[]).length : 0;
      return [str(c.args?.target), ops ? `${ops} perubahan` : str(c.args?.action)].filter(Boolean).join(' · ');
    },
    Body: MemoryBody,
  },
  session_search: { get label() { return ht('hermes.tr.l.sessions'); }, summary: (c) => str(c.args?.query) || str(c.args?.session_id), Body: SessionSearchBody },
  delegate_task: {
    get label() { return ht('hermes.tr.l.sub'); },
    summary: (c) => {
      const g = delegateGoals(c);
      return g.length > 1 ? ht('hermes.tr.parallel', { n: g.length }) : firstLine(g[0] ?? '');
    },
    Body: DelegateBody,
  },
  todo: {
    get label() { return ht('hermes.tr.l.todo'); },
    summary: (c) => {
      const t = todosOf(c);
      return t.length ? ht('hermes.tr.n_done', { done: t.filter((x) => x.status === 'completed').length, total: t.length }) : '';
    },
    Body: (c: ToolCtx) => <RawDetails c={c} />,
    inline: { when: (c) => todosOf(c).length > 0, View: TodoInline },
  },
  vision_analyze: { get label() { return ht('hermes.tr.l.vision'); }, summary: (c) => firstLine(str(c.args?.question)) || fileName(str(c.args?.image_url)), Body: VisionBody },
  image_generate: {
    get label() { return ht('hermes.tr.l.image'); },
    summary: (c) => firstLine(str(c.args?.prompt)),
    Body: (c: ToolCtx) => (
      <div className="space-y-2">
        {str(c.args?.prompt) && <p className="rounded-lg bg-neutral-50 p-2 text-[12.5px] whitespace-pre-wrap">{str(c.args?.prompt)}</p>}
        <ErrorBox text={errorOf(c)} />
        <RawDetails c={c} />
      </div>
    ),
    inline: { when: (c) => imageRefs(c).length > 0, View: ImageGenInline },
  },
  text_to_speech: {
    get label() { return ht('hermes.tr.l.tts'); },
    summary: (c) => firstLine(str(c.args?.text), 60),
    Body: TtsBody,
    inline: { when: (c) => audioRefs(c).length > 0, View: AudioInline },
  },
  clarify: {
    get label() { return ht('hermes.tr.l.clarify'); },
    summary: (c) => firstLine(clarifyQs(c)[0]?.question ?? ''),
    Body: (c: ToolCtx) => <RawDetails c={c} />,
    inline: { when: (c) => clarifyQs(c).length > 0, View: ClarifyInline },
  },
  generic: { label: 'Tool', Body: GenericBody },
} satisfies Record<string, ToolRenderer>;

const FAMILY_FALLBACK: Partial<Record<ToolFamily, ToolRenderer>> = {
  browser: R.browser,
  vault: R.browser_vault,
  screen: R.computer_use,
  terminal: R.terminal,
  code: R.execute_code,
  todo: R.todo,
  image: R.image_generate,
  audio: R.text_to_speech,
  clarify: R.clarify,
  vision: R.vision_analyze,
};

export function rendererFor(name: string): ToolRenderer {
  const n = name.toLowerCase();
  const direct = (R as Record<string, ToolRenderer>)[n];
  if (direct && n !== 'browser' && n !== 'generic' && n !== 'todo') return direct;
  if (n === 'process_manage' || n === 'process') return R.terminal;
  if (/^todo/.test(n)) return R.todo;
  return FAMILY_FALLBACK[toolFamily(n)] ?? R.generic;
}

/** Whether this tool has an always-visible view right now. */
export function hasInline(c: ToolCtx): boolean {
  const r = rendererFor(c.item.name);
  try {
    return !!r.inline && r.inline.when(c);
  } catch {
    return false;
  }
}

export function ToolInline({ c }: { c: ToolCtx }) {
  const r = rendererFor(c.item.name);
  if (!r.inline) return null;
  const V = r.inline.View;
  return <V {...c} />;
}

export function ToolBody({ c }: { c: ToolCtx }) {
  const r = rendererFor(c.item.name);
  const B = r.Body ?? GenericBody;
  return <B {...c} />;
}

export function toolSummary(c: ToolCtx): string {
  const r = rendererFor(c.item.name);
  try {
    const s = r.summary?.(c);
    if (s) return s;
  } catch {
    /* fall through */
  }
  return c.item.args;
}

export function toolLabel(name: string): string {
  return rendererFor(name).label;
}

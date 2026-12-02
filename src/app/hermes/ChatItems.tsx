'use client';

import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Badge, Button, IconArrowDown, IconArrowUp, IconCheck, IconChevronRight, IconLightbulb, IconLoader, IconPencil, IconRefresh, IconX, cn } from '@/components/ui';
import Markdown, { CopyButton } from './Markdown';
import { credNeedFromText, lastBrowserUrl } from './credentials';
import { stripNeedMarkers } from './login-intent';
import { stripWorkspaceMarkers } from './workspace-chat';
import { CredentialNeedCard, ToolBody, ToolInline, hasInline, makeCtx, toolLabel, toolSummary } from './ToolRenderers';
import {
  absTime,
  fmtDuration,
  fmtTokens,
  relTime,
  shortModel,
  toolFamily,
  type Item,
  type ThinkingItem,
  type ToolFamily,
  type ToolItem,
} from './lib';
import { ht } from './i18n-helper';

const CHOICE_LABEL: Record<string, string> = {
  get once() { return ht('hermes.ci.once'); },
  get session() { return ht('hermes.ci.session'); },
  get always() { return ht('hermes.ci.always'); },
  get deny() { return ht('hermes.ci.deny'); },
};

// ---------------------------------------------------------------- icons
const ICON_PATH: Record<ToolFamily, ReactNode> = {
  browser: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9l3 3-3 3M13 15h4" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  vision: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  web: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
    </>
  ),
  memory: <path d="M12 3a4 4 0 00-4 4v1a4 4 0 00-3 6.5A4 4 0 009 21h0a3 3 0 003-3V3zm0 0a4 4 0 014 4v1a4 4 0 013 6.5A4 4 0 0115 21h0a3 3 0 01-3-3" />,
  delegate: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20a6 6 0 0112 0M17 11a3 3 0 100-6M21 20a6 6 0 00-4-5.6" />
    </>
  ),
  code: <path d="M8 6l-6 6 6 6M16 6l6 6-6 6" />,
  vault: (
    <>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 018 0v3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="M21 17l-5-5-9 8" />
    </>
  ),
  audio: <path d="M11 5L6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" />,
  todo: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M3.5 6l1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" />
    </>
  ),
  clarify: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 015 .5c0 1.5-2.5 2-2.5 3.5M12 17h.01" />
    </>
  ),
  other: <path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" />,
};

export function ToolIcon({ family, className = 'h-3.5 w-3.5' }: { family: ToolFamily; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {ICON_PATH[family]}
    </svg>
  );
}

function Spinner({ className = 'h-3 w-3' }: { className?: string }) {
  return <IconLoader className={cn('ui-spin shrink-0 text-accent', className)} size={14} />;
}

function useTicker(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <IconChevronRight size={14} className={`shrink-0 text-fg-subtle transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
  );
}

// ---------------------------------------------------------------- tool
const BRAND_FAMS = new Set<ToolFamily>(['browser', 'screen', 'vault', 'image']);

export const ToolCard = memo(function ToolCard({ item, ctxUrl = null, hideInline = false }: { item: ToolItem; ctxUrl?: string | null; hideInline?: boolean }) {
  const [open, setOpen] = useState(false);
  const fam = toolFamily(item.name);
  const running = item.status === 'running';
  const now = useTicker(running);
  const dur = item.startedAt ? (item.endedAt ?? (running ? now : undefined)) : undefined;
  const durText = item.startedAt && dur ? fmtDuration(dur - item.startedAt) : '';
  const c = useMemo(() => makeCtx(item, ctxUrl), [item, ctxUrl]);
  const summary = toolSummary(c);
  const showInline = !hideInline && hasInline(c);
  return (
    <div className="space-y-1.5">
      <div className={cn('overflow-hidden rounded-lg border text-xs', item.status === 'failed' ? 'border-brand-200 bg-brand-50/50' : running ? 'border-line-strong bg-surface' : 'border-line bg-surface')}>
        <button type="button" className="ui-press flex min-h-9 w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-hover [@media(pointer:coarse)]:min-h-11" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Chevron open={open} />
          <span className={cn('flex size-5 shrink-0 items-center justify-center', BRAND_FAMS.has(fam) ? 'text-accent' : 'text-fg-muted')}>
            <ToolIcon family={fam} className="size-4" />
          </span>
          <span className="shrink-0 font-mono font-medium text-fg">{item.name}</span>
          <span className="min-w-0 flex-1 truncate text-fg-subtle" title={summary.slice(0, 300)}>
            {summary}
          </span>
          {durText && <span className="tnum shrink-0 text-fg-subtle">{durText}</span>}
          {running ? (
            <Spinner />
          ) : item.status === 'failed' ? (
            <Badge tone="accent">{ht('hermes.ci.failed')}</Badge>
          ) : (
            <IconCheck size={14} className="shrink-0 text-ok" aria-label={ht('hermes.ci.done')} />
          )}
        </button>
        {open && (
          <div className="space-y-2 border-t border-line px-3 py-2.5">
            <div className="text-[11px] text-fg-subtle">{ht('hermes.ci.category', { label: toolLabel(item.name) })}</div>
            {!item.args && !item.result ? <div className="text-fg-subtle">{running ? ht('hermes.ci.running') : ht('hermes.ci.no_detail')}</div> : <ToolBody c={c} />}
          </div>
        )}
      </div>
      {showInline && <ToolInline c={c} />}
    </div>
  );
});

// ---------------------------------------------------------------- thinking
export const ThinkingBlock = memo(function ThinkingBlock({ item }: { item: ThinkingItem }) {
  const [open, setOpen] = useState(false);
  const words = item.text.trim().split(/\s+/).length;
  return (
    <div className="text-xs">
      <button
        type="button"
        className="ui-press flex min-h-9 items-center gap-1.5 rounded-md px-1 text-fg-subtle hover:text-fg [@media(pointer:coarse)]:min-h-11"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Chevron open={open} />
        {item.streaming ? <Spinner /> : <IconLightbulb size={14} />}
        <span className="font-medium">{item.streaming ? ht('hermes.ci.thinking') : ht('hermes.ci.thought')}</span>
        {!item.streaming && <span className="tnum">{ht('hermes.ci.words', { n: words })}</span>}
      </button>
      {open && (
        <div className="scroll-thin mt-1 ml-2 max-h-80 overflow-y-auto border-l border-line-strong pl-3 text-[13px] leading-relaxed whitespace-pre-wrap text-fg-muted">
          {item.text}
        </div>
      )}
    </div>
  );
});

// ---------------------------------------------------------------- activity group
function ActivityGroup({ items, ctxUrls }: { items: (ToolItem | ThinkingItem)[]; ctxUrls: Map<string, string | null> }) {
  const tools = items.filter((i): i is ToolItem => i.kind === 'tool');
  const running = tools.find((t) => t.status === 'running') ?? null;
  const thinking = items.some((i) => i.kind === 'thinking' && i.streaming);
  const failed = tools.filter((t) => t.status === 'failed').length;
  const [open, setOpen] = useState(false);
  const busy = !!running || thinking;
  const now = useTicker(busy);
  const first = tools[0]?.startedAt;
  const lastT = tools[tools.length - 1];
  const end = busy ? now : (lastT?.endedAt ?? lastT?.startedAt);
  const total = first && end ? fmtDuration(end - first) : '';
  const fams = Array.from(new Set(tools.map((t) => toolFamily(t.name)))).slice(0, 5);
  const latest = running ?? lastT;
  // Always-visible views (images, audio, todo, clarify, credential cards) stay visible
  // while the group is collapsed; for todo only the latest state.
  const prominent = useMemo(() => {
    const ctxs = tools.map((t) => makeCtx(t, ctxUrls.get(t.key) ?? null)).filter((c) => hasInline(c));
    const lastTodo = [...ctxs].reverse().find((c) => toolFamily(c.item.name) === 'todo');
    return ctxs.filter((c) => toolFamily(c.item.name) !== 'todo' || c === lastTodo);
  }, [tools, ctxUrls]);
  return (
    <div className="space-y-1.5">
    <div className="overflow-hidden rounded-lg border border-line bg-sunken text-xs">
      <button type="button" className="ui-press flex min-h-10 w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-hover [@media(pointer:coarse)]:min-h-11" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Chevron open={open} />
        {busy ? <Spinner /> : <IconCheck size={14} className="shrink-0 text-ok" />}
        <span className="font-medium text-fg">{busy ? ht('hermes.ci.steps_busy', { n: tools.length }) : ht('hermes.ci.steps_done', { n: tools.length })}</span>
        {failed > 0 && <Badge tone="accent">{ht('hermes.ci.n_failed', { n: failed })}</Badge>}
        <span className="flex items-center gap-1 text-fg-subtle" aria-hidden="true">
          {fams.map((f) => (
            <ToolIcon key={f} family={f} className="h-3 w-3" />
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-fg-subtle">{latest ? latest.name : ''}</span>
        {total && <span className="tnum shrink-0 text-fg-subtle">{total}</span>}
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-line p-2">
          {items.map((it) => (it.kind === 'tool' ? <ToolCard key={it.key} item={it} ctxUrl={ctxUrls.get(it.key) ?? null} hideInline /> : <ThinkingBlock key={it.key} item={it} />))}
        </div>
      )}
    </div>
      {prominent.map((c) => (
        <ToolInline key={`i-${c.item.key}`} c={c} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- messages
function ActionButton({ onClick, label, children }: { onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="ui-press inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10"
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  );
}

const actionsCls = 'flex flex-wrap items-center gap-0.5 transition-opacity';
const revealCls = 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100';

function UserMessage({
  item,
  canEdit,
  isLastEdit,
  onEditResend,
}: {
  item: Extract<Item, { kind: 'user' }>;
  canEdit: boolean;
  isLastEdit: boolean;
  onEditResend: (text: string, key: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  if (editing) {
    return (
      <form
        className="ml-auto w-full max-w-[85%] rounded-2xl border border-line-strong bg-surface p-2 shadow-pop"
        onSubmit={(e) => {
          e.preventDefault();
          const t = draft.trim();
          if (!t) return;
          setEditing(false);
          onEditResend(t, item.key);
        }}
      >
        <label className="sr-only" htmlFor={`edit-${item.key}`}>
          {ht('hermes.ci.edit_msg')}
        </label>
        <textarea
          id={`edit-${item.key}`}
          className="min-h-24 w-full resize-y rounded-lg border border-line-strong bg-surface px-3 py-2 text-base outline-none focus-visible:border-accent sm:text-sm"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditing(false);
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="mt-2 flex items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-fg-subtle">{ht(isLastEdit ? 'hermes.ci.sent_new' : 'hermes.ci.edit_branch')}</span>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            {ht('hermes.ci.cancel')}
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={!draft.trim()}>
            {ht('hermes.ci.send')}
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="group flex flex-col items-end gap-1">
      {item.images && item.images.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {item.images.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={src} alt={ht('hermes.ci.img_n', { n: i + 1 })} className="size-24 rounded-xl border border-line object-cover" />
          ))}
        </div>
      )}
      {item.files && item.files.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {item.files.map((f) => (
            <Badge key={f}>{f}</Badge>
          ))}
        </div>
      )}
      {item.text.trim() && (
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-hover px-4 py-2.5 text-[0.938rem] leading-relaxed whitespace-pre-wrap break-words text-fg">{item.text}</div>
      )}
      <div className={`${actionsCls} ${revealCls}`}>
        {item.ts && (
          <span className="tnum px-1 text-[11px] text-fg-subtle" title={absTime(item.ts)}>
            {relTime(item.ts)}
          </span>
        )}
        <CopyButton text={item.text} iconOnly className="ui-press h-7 min-w-7 justify-center rounded-md px-1.5 text-xs font-medium text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10" />
        {canEdit && (
          <ActionButton
            label={ht('hermes.ci.edit_resend')}
            onClick={() => {
              setDraft(item.text);
              setEditing(true);
            }}
          >
            <IconPencil size={14} />
            <span className="sr-only">Edit</span>
          </ActionButton>
        )}
      </div>
    </div>
  );
}

function AssistantMessage({
  item,
  isLast,
  canRegenerate,
  onRegenerate,
}: {
  item: Extract<Item, { kind: 'assistant' }>;
  isLast: boolean;
  canRegenerate: boolean;
  onRegenerate: () => void;
}) {
  // [[NEED_CREDENTIAL …]] is a machine marker for the portal: never shown raw.
  const text = useMemo(() => stripWorkspaceMarkers(stripNeedMarkers(item.text, !!item.streaming), !!item.streaming), [item.text, item.streaming]);
  return (
    <div className="group flex gap-3">
      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-fg text-[11px] font-semibold text-surface" aria-hidden="true">
        H
      </div>
      <div className="min-w-0 flex-1">
        {text.trim() ? <Markdown text={text} /> : !item.streaming ? <p className="text-sm text-fg-muted">{ht('hermes.ci.needs_cred')}</p> : null}
        {item.streaming && <span className="ml-0.5 inline-block h-4 w-[3px] animate-pulse rounded-sm bg-accent align-middle" aria-hidden="true" />}
        {!item.streaming && (
          <div className={`${actionsCls} mt-1 -ml-2 ${isLast ? 'opacity-100' : revealCls}`}>
            <CopyButton text={text} iconOnly className="ui-press h-7 min-w-7 justify-center rounded-md px-1.5 text-xs font-medium text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10" />
            {canRegenerate && (
              <ActionButton label={ht('hermes.ci.regen')} onClick={onRegenerate}>
                <IconRefresh size={14} />
                <span className="sr-only">{ht('hermes.ci.redo')}</span>
              </ActionButton>
            )}
            <span className="tnum flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-fg-subtle">
              {item.ts && <span title={absTime(item.ts)}>{relTime(item.ts)}</span>}
              {item.model && (
                <span className="font-mono" title={`Model: ${item.model}`}>
                  {shortModel(item.model)}
                </span>
              )}
              {item.durationMs ? <span title={ht('hermes.ci.duration')}>{fmtDuration(item.durationMs)}</span> : null}
              {item.usage && (item.usage.input || item.usage.output) ? (
                <span className="inline-flex items-center gap-1.5" title={ht('hermes.ci.tokens')}>
                  <span className="inline-flex items-center"><IconArrowUp size={11} />{fmtTokens(item.usage.input)}</span>
                  <span className="inline-flex items-center"><IconArrowDown size={11} />{fmtTokens(item.usage.output)}</span>
                </span>
              ) : null}
              {item.usage?.costUsd ? <span title={ht('hermes.ci.cost')}>≈ ${item.usage.costUsd < 0.01 ? item.usage.costUsd.toFixed(4) : item.usage.costUsd.toFixed(2)}</span> : null}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

type AnswerFn = (key: string, runId: string, choice: string, requestId?: string) => Promise<boolean>;

function ApprovalCard({ item, onAnswer }: { item: Extract<Item, { kind: 'approval' }>; onAnswer: AnswerFn }) {
  const [busy, setBusy] = useState<string | null>(null);
  // Safe choice first: "Tolak" leads in DOM and tab order.
  const choices = useMemo(() => [...item.choices].sort((x, y) => (x === 'deny' ? -1 : 0) - (y === 'deny' ? -1 : 0)), [item.choices]);
  const answered = item.answered;
  return (
    <div className="rounded-xl border border-amber-300/70 bg-amber-50 p-3.5 text-sm shadow-[inset_3px_0_0_#f59e0b]" role="group" aria-label={ht('hermes.ci.appr_aria')}>
      <div className="font-medium text-amber-950">{ht('hermes.ci.appr_title')}</div>
      {item.description && <p className="mt-1 text-xs text-amber-900">{item.description}</p>}
      {item.command && <pre className="scroll-thin mt-2 max-h-40 overflow-auto rounded-lg bg-surface p-2.5 font-mono text-[11.5px] whitespace-pre-wrap break-all">{item.command}</pre>}
      {answered ? (
        <p className="mt-2 text-xs font-semibold text-amber-900">{ht('hermes.ci.answered', { choice: CHOICE_LABEL[answered] ?? answered })}</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {choices.map((c) => (
            <Button
              key={c}
              size="sm"
              disabled={busy !== null}
              loading={busy === c}
              variant={c === 'deny' ? 'danger' : c === 'once' ? 'dark' : 'secondary'}
              onClick={async () => {
                setBusy(c);
                const ok = await onAnswer(item.key, item.runId, c, item.requestId);
                if (!ok) setBusy(null);
              }}
            >
              {CHOICE_LABEL[c] ?? c}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function ClarifyCard({
  item,
  onAnswer,
}: {
  item: Extract<Item, { kind: 'clarify' }>;
  onAnswer: (runId: string, requestId: string, answer: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (ans: string) => {
    const t = ans.trim();
    if (!t || busy) return;
    setBusy(true);
    const ok = await onAnswer(item.runId, item.requestId, t);
    if (!ok) setBusy(false);
  };
  return (
    <div className="rounded-xl border border-amber-300/70 bg-amber-50 p-3.5 text-sm shadow-[inset_3px_0_0_#f59e0b]" role="group" aria-label={ht('hermes.tr.q_aria')}>
      <div className="text-xs font-medium text-amber-900">{ht('hermes.ci.needs_answer')}</div>
      <p className="mt-1 font-medium text-fg text-pretty">{item.question}</p>
      {item.answered ? (
        <p className="mt-2 text-xs font-semibold text-amber-900">Dijawab: {item.answered.slice(0, 300)}</p>
      ) : (
        <>
          {item.choices && item.choices.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {item.choices.map((c) => (
                <Button key={c} size="sm" disabled={busy} onClick={() => void send(c)}>
                  {c}
                </Button>
              ))}
            </div>
          )}
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            <label className="sr-only" htmlFor={`clar-${item.key}`}>
              {ht('hermes.ci.your_answer')}
            </label>
            <input id={`clar-${item.key}`} className="h-9 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 text-base outline-none focus-visible:border-accent sm:text-sm [@media(pointer:coarse)]:h-11" value={text} onChange={(e) => setText(e.target.value)} placeholder={ht('hermes.ci.type_answer')} disabled={busy} />
            <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!text.trim()}>
              {ht('hermes.ci.send')}
            </Button>
          </form>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- list
export default function ChatItems({
  items,
  streaming,
  readOnly,
  onEditResend,
  onRegenerate,
  onApprove,
  onClarify,
}: {
  items: Item[];
  streaming: boolean;
  readOnly: boolean;
  onEditResend: (text: string, key: string) => void;
  onRegenerate: () => void;
  onApprove: AnswerFn;
  onClarify: (runId: string, requestId: string, answer: string) => Promise<boolean>;
}) {
  let lastUser = -1;
  let lastAssistant = -1;
  items.forEach((it, i) => {
    if (it.kind === 'user') lastUser = i;
    if (it.kind === 'assistant') lastAssistant = i;
  });
  // Last browser URL before each browser_vault call (to name the site in credential cards).
  const ctxUrls = new Map<string, string | null>();
  items.forEach((it, idx) => {
    if (it.kind === 'tool' && it.name === 'browser_vault') ctxUrls.set(it.key, lastBrowserUrl(items, idx - 1));
  });
  const out: ReactNode[] = [];
  let i = 0;
  while (i < items.length) {
    const it = items[i];
    if (!it) {
      i++;
      continue;
    }
    if (it.kind === 'tool' || it.kind === 'thinking') {
      const run: (ToolItem | ThinkingItem)[] = [];
      while (i < items.length) {
        const x = items[i];
        if (!x || (x.kind !== 'tool' && x.kind !== 'thinking')) break;
        run.push(x);
        i++;
      }
      const toolCount = run.filter((r) => r.kind === 'tool').length;
      if (toolCount >= 2) {
        out.push(<ActivityGroup key={`g-${run[0]?.key}`} items={run} ctxUrls={ctxUrls} />);
      } else {
        for (const r of run) out.push(r.kind === 'tool' ? <ToolCard key={r.key} item={r} ctxUrl={ctxUrls.get(r.key) ?? null} /> : <ThinkingBlock key={r.key} item={r} />);
      }
      continue;
    }
    const idx = i;
    i++;
    switch (it.kind) {
      case 'user':
        out.push(<UserMessage key={it.key} item={it} canEdit={!streaming && !readOnly && (idx === lastUser || /^h\d+$/.test(it.key))} isLastEdit={idx === lastUser} onEditResend={onEditResend} />);
        break;
      case 'assistant':
        out.push(
          <AssistantMessage
            key={it.key}
            item={it}
            isLast={idx === lastAssistant}
            canRegenerate={!streaming && !readOnly && idx === lastAssistant && lastUser !== -1 && lastAssistant > lastUser}
            onRegenerate={onRegenerate}
          />,
        );
        if (idx === lastAssistant && !it.streaming && !readOnly) {
          const need = credNeedFromText(it.text);
          if (need) out.push(<CredentialNeedCard key={`cred-${it.key}`} need={need} cardKey={it.key} />);
        }
        break;
      case 'approval':
        out.push(<ApprovalCard key={it.key} item={it} onAnswer={onApprove} />);
        break;
      case 'clarify':
        out.push(<ClarifyCard key={it.key} item={it} onAnswer={onClarify} />);
        break;
      case 'notice':
        out.push(
          <p
            key={it.key}
            className={cn('rounded-lg px-3 py-2 text-[13px] text-pretty', it.tone === 'error' ? 'bg-brand-50 text-brand-800 shadow-[inset_3px_0_0_var(--accent)]' : 'bg-sunken text-fg-muted')}
            role={it.tone === 'error' ? 'alert' : undefined}
          >
            {it.text}
          </p>,
        );
        break;
      default:
        break;
    }
  }
  return <>{out}</>;
}

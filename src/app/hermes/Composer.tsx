'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { SendMode } from '@/lib/hermes-run-types';
import { IconArrowUp, IconButton, IconChevronDown, IconPaperclip, IconStop, IconX, MenuItem, Popover, cn } from '@/components/ui';
import { ht } from './i18n-helper';

export const MAX_TYPED = 32_000;
const MAX_IMAGES = 4;
const MAX_TEXT_FILES = 4;
const MAX_TEXT_FILE_BYTES = 200 * 1024;
const MAX_IMAGE_SIDE = 1600;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|toml|ini|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|sql|cs|go|rs|java|kt|c|h|cpp|hpp|php|rb|env|conf|cfg)$/i;

interface Attachment {
  id: string;
  kind: 'image' | 'text';
  name: string;
  dataUrl?: string;
  text?: string;
  size: number;
}

export interface OutgoingMessage {
  text: string; // typed text + inlined text files
  display: string; // typed text only (shown in the bubble)
  images: string[];
  files: string[];
}

export interface SlashChoice {
  id: string;
  label: string;
  hint?: string;
  current?: boolean;
  run: () => void;
}

export interface SlashCommand {
  id: string;
  label: string; // typed after "/"
  hint: string;
  group?: string;
  /** runs immediately when picked */
  run?: () => void;
  /** replaces the "/query" with text */
  insert?: string;
  /** second-level list ("/model " -> models) */
  choices?: () => SlashChoice[];
  /** free-text argument ("/title my name") */
  arg?: { hint: string; run: (text: string) => void };
}

interface MenuItemData {
  key: string;
  title: string;
  hint: string;
  group?: string;
  current?: boolean;
  pick: () => void;
}

/** The "/query" or "@query" token that ends at the caret ("/" only as the first token, "@" after whitespace). */
function tokenAtCaret(value: string, caret: number): { trigger: '/' | '@'; query: string; start: number } | null {
  const m = /(^|\s)([/@])([^\s]*)$/.exec(value.slice(0, caret));
  if (!m) return null;
  const trigger = m[2] as '/' | '@';
  const start = m.index + m[1]!.length;
  if (trigger === '/' && start !== 0) return null;
  return { trigger, query: m[3] ?? '', start };
}

export interface QueuedChip {
  runId: string;
  label: string;
}

type BusyMode = Exclude<SendMode, 'auto'>;
const BUSY_MODES: { id: BusyMode; label: string; hint: string }[] = [
  { id: 'steer', get label() { return ht('hermes.cp.steer'); }, get hint() { return ht('hermes.cp.steer_h'); } },
  { id: 'queue', get label() { return ht('hermes.cp.queue'); }, get hint() { return ht('hermes.cp.queue_h'); } },
  { id: 'interrupt', get label() { return ht('hermes.cp.int'); }, get hint() { return ht('hermes.cp.int_h'); } },
];
const MODE_KEY = 'hermes-send-mode-v2';

function readMode(): BusyMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === 'queue' || v === 'interrupt' || v === 'steer' ? v : 'steer';
  } catch {
    return 'steer';
  }
}

let aid = 0;

async function readImage(file: File): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('read'));
    fr.readAsDataURL(file);
  });
  if (file.type === 'image/gif' && file.size < 1.5 * 1024 * 1024) return raw;
  // Downscale + re-encode as JPEG so a phone photo stays well under the gateway's body limit.
  const img = new Image();
  img.src = raw;
  await img.decode();
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && file.size < 900 * 1024 && /^image\/(png|jpeg|webp)$/.test(file.type)) return raw;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = c.getContext('2d');
  if (!ctx) return raw;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

export default function Composer({
  value,
  onChange,
  onSend,
  onStop,
  runActive,
  stopping,
  queued,
  onCancelQueued,
  disabled,
  placeholder,
  textareaRef,
  leftTools,
  commands = [],
  onSlashOpen,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: (m: OutgoingMessage, mode: SendMode) => void;
  onStop: () => void;
  /** a run of this session is active: the primary action becomes steer/queue/interrupt */
  runActive: boolean;
  stopping?: boolean;
  queued: QueuedChip[];
  onCancelQueued: (runId: string) => void;
  disabled?: boolean;
  placeholder: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  leftTools?: ReactNode;
  commands?: SlashCommand[];
  /** the slash menu opened: lazy-load data for choices (models...) */
  onSlashOpen?: () => void;
}) {
  const [busyMode, setBusyMode] = useState<BusyMode>('steer');
  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
  useEffect(() => setBusyMode(readMode()), []);
  const chooseMode = (m: BusyMode) => {
    setBusyMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* storage blocked */
    }
    textareaRef.current?.focus();
  };
  const modeLabel = BUSY_MODES.find((m) => m.id === busyMode)?.label ?? 'Arahkan';
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // "/" commands and "@" file mentions
  const [caret, setCaret] = useState(0);
  const [menuIdx, setMenuIdx] = useState(0);
  const [menuOff, setMenuOff] = useState(false);
  const [files, setFiles] = useState<{ rel: string; name: string }[] | null>(null);
  const head = value.slice(0, caret);
  const slash = menuOff || value.includes('\n') ? null : /^\/(\S*)(?: (.*))?$/.exec(head);
  const tok = menuOff || slash ? null : tokenAtCaret(value, caret);
  const wantFiles = tok?.trigger === '@';
  const slashOpen = !!slash;
  useEffect(() => {
    if (slashOpen) onSlashOpen?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per menu opening, not per callback identity
  }, [slashOpen]);
  useEffect(() => {
    if (!wantFiles || files) return;
    const ctl = new AbortController();
    fetch('/api/hermes/files', { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { items?: { rel?: string; name?: string }[] } | null) => setFiles((d?.items ?? []).filter((x) => x.rel).map((x) => ({ rel: String(x.rel), name: String(x.name ?? x.rel) }))))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [wantFiles, files]);
  const focusAt = (pos: number) => {
    setCaret(pos);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(pos, pos);
      }
    });
  };
  const replaceToken = (text: string) => {
    if (!tok) return;
    onChange(value.slice(0, tok.start) + text + value.slice(caret));
    focusAt(tok.start + text.length);
  };
  const setText = (text: string) => {
    onChange(text);
    focusAt(text.length);
  };
  const clearAnd = (fn: () => void) => {
    onChange('');
    setCaret(0);
    fn();
  };
  let menu: MenuItemData[] = [];
  if (slash) {
    const name = (slash[1] ?? '').toLowerCase();
    const q = (slash[2] ?? '').trim().toLowerCase();
    const cmd = slash[2] !== undefined ? commands.find((c) => c.label === name && (c.choices || c.arg)) : undefined;
    if (cmd?.choices) {
      menu = cmd
        .choices()
        .filter((c) => !q || c.label.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q))
        .slice(0, 60)
        .map((c) => ({ key: c.id, title: c.label, hint: c.hint ?? '', current: c.current, pick: () => clearAnd(c.run) }));
    } else if (cmd?.arg && q) {
      const a = cmd.arg;
      menu = [{ key: cmd.id, title: `/${cmd.label} ${(slash[2] ?? '').trim()}`, hint: a.hint, pick: () => clearAnd(() => a.run((slash[2] ?? '').trim())) }];
    } else if (slash[2] === undefined) {
      menu = commands
        .filter((c) => c.label.toLowerCase().startsWith(name))
        .map((c) => ({
          key: c.id,
          title: `/${c.label}${c.arg ? ` <${c.arg.hint}>` : ''}`,
          hint: c.hint,
          group: c.group,
          pick: () => {
            if (c.choices || c.arg) setText(`/${c.label} `);
            else if (c.run) clearAnd(c.run);
            else setText(c.insert ?? '');
          },
        }));
    }
  } else if (tok) {
    menu = (files ?? [])
      .filter((f) => f.rel.toLowerCase().includes(tok.query.toLowerCase()))
      .slice(0, 8)
      .map((f) => ({ key: f.rel, title: `@${f.rel}`, hint: f.name, pick: () => replaceToken(`@${f.rel} `) }));
  }
  const menuOpen = menu.length > 0;
  const sel = Math.min(menuIdx, Math.max(0, menu.length - 1));

  // auto-grow
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(240, ta.scrollHeight)}px`;
  }, [value, textareaRef]);

  const flashErr = (m: string) => {
    setErr(m);
    setTimeout(() => setErr((cur) => (cur === m ? null : cur)), 5000);
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    for (const f of list) {
      if (f.type.startsWith('image/')) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) {
          flashErr(ht('hermes.cp.e_format', { name: f.name }));
          continue;
        }
        if (atts.filter((a) => a.kind === 'image').length >= MAX_IMAGES) {
          flashErr(ht('hermes.cp.e_max_img', { n: MAX_IMAGES }));
          break;
        }
        try {
          const dataUrl = await readImage(f);
          setAtts((p) => (p.filter((a) => a.kind === 'image').length >= MAX_IMAGES ? p : [...p, { id: `a${aid++}`, kind: 'image', name: f.name || 'gambar', dataUrl, size: dataUrl.length }]));
        } catch {
          flashErr(ht('hermes.cp.e_img_read', { name: f.name }));
        }
      } else if (TEXT_EXT.test(f.name) || f.type.startsWith('text/') || f.type === 'application/json') {
        if (f.size > MAX_TEXT_FILE_BYTES) {
          flashErr(ht('hermes.cp.e_big', { name: f.name }));
          continue;
        }
        if (atts.filter((a) => a.kind === 'text').length >= MAX_TEXT_FILES) {
          flashErr(ht('hermes.cp.e_max_txt', { n: MAX_TEXT_FILES }));
          break;
        }
        try {
          const text = await f.text();
          setAtts((p) => [...p, { id: `a${aid++}`, kind: 'text', name: f.name, text, size: f.size }]);
        } catch {
          flashErr(ht('hermes.cp.e_read', { name: f.name }));
        }
      } else {
        flashErr(ht('hermes.cp.e_type', { name: f.name }));
      }
    }
  };

  const typedLen = value.length;
  const tooLong = typedLen > MAX_TYPED;
  const canSend = !disabled && !tooLong && (value.trim().length > 0 || atts.length > 0);

  const submit = () => {
    if (!canSend) return;
    const texts = atts.filter((a) => a.kind === 'text');
    let text = value.trim();
    for (const t of texts) {
      const fence = t.text?.includes('```') ? '~~~~' : '```';
      text += `\n\n--- Lampiran: ${t.name} ---\n${fence}\n${t.text ?? ''}\n${fence}`;
    }
    const images = atts.filter((a) => a.kind === 'image').map((a) => a.dataUrl ?? '');
    // Steering is text-only: a message with pictures is queued instead.
    const mode: SendMode = !runActive ? 'auto' : busyMode === 'steer' && images.length ? 'queue' : busyMode;
    onSend({ text: text.trim(), display: value.trim(), images, files: texts.map((t) => t.name) }, mode);
    setAtts([]);
  };

  return (
    <form
      className={cn(
        'relative mx-auto max-w-3xl rounded-2xl border bg-surface shadow-[0_1px_2px_rgb(10_10_10/0.04)] transition-[border-color,box-shadow] duration-150',
        'focus-within:border-line-strong focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_14%,transparent),0_1px_2px_rgb(10_10_10/0.04)]',
        drag ? 'border-accent' : 'border-line-strong',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDrag(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      {queued.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 px-3 pt-3" aria-label={ht('hermes.cp.queued_list')}>
          {queued.map((q) => (
            <li key={q.runId} className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-sunken py-0.5 pr-0.5 pl-3 text-xs text-fg-muted">
              <span className="shrink-0 font-medium text-fg-subtle">{ht('hermes.cp.queued')}</span>
              <span className="max-w-[16rem] truncate">{q.label}</span>
              <button
                type="button"
                className="ui-press flex size-8 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-press hover:text-fg [@media(pointer:coarse)]:size-10"
                onClick={() => onCancelQueued(q.runId)}
                aria-label={ht('hermes.cp.cancel_q', { label: q.label })}
              >
                <IconX size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {atts.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label={ht('hermes.cp.attachments')}>
          {atts.map((a) => (
            <li key={a.id} className="relative">
              {a.kind === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.dataUrl} alt={a.name} className="size-16 rounded-lg border border-line object-cover" />
              ) : (
                <div className="flex h-16 max-w-[11rem] flex-col justify-center rounded-lg border border-line bg-sunken px-2 text-xs">
                  <span className="truncate font-medium">{a.name}</span>
                  <span className="text-fg-subtle">{Math.max(1, Math.round(a.size / 1024))} KB · teks</span>
                </div>
              )}
              <button
                type="button"
                className="ui-press absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full bg-fg text-surface shadow [@media(pointer:coarse)]:size-8"
                onClick={() => setAtts((p) => p.filter((x) => x.id !== a.id))}
                aria-label={ht('hermes.cp.rm_att', { name: a.name })}
              >
                <IconX size={13} strokeWidth={2.25} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {menuOpen && (
        <ul role="listbox" aria-label={slash ? ht('hermes.cp.menu_cmd') : ht('hermes.cp.menu_files')} className="absolute right-2 bottom-full left-2 z-20 mb-1 max-h-60 overflow-auto rounded-xl border border-line-strong bg-surface p-1 shadow-pop">
          {menu.map((m, i) => (
            <li key={m.key} role="option" aria-selected={i === sel}>
              {m.group && m.group !== menu[i - 1]?.group && <div className="px-3 pt-1.5 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{m.group}</div>}
              <button
                type="button"
                className={cn('flex w-full items-baseline gap-2 rounded-lg px-3 py-1.5 text-left text-sm', i === sel ? 'bg-hover' : 'hover:bg-hover')}
                onMouseDown={(e) => {
                  e.preventDefault();
                  m.pick();
                }}
                onMouseEnter={() => setMenuIdx(i)}
              >
                <span className="font-medium text-fg">{m.title}</span>
                {m.current && <span className="text-xs text-accent">&#10003;</span>}
                <span className="truncate text-xs text-fg-subtle">{m.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <label htmlFor="hermes-input" className="sr-only">
        {ht('hermes.cp.msg_for')}
      </label>
      <textarea
        id="hermes-input"
        ref={textareaRef}
        rows={1}
        className="block max-h-[240px] min-h-[52px] w-full resize-none rounded-2xl bg-transparent px-4 pt-3.5 pb-1 text-base leading-6 text-fg outline-none placeholder:text-fg-subtle sm:text-[0.938rem]"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setMenuOff(false);
          setMenuIdx(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onKeyDown={(e) => {
          if (menuOpen && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setMenuIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              menu[sel]?.pick();
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setMenuOff(true);
              return;
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            // On touch keyboards Enter inserts a newline; the send button sends.
            if (window.matchMedia('(pointer: coarse)').matches && !e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            submit();
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
        disabled={disabled}
        enterKeyHint="send"
        aria-describedby="hermes-composer-hint"
      />
      <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.json,.log,.yaml,.yml,.xml,.html,.css,.js,.ts,.tsx,.py,.ps1,.sh,.sql,text/*"
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <IconButton
          aria-label={ht('hermes.cp.attach')}
          icon={<IconPaperclip size={18} />}
          onClick={() => fileRef.current?.click()}
          disabled={disabled}
          tooltipPlacement="top"
        />
        {leftTools}
        <span id="hermes-composer-hint" className={`tnum ml-auto px-1 text-[11px] ${tooLong ? 'font-semibold text-brand-700' : 'text-fg-subtle'}`}>
          {typedLen > 1500 ? `${typedLen.toLocaleString(ht('hermes.loc'))} / ${MAX_TYPED.toLocaleString(ht('hermes.loc'))}` : <span className="hidden sm:inline">{runActive ? ht('hermes.cp.enter_mode', { mode: modeLabel.toLowerCase() }) : ht('hermes.cp.enter_send')}</span>}
        </span>
        {runActive && (
          <IconButton
            aria-label={ht('hermes.cp.stop_aria')}
            tooltip={ht('hermes.cp.stop_tip')}
            variant="dark"
            icon={<IconStop size={16} />}
            onClick={onStop}
            disabled={stopping}
            loading={stopping}
            tooltipPlacement="top"
            className="rounded-xl"
          />
        )}
        <div className="relative flex shrink-0">
          <button
            type="submit"
            className={cn(
              'ui-press flex h-9 items-center justify-center bg-accent text-white hover:bg-brand-700 disabled:bg-hover disabled:text-fg-subtle [@media(pointer:coarse)]:h-11',
              runActive ? 'gap-1 rounded-l-xl px-3 text-xs font-medium' : 'w-9 rounded-xl [@media(pointer:coarse)]:w-11',
            )}
            disabled={!canSend}
            aria-label={runActive ? ht('hermes.cp.send_mode_aria', { mode: modeLabel }) : ht('hermes.cp.send')}
            title={runActive ? BUSY_MODES.find((m) => m.id === busyMode)?.hint : ht('hermes.cp.send_tip')}
          >
            {runActive ? <span className="whitespace-nowrap">{modeLabel}</span> : <IconArrowUp size={18} strokeWidth={2.25} />}
          </button>
          {runActive && (
            <Popover
              placement="top-end"
              label={ht('hermes.cp.how')}
              trigger={(t) => (
                <button
                  {...t}
                  type="button"
                  className="ui-press flex h-9 w-8 items-center justify-center rounded-r-xl border-l border-white/25 bg-accent text-white hover:bg-brand-700 [@media(pointer:coarse)]:h-11"
                  aria-label={ht('hermes.cp.pick_how')}
                >
                  <IconChevronDown size={15} strokeWidth={2.25} />
                </button>
              )}
              className="w-64"
            >
              {({ close }) => (
                <>
                  {BUSY_MODES.map((m) => (
                    <MenuItem
                      key={m.id}
                      radio
                      checked={busyMode === m.id}
                      hint={m.hint}
                      onClick={() => {
                        chooseMode(m.id);
                        close();
                      }}
                    >
                      {m.label}
                    </MenuItem>
                  ))}
                </>
              )}
            </Popover>
          )}
        </div>
      </div>
      {err && (
        <p className="px-4 pb-2 text-xs text-brand-700" role="alert">
          {err}
        </p>
      )}
      {drag && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl bg-surface/85 text-sm font-medium text-accent backdrop-blur-[2px]">
          {ht('hermes.cp.drop')}
        </div>
      )}
    </form>
  );
}

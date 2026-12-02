'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RunStatus, SidebarSession } from '@/lib/hermes-run-types';
import { Badge, Button, Dialog, IconArchive, IconCheck, IconCopy, IconDownload, IconFork, IconHourglass, IconLoader, IconMore, IconPencil, IconPin, IconPlus, IconSearch, IconTrash, IconX, IconXCircle, Input, Kbd, Switch, cn, toast } from '@/components/ui';
import NotificationToggle from './NotificationToggle';
import { filterSessions, groupSidebarSessions, relTimeMs, toMs } from './sidebar-utils';

import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';

const GROUP_KEY: Record<string, MessageKey> = {
  Disematkan: 'hermes.sb.g.pinned',
  'Hari ini': 'hermes.sb.g.today',
  Kemarin: 'hermes.sb.g.yesterday',
  '7 hari terakhir': 'hermes.sb.g.week',
  'Lebih lama': 'hermes.sb.g.older',
  Arsip: 'hermes.sb.g.archive',
};

export interface SessionSidebarProps {
  sessions: SidebarSession[];
  currentId: string | null;
  runStatusBySession: Record<string, RunStatus | undefined>;
  unreadBySession: Record<string, boolean>;
  loading: boolean;
  onSelect(id: string): void;
  onNewChat(): void;
  onRename(id: string, title: string): Promise<void>;
  /** Soft delete (the parent shows an Undo toast and calls the API after the undo window). */
  onDelete(ids: string[]): void;
  onPin(id: string, pinned: boolean): Promise<void>;
  onArchive(id: string, archived: boolean): Promise<void>;
  onFork(id: string): Promise<void>;
  onExport(id: string, format: 'md' | 'json'): void;
  showArchived: boolean;
  onToggleArchived(): void;
  allSources: boolean;
  onToggleAllSources(): void;
  className?: string;
  /** Pinned permanent "Main" session (Hermes Workspace). Omit to hide the card. */
  main?: { exists: boolean; unread: number; running: boolean; active: boolean };
  onOpenMain?: () => void;
}

const shortModel = (m?: string | null) => {
  if (!m) return '';
  const s = m.includes('::') ? (m.split('::').pop() ?? m) : (m.split('/').pop() ?? m);
  return s.length > 22 ? `${s.slice(0, 20)}…` : s;
};

const isEditable = (s: SidebarSession) => !s.source || s.source === 'api_server';

/** True on touch-first devices (phones/tablets): always-visible kebab, bottom-sheet menu. */
function useCoarsePointer() {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia('(pointer: coarse)');
      mq.addEventListener('change', cb);
      return () => mq.removeEventListener('change', cb);
    },
    () => window.matchMedia('(pointer: coarse)').matches,
    () => false,
  );
}

function StatusBadge({ status, unread }: { status?: RunStatus; unread?: boolean }) {
  const tr = useT();
  if (status === 'running' || status === 'stopping') {
    return (
      <span className="inline-flex shrink-0 items-center text-info" title={tr('hermes.sb.running')}>
        <IconLoader size={14} className="ui-spin" />
        <span className="sr-only">{tr('hermes.sb.running')}</span>
      </span>
    );
  }
  if (status === 'queued') {
    return (
      <span className="inline-flex shrink-0 items-center text-fg-subtle" title={tr('hermes.sb.queued')}>
        <IconHourglass size={14} />
        <span className="sr-only">{tr('hermes.sb.queued')}</span>
      </span>
    );
  }
  if (status === 'waiting_approval' || status === 'waiting_input') {
    return (
      <Badge tone="warn" dot live className="h-[18px] shrink-0 px-1.5 text-[10.5px]">
        {tr('hermes.sb.needs_input')}
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex shrink-0 items-center text-accent" title={tr('hermes.sb.failed')}>
        <IconXCircle size={14} />
        <span className="sr-only">{tr('hermes.sb.failed')}</span>
      </span>
    );
  }
  if (unread) {
    return (
      <span className="inline-flex shrink-0 items-center" title={tr('hermes.sb.done_unread')}>
        <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />
        <span className="sr-only">{tr('hermes.sb.done_unread')}</span>
      </span>
    );
  }
  return null;
}

function Row({
  s,
  active,
  status,
  unread,
  menuOpen,
  setMenuOpen,
  coarse,
  selecting,
  selected,
  onToggleSelect,
  onStartSelect,
  p,
}: {
  s: SidebarSession;
  active: boolean;
  status?: RunStatus;
  unread: boolean;
  menuOpen: boolean;
  setMenuOpen: (v: boolean) => void;
  coarse: boolean;
  selecting: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onStartSelect: () => void;
  p: SessionSidebarProps;
}) {
  const tr = useT();
  const [mode, setMode] = useState<'view' | 'rename'>('view');
  const [title, setTitle] = useState(s.title ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const kebabRef = useRef<HTMLButtonElement | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const longFired = useRef(false);
  const editable = isEditable(s);
  const popover = menuOpen && !coarse;

  useEffect(() => {
    if (!err) return;
    const t = setTimeout(() => setErr(''), 6000);
    return () => clearTimeout(t);
  }, [err]);

  useEffect(() => {
    if (!popover) return;
    const onDoc = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc);
    menuRef.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
    };
  }, [popover, setMenuOpen]);

  useEffect(() => () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
  }, []);

  const run = async (fn: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      after?.();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : tr('hermes.sb.fail_retry'));
    } finally {
      setBusy(false);
    }
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setMenuOpen(false);
      kebabRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }
  };

  // Long-press (touch) opens the action menu; the click that follows the release must not open the chat.
  const endPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
    pressStart.current = null;
  };
  const startPress = (e: React.TouchEvent) => {
    if (selecting) return;
    longFired.current = false;
    const t = e.touches[0];
    pressStart.current = t ? { x: t.clientX, y: t.clientY } : null;
    pressTimer.current = setTimeout(() => {
      longFired.current = true;
      pressTimer.current = null;
      try {
        navigator.vibrate?.(12);
      } catch {
        /* ignore */
      }
      setMenuOpen(true);
    }, 450);
  };
  const movePress = (e: React.TouchEvent) => {
    const t = e.touches[0];
    const o = pressStart.current;
    if (t && o && Math.hypot(t.clientX - o.x, t.clientY - o.y) < 10) return; // tiny jitter is fine, scrolling cancels
    endPress();
  };

  const label = s.title || tr('hermes.sb.untitled');
  const close = () => setMenuOpen(false);
  const copyLink = () => {
    const url = `${window.location.origin}/hermes?session=${encodeURIComponent(s.id)}`;
    navigator.clipboard.writeText(url).then(
      () => toast.ok(tr('hermes.sb.link_copied')),
      () => toast.error(tr('hermes.sb.link_fail')),
    );
  };
  const doArchive = () =>
    void run(async () => {
      const to = !s.archived;
      await p.onArchive(s.id, to);
      toast.show({ tone: 'ok', title: to ? tr('hermes.sb.archived') : tr('hermes.sb.restored'), action: { label: tr('hermes.sb.undo'), onClick: () => void p.onArchive(s.id, !to).catch(() => undefined) } }, 6000);
    });

  if (mode === 'rename') {
    return (
      <form
        className="flex flex-col gap-1.5 rounded-lg bg-surface p-2 shadow-pop"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) void run(() => p.onRename(s.id, title.trim()), () => setMode('view'));
        }}
      >
        <label htmlFor={`rn-${s.id}`} className="sr-only">
          {tr('hermes.sb.rename_label')}
        </label>
        <Input
          id={`rn-${s.id}`}
          value={title}
          maxLength={100}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setMode('view')}
        />
        {err && <p className="text-xs text-brand-700">{err}</p>}
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => setMode('view')}>
            {tr('hermes.sb.cancel')}
          </Button>
          <Button type="submit" variant="dark" size="sm" disabled={!title.trim() || busy}>
            {tr('hermes.sb.save')}
          </Button>
        </div>
      </form>
    );
  }

  const item = 'flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-fg hover:bg-hover focus:bg-hover focus:outline-none [&_svg]:text-fg-muted';
  const sheetItem = 'ui-press flex min-h-12 w-full items-center gap-3.5 rounded-xl px-3 text-left text-[15px] text-fg active:bg-press focus-visible:bg-hover focus-visible:outline-none [&_svg]:text-fg-muted';
  const danger = '!text-brand-700 hover:!bg-brand-50 [&_svg]:!text-brand-700';

  type Act = { key: string; label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean; hide?: boolean };
  const acts: Act[] = [
    { key: 'rename', label: tr('hermes.sb.a.rename'), icon: <IconPencil size={18} />, hide: !editable, onClick: () => { setTitle(s.title ?? ''); setMode('rename'); } },
    { key: 'pin', label: s.pinned ? tr('hermes.sb.a.unpin') : tr('hermes.sb.a.pin'), icon: <IconPin size={18} />, onClick: () => void run(() => p.onPin(s.id, !s.pinned)) },
    { key: 'archive', label: s.archived ? tr('hermes.sb.a.restore') : tr('hermes.sb.a.archive'), icon: <IconArchive size={18} />, onClick: doArchive },
    { key: 'fork', label: tr('hermes.sb.a.fork'), icon: <IconFork size={18} />, onClick: () => void run(() => p.onFork(s.id)) },
    { key: 'link', label: tr('hermes.sb.a.link'), icon: <IconCopy size={18} />, onClick: copyLink },
    { key: 'md', label: tr('hermes.sb.a.md'), icon: <IconDownload size={18} />, onClick: () => p.onExport(s.id, 'md') },
    { key: 'json', label: tr('hermes.sb.a.json'), icon: <IconDownload size={18} />, onClick: () => p.onExport(s.id, 'json') },
    { key: 'select', label: tr('hermes.sb.a.select'), icon: <IconCheck size={18} />, onClick: onStartSelect },
  ];
  const visible = acts.filter((a) => !a.hide);

  const rowCls = cn('ui-press group relative flex items-center rounded-lg', active ? 'bg-hover shadow-[inset_2px_0_0_var(--accent)]' : 'hover:bg-hover', selected && 'bg-brand-50 ring-1 ring-brand-200');

  return (
    <div>
      <div className={rowCls}>
        {selecting && (
          <span
            className={cn('ml-2 flex size-5 shrink-0 items-center justify-center rounded-md border', selected ? 'border-accent bg-accent text-white' : 'border-line-strong bg-surface')}
            aria-hidden="true"
          >
            {selected && <IconCheck size={14} />}
          </span>
        )}
        <button
          type="button"
          data-row-btn
          className={cn('min-h-11 min-w-0 flex-1 rounded-lg px-3 py-1.5 text-left lg:min-h-10', coarse && 'select-none [-webkit-touch-callout:none]')}
          aria-current={!selecting && active ? 'true' : undefined}
          role={selecting ? 'checkbox' : undefined}
          aria-checked={selecting ? selected : undefined}
          onClick={() => {
            if (longFired.current) {
              longFired.current = false;
              return;
            }
            if (selecting) onToggleSelect();
            else p.onSelect(s.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (!selecting) setMenuOpen(true);
          }}
          onTouchStart={startPress}
          onTouchEnd={endPress}
          onTouchMove={movePress}
          onTouchCancel={endPress}
          title={`${label}${s.model ? `\nModel: ${s.model}` : ''}`}
        >
          <div className="flex items-center gap-1.5">
            {s.pinned && <IconPin size={12} className="shrink-0 text-accent" aria-label={tr('hermes.sb.pinned_aria')} />}
            <span className={`min-w-0 flex-1 truncate text-sm ${active ? 'font-medium text-fg' : 'text-fg'} ${s.archived ? 'italic opacity-70' : ''}`}>{label}</span>
            <StatusBadge status={status} unread={unread && !active} />
          </div>
          <div className="mt-px flex items-center gap-1.5 truncate text-[11px] text-fg-subtle">
            <span className="tnum">{relTimeMs(toMs(s.lastActive))}</span>
            {s.model && <span className="truncate font-mono">{shortModel(s.model)}</span>}
            {s.source && s.source !== 'api_server' && <Badge className="h-4 px-1 text-[10px]">{s.source}</Badge>}
          </div>
        </button>
        {!selecting && (
          <div ref={menuRef} className="relative shrink-0 pr-1" onKeyDown={popover ? onMenuKey : undefined}>
            <button
              ref={kebabRef}
              type="button"
              className={cn(
                'ui-press flex items-center justify-center rounded-lg text-fg-muted hover:bg-press hover:text-fg focus-visible:opacity-100',
                coarse ? 'size-11' : 'size-8 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
              )}
              style={menuOpen ? { opacity: 1 } : undefined}
              aria-haspopup={coarse ? 'dialog' : 'menu'}
              aria-expanded={menuOpen}
              aria-label={tr('hermes.sb.opts_n', { label })}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <IconMore size={18} />
            </button>
            {popover && (
              <div role="menu" className="absolute top-full right-1 z-30 mt-1 w-52 rounded-xl bg-surface p-1 text-sm shadow-pop">
                {visible.map((a) => (
                  <button key={a.key} type="button" role="menuitem" className={item} onClick={() => { close(); a.onClick(); }}>
                    {a.icon}
                    {a.label}
                  </button>
                ))}
                {editable && (
                  <>
                    <div role="separator" className="my-1 h-px bg-line" />
                    <button type="button" role="menuitem" className={cn(item, danger)} onClick={() => { close(); p.onDelete([s.id]); }}>
                      <IconTrash size={18} />
                      {tr('hermes.sb.delete')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {menuOpen && coarse && (
        <Dialog onClose={close} title={tr('hermes.sb.opts_title')} description={<span className="line-clamp-2">{label}</span>}>
          <div role="menu" aria-label={tr('hermes.sb.opts_n', { label })} className="-mx-2 flex flex-col gap-0.5">
            {visible.map((a) => (
              <button key={a.key} type="button" role="menuitem" className={sheetItem} onClick={() => { close(); a.onClick(); }}>
                {a.icon}
                {a.label}
              </button>
            ))}
            {editable && (
              <>
                <div role="separator" className="my-1.5 h-px bg-line" />
                <button type="button" role="menuitem" className={cn(sheetItem, danger)} onClick={() => { close(); p.onDelete([s.id]); }}>
                  <IconTrash size={18} />
                  {tr('hermes.sb.delete')}
                </button>
              </>
            )}
          </div>
        </Dialog>
      )}
      {err && (
        <p className="px-3 pt-0.5 text-[11px] text-brand-700" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}

export default function SessionSidebar(props: SessionSidebarProps) {
  const tr = useT();
  const { sessions, currentId, runStatusBySession, unreadBySession, loading, showArchived, allSources } = props;
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [menuId, setMenuId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const listRef = useRef<HTMLElement | null>(null);
  const selectBtnRef = useRef<HTMLButtonElement | null>(null);
  const coarse = useCoarsePointer();

  useEffect(() => {
    const t = setTimeout(() => setDq(q), 180);
    return () => clearTimeout(t);
  }, [q]);

  const groups = useMemo(
    () => groupSidebarSessions(filterSessions(sessions, dq), { showArchived }),
    [sessions, dq, showArchived],
  );
  const visibleIds = useMemo(() => groups.flatMap((g) => g.sessions.map((x) => x.id)), [groups]);
  const byId = useMemo(() => new Map(sessions.map((x) => [x.id, x])), [sessions]);

  // forget ids that vanished (deleted elsewhere / soft-deleted)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setPicked((cur) => {
      const next = new Set([...cur].filter((id) => byId.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [byId]);

  const pickedIds = [...picked].filter((id) => byId.has(id));
  const deletable = pickedIds.filter((id) => {
    const x = byId.get(id);
    return !!x && isEditable(x);
  });
  const allPicked = visibleIds.length > 0 && visibleIds.every((id) => picked.has(id));

  const startSelect = (id?: string) => {
    setMenuId(null);
    setSelecting(true);
    setPicked(new Set(id ? [id] : []));
  };
  const stopSelect = () => {
    setSelecting(false);
    setPicked(new Set());
    setTimeout(() => selectBtnRef.current?.focus(), 0);
  };
  const toggle = (id: string) =>
    setPicked((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const bulkDelete = () => {
    if (!deletable.length) return;
    props.onDelete(deletable);
    stopSelect();
  };
  const bulkArchive = async () => {
    if (!pickedIds.length) return;
    const ids = pickedIds;
    const to = !showArchived; // archive when viewing the normal list, restore when viewing archives
    setBulkBusy(true);
    const res = await Promise.allSettled(ids.map((id) => props.onArchive(id, to)));
    setBulkBusy(false);
    const okIds = ids.filter((_, i) => res[i]?.status === 'fulfilled');
    if (okIds.length < ids.length) toast.error(tr('hermes.sb.bulk_fail', { n: ids.length - okIds.length }));
    if (okIds.length) {
      toast.show(
        {
          tone: 'ok',
          title: tr(to ? 'hermes.sb.bulk_archived' : 'hermes.sb.bulk_restored', { n: okIds.length }),
          action: { label: tr('hermes.sb.undo'), onClick: () => void Promise.allSettled(okIds.map((id) => props.onArchive(id, !to))) },
        },
        6000,
      );
    }
    stopSelect();
  };

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && selecting) {
      e.stopPropagation();
      stopSelect();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const t = e.target as HTMLElement;
    if (!t.hasAttribute('data-row-btn')) return;
    e.preventDefault();
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row-btn]') ?? [])];
    const i = rows.indexOf(t);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    rows[n]?.focus();
  };

  return (
    <div className={`flex h-full min-h-0 flex-col bg-sunken ${props.className ?? ''}`}>
      <div className="flex items-center gap-2 px-3 pt-3">
        <Button variant="primary" className="min-w-0 flex-1 justify-center" onClick={props.onNewChat} leading={<IconPlus size={16} />}>
          {tr('hermes.sb.new_chat')}
          <span className="ml-auto hidden gap-0.5 xl:flex" aria-hidden="true">
            <Kbd tone="dark">Shift</Kbd>
            <Kbd tone="dark">O</Kbd>
          </span>
        </Button>
        <Button
          ref={selectBtnRef}
          variant={selecting ? 'dark' : 'secondary'}
          className="shrink-0"
          aria-pressed={selecting}
          onClick={() => (selecting ? stopSelect() : startSelect())}
          disabled={!selecting && sessions.length === 0}
        >
          {selecting ? tr('hermes.sb.done') : tr('hermes.sb.select')}
        </Button>
      </div>
      {props.main && props.onOpenMain && (
        <div className="px-3 pt-2">
          <button
            type="button"
            onClick={props.onOpenMain}
            aria-current={props.main.active ? 'true' : undefined}
            className={cn(
              'ui-press group flex min-h-12 w-full items-center gap-3 rounded-lg border px-2.5 text-left',
              props.main.active ? 'border-transparent bg-fg text-surface' : 'border-line bg-surface text-fg hover:border-line-strong',
            )}
          >
            <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-md text-[13px] font-semibold', props.main.active ? 'bg-accent text-white' : 'bg-fg text-surface')} aria-hidden="true">
              M
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                Main
                <IconPin size={11} className={props.main.active ? 'text-white/60' : 'text-fg-subtle'} />
              </span>
              <span className={cn('block truncate text-[11px]', props.main.active ? 'text-white/65' : 'text-fg-subtle')}>
                {props.main.running ? tr('hermes.sb.main.running') : props.main.exists ? tr('hermes.sb.main.proactive') : tr('hermes.sb.main.start')}
              </span>
            </span>
            {props.main.unread > 0 && (
              <span className="tnum flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white" aria-label={tr('hermes.sb.new_msgs', { n: props.main.unread })}>
                {props.main.unread}
              </span>
            )}
          </button>
        </div>
      )}
      <div className="px-3 pt-2">
        <label htmlFor="hermes-session-search" className="sr-only">
          {tr('hermes.sb.search_label')}
        </label>
        <Input
          id="hermes-session-search"
          type="search"
          leading={<IconSearch size={15} />}
          inputSize="sm"
          placeholder={tr('hermes.sb.search_ph')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQ('');
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              listRef.current?.querySelector<HTMLElement>('[data-row-btn]')?.focus();
            }
          }}
          autoComplete="off"
        />
      </div>
      <nav ref={listRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-label={tr('hermes.sb.history')} onKeyDown={onListKey}>
        {groups.length === 0 && (
          loading ? (
          <div className="space-y-2 p-2" aria-label={tr('hermes.sb.loading')}>
            {[70, 90, 55, 80].map((w) => (
              <div key={w} className="ui-skel h-9" style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : (
          <p className="p-4 text-center text-sm text-balance text-fg-muted">{dq ? tr('hermes.sb.no_match') : tr('hermes.sb.empty')}</p>
        )
        )}
        {groups.map((g) => (
          <section key={g.label} className="mb-2" aria-label={tr(GROUP_KEY[g.label] ?? 'hermes.sb.g.older')}>
            <h3 className="px-3 pt-1 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{tr(GROUP_KEY[g.label] ?? 'hermes.sb.g.older')}</h3>
            <ul className="space-y-0.5">
              {g.sessions.map((s) => (
                <li key={s.id}>
                  <Row
                    s={s}
                    active={currentId === s.id}
                    status={runStatusBySession[s.id]}
                    unread={!!unreadBySession[s.id]}
                    menuOpen={menuId === s.id}
                    setMenuOpen={(v) => setMenuId(v ? s.id : null)}
                    coarse={coarse}
                    selecting={selecting}
                    selected={picked.has(s.id)}
                    onToggleSelect={() => toggle(s.id)}
                    onStartSelect={() => startSelect(s.id)}
                    p={props}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {selecting && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-1.5 border-t border-line bg-surface px-3 py-2 shadow-pop" role="toolbar" aria-label={tr('hermes.sb.bulk_actions')}>
          <span className="tnum mr-auto text-sm font-medium text-fg" aria-live="polite">
            {tr('hermes.sb.n_selected', { n: pickedIds.length })}
          </span>
          <Button variant="ghost" size="sm" onClick={() => setPicked(allPicked ? new Set() : new Set(visibleIds))}>
            {allPicked ? tr('hermes.sb.unpick_all') : tr('hermes.sb.pick_all')}
          </Button>
          <Button variant="secondary" size="sm" leading={<IconArchive size={15} />} disabled={!pickedIds.length || bulkBusy} loading={bulkBusy} onClick={() => void bulkArchive()}>
            {showArchived ? tr('hermes.sb.a.restore') : tr('hermes.sb.a.archive')}
          </Button>
          <Button variant="primary" size="sm" leading={<IconTrash size={15} />} disabled={!deletable.length} onClick={bulkDelete}>
            {tr('hermes.sb.delete')}{deletable.length ? ` (${deletable.length})` : ''}
          </Button>
          <Button variant="ghost" size="sm" aria-label={tr('hermes.sb.exit_select')} onClick={stopSelect} leading={<IconX size={15} />} />
        </div>
      )}
      <div className="space-y-1 border-t border-line px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Switch checked={showArchived} onChange={() => props.onToggleArchived()} label={<span className="text-xs text-fg-muted">{tr('hermes.sb.archive_sw')}</span>} />
          <Switch checked={allSources} onChange={() => props.onToggleAllSources()} label={<span className="text-xs text-fg-muted">{tr('hermes.sb.all_sources')}</span>} />
        </div>
        <NotificationToggle />
      </div>
    </div>
  );
}

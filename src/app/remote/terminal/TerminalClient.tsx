'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import '@xterm/xterm/css/xterm.css';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import {
  TermSession,
  probeCaps,
  type Caps,
  type ExtraKey,
  type FitAddonCtor,
  type ShellId,
  type TabMeta,
  type TabState,
  type TabStatus,
  type TerminalCtor,
} from './term-session';

const LS_TABS = 'portal.term.tabs.v1';
const LS_FONT = 'portal.term.font';
const LS_KEYS = 'portal.term.keys';
const FONT_MIN = 9;
const FONT_MAX = 28;
const TITLE_MAX = 40;

const SHELL_LABEL: Record<ShellId, string> = {
  powershell: 'PowerShell',
  cmd: 'Command Prompt',
  pwsh: 'PowerShell 7',
  bash: 'Bash',
  sh: 'sh',
};

const STATUS_TEXT: Record<TabStatus, MessageKey> = {
  connecting: 'terminal.status.connecting',
  connected: 'terminal.status.connected',
  reconnecting: 'terminal.status.reconnecting',
  disconnected: 'terminal.status.disconnected',
  exited: 'terminal.status.exited',
};

const STATUS_DOT: Record<TabStatus, string> = {
  connecting: 'bg-amber-400 animate-pulse',
  connected: 'bg-emerald-500',
  reconnecting: 'bg-amber-400 animate-pulse',
  disconnected: 'bg-brand-500',
  exited: 'bg-neutral-500',
};

function isShellId(v: unknown): v is ShellId {
  return v === 'powershell' || v === 'cmd' || v === 'pwsh' || v === 'bash' || v === 'sh';
}

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function lsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode / quota */
  }
}

function loadSavedTabs(): { tabs: TabMeta[]; active: string | null } {
  const raw = lsGet(LS_TABS);
  if (!raw) return { tabs: [], active: null };
  try {
    const j = JSON.parse(raw) as { tabs?: unknown; active?: unknown };
    const list = Array.isArray(j.tabs) ? j.tabs : [];
    const tabs: TabMeta[] = [];
    for (const t of list.slice(0, 8)) {
      if (!t || typeof t !== 'object') continue;
      const o = t as Record<string, unknown>;
      const key = o.key;
      const shell = o.shell;
      const title = o.title;
      if (typeof key !== 'string' || !isShellId(shell)) continue;
      tabs.push({
        key,
        id: typeof o.id === 'string' ? o.id : null,
        title: typeof title === 'string' && title.trim() ? title.slice(0, TITLE_MAX) : SHELL_LABEL[shell],
        shell,
        elevated: o.elevated === true,
      });
    }
    return { tabs, active: typeof j.active === 'string' ? j.active : null };
  } catch {
    return { tabs: [], active: null };
  }
}

/* ------------------------------------------------------------------ icons */
function Icon({ d, className = 'h-4 w-4' }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const I = {
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6 6 18M6 6l12 12',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  paste: 'M9 4h6v3H9zM8 5H5v16h14V5h-3',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
  refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  terminal: 'M4 17l6-6-6-6M12 19h8',
};

/* -------------------------------------------------------------- component */
export default function TerminalClient({ canElevate }: { canElevate: boolean }) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const sessionsRef = useRef<Map<string, TermSession>>(new Map());
  const ctorsRef = useRef<{ Terminal: TerminalCtor; FitAddon: FitAddonCtor } | null>(null);
  const latchRef = useRef<{ ctrl: boolean; alt: boolean }>({ ctrl: false, alt: false });
  const fontRef = useRef(14);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loaded, setLoaded] = useState(false);
  const [tabs, setTabs] = useState<TabState[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [caps, setCaps] = useState<Caps>({
    shells: [
      { id: 'powershell', label: 'PowerShell' },
      { id: 'cmd', label: 'Command Prompt' },
    ],
    elevated: { allowed: canElevate, available: false, reason: 'unknown' },
    maxTabs: 0, // 0 = unlimited
  });
  const capsAtRef = useRef(0);
  const [fontSize, setFontSize] = useState(14);
  const [showKeys, setShowKeys] = useState(false);
  const [ctrlLatch, setCtrlLatch] = useState(false);
  const [altLatch, setAltLatch] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Latest-value mirrors for stable callbacks and window listeners.
  const tabsRef = useRef<TabState[]>(tabs);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  tabsRef.current = tabs;
  const activeRef = useRef<string | null>(activeKey);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  activeRef.current = activeKey;

  const flash = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  }, []);

  const setLatch = useCallback((ctrl: boolean, alt: boolean) => {
    latchRef.current = { ctrl, alt };
    setCtrlLatch(ctrl);
    setAltLatch(alt);
  }, []);

  /** Applies on-screen Ctrl/Alt latches to the next typed character. */
  const transformInput = useCallback(
    (data: string): string => {
      const { ctrl, alt } = latchRef.current;
      if (!ctrl && !alt) return data;
      let out = data;
      if (ctrl && data.length === 1) {
        const c = data.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64);
        else if (data === ' ') out = '\x00';
        else if (data === '?') out = '\x7f';
      }
      if (alt) out = `\x1b${out}`;
      setLatch(false, false);
      return out;
    },
    [setLatch],
  );

  const onSessionChange = useCallback((key: string, patch: Partial<TabState>) => {
    setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }, []);

  const createSession = useCallback(
    (meta: TabMeta): TermSession | null => {
      const ctors = ctorsRef.current;
      const layer = layerRef.current;
      if (!ctors || !layer) return null;
      const s = new TermSession(meta, {
        parent: layer,
        Terminal: ctors.Terminal,
        FitAddon: ctors.FitAddon,
        fontSize: fontRef.current,
        onChange: onSessionChange,
        transformInput,
        t,
      });
      sessionsRef.current.set(meta.key, s);
      s.connect();
      return s;
    },
    [onSessionChange, transformInput, t],
  );

  const refreshCaps = useCallback(async (force = false) => {
    if (!force && Date.now() - capsAtRef.current < 10_000) return;
    capsAtRef.current = Date.now();
    const c = await probeCaps();
    if (c) setCaps(c);
  }, []);

  const openTab = useCallback(
    // eslint-disable-next-line react-hooks/preserve-manual-memoization -- intentional: React Compiler rule; fixing would alter runtime behaviour
    (shell: ShellId, elevated: boolean) => {
      const current = tabsRef.current;
      if (caps.maxTabs > 0 && current.length >= caps.maxTabs) {
        flash(t('terminal.max_tabs', { n: caps.maxTabs }));
        return;
      }
      const base = `${SHELL_LABEL[shell]}${elevated ? ' (Admin)' : ''}`;
      const used = new Set(current.map((t) => t.title));
      let title = base;
      for (let n = 2; used.has(title); n += 1) title = `${base} ${n}`;
      const meta: TabMeta = { key: newKey(), id: null, title, shell, elevated };
      const fresh: TabState = { ...meta, status: 'connecting', error: null };
      setTabs((prev) => [...prev, fresh]);
      setActiveKey(meta.key);
      setMenuOpen(false);
      createSession(meta); // shown by the active-tab effect after commit
    },
    [caps.maxTabs, createSession, flash, t],
  );

  const closeTab = useCallback((key: string | null) => {
    if (!key) return;
    const s = sessionsRef.current.get(key);
    if (s) {
      s.close();
      sessionsRef.current.delete(key);
    }
    const prev = tabsRef.current;
    const idx = prev.findIndex((t) => t.key === key);
    const next = prev.filter((t) => t.key !== key);
    setTabs(next);
    if (activeRef.current === key) {
      const neighbor = next[Math.min(Math.max(idx, 0), next.length - 1)];
      setActiveKey(neighbor ? neighbor.key : null);
    }
  }, []);

  const cycle = useCallback((dir: 1 | -1) => {
    const list = tabsRef.current;
    if (list.length < 2) return;
    const idx = list.findIndex((t) => t.key === activeRef.current);
    const next = list[(idx + dir + list.length) % list.length];
    setActiveKey(next.key);
  }, []);

  const activeSession = useCallback((): TermSession | null => {
    const k = activeRef.current;
    return k ? sessionsRef.current.get(k) ?? null : null;
  }, []);

  const doCopy = useCallback(() => {
    const s = activeSession();
    const sel = s?.term.getSelection() ?? '';
    if (!sel) {
      flash(t('terminal.select_first'));
      return;
    }
    if (!navigator.clipboard) {
      flash(t('terminal.no_clipboard'));
      return;
    }
    navigator.clipboard.writeText(sel).then(
      () => flash(t('terminal.copied')),
      () => flash(t('terminal.copy_failed')),
    );
  }, [activeSession, flash, t]);

  const doPaste = useCallback(() => {
    const s = activeSession();
    if (!s) return;
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      flash(t('terminal.paste_unsupported'));
      return;
    }
    navigator.clipboard.readText().then(
      (text) => {
        if (text) s.term.paste(text);
        s.term.focus();
      },
      () => flash(t('terminal.clip_denied')),
    );
  }, [activeSession, flash, t]);

  const changeFont = useCallback((delta: number) => {
    const size = Math.min(FONT_MAX, Math.max(FONT_MIN, fontRef.current + delta));
    fontRef.current = size;
    setFontSize(size);
    lsSet(LS_FONT, String(size));
    sessionsRef.current.forEach((s) => s.setFontSize(size));
  }, []);

  /* ---- init: load xterm, restore tabs, probe caps ---- */
  useEffect(() => {
    let cancelled = false;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const savedFont = Number(lsGet(LS_FONT));
    fontRef.current = savedFont >= FONT_MIN && savedFont <= FONT_MAX ? savedFont : coarse ? 13 : 14;
    setFontSize(fontRef.current);
    const savedKeys = lsGet(LS_KEYS);
    setShowKeys(savedKeys === null ? coarse : savedKeys === '1');

    void (async () => {
      const [xt, fit] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (cancelled) return;
      ctorsRef.current = { Terminal: xt.Terminal, FitAddon: fit.FitAddon };
      const saved = loadSavedTabs();
      let metas = saved.tabs;
      if (metas.length === 0) {
        metas = [{ key: newKey(), id: null, title: 'PowerShell', shell: 'powershell', elevated: false }];
      }
      setTabs(metas.map((m): TabState => ({ ...m, status: 'connecting', error: null })));
      const active = metas.some((m) => m.key === saved.active) ? saved.active : metas[0].key;
      setActiveKey(active);
      for (const m of metas) createSession(m);
      setLoaded(true);
    })();
    void refreshCaps(true);

    const sessions = sessionsRef.current;
    return () => {
      cancelled = true;
      // Detach only: shells stay alive server-side for resume.
      sessions.forEach((s) => s.dispose());
      sessions.clear();
    };
  }, [createSession, refreshCaps]);

  /* ---- persist tabs ---- */
  useEffect(() => {
    if (!loaded) return;
    const metas: TabMeta[] = tabs.map(({ key, id, title, shell, elevated }) => ({ key, id, title, shell, elevated }));
    lsSet(LS_TABS, JSON.stringify({ tabs: metas, active: activeKey }));
  }, [tabs, activeKey, loaded]);

  /* ---- show active tab ---- */
  useEffect(() => {
    sessionsRef.current.forEach((s, key) => s.show(key === activeKey));
    if (!activeKey) return;
    const s = sessionsRef.current.get(activeKey);
    if (s && !window.matchMedia('(pointer: coarse)').matches) s.term.focus();
    const el = tabStripRef.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(activeKey)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeKey, tabs.length]);

  /* ---- fit on resize ---- */
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => sessionsRef.current.forEach((s) => s.fitNow()));
    });
    ro.observe(layer);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [activeSession]);

  /* ---- keep the page above the soft keyboard ---- */
  useEffect(() => {
    const vv = window.visualViewport;
    const wrap = wrapRef.current;
    if (!vv || !wrap) return;
    const update = () => {
      wrap.style.height = '';
      const top = wrap.getBoundingClientRect().top;
      const avail = vv.height + vv.offsetTop - Math.max(0, top);
      if (avail < wrap.clientHeight - 1) wrap.style.height = `${Math.max(160, Math.floor(avail))}px`;
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      wrap.style.height = '';
    };
  }, []);

  /* ---- reconnect fast when the network/tab comes back ---- */
  useEffect(() => {
    const kick = () => {
      if (document.visibilityState === 'visible') sessionsRef.current.forEach((s) => s.kick());
    };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', kick);
    return () => {
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', kick);
    };
  }, []);

  /* ---- keyboard shortcuts (capture phase, before xterm) ---- */
  const actionsRef = useRef({ openTab, closeTab, cycle, doCopy, doPaste });
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  actionsRef.current = { openTab, closeTab, cycle, doCopy, doPaste };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const a = actionsRef.current;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      let handled = true;
      if (e.shiftKey && k === 't') {
        const cur = tabsRef.current.find((t) => t.key === activeRef.current);
        a.openTab(cur ? cur.shell : 'powershell', false);
      } else if (e.shiftKey && k === 'w') a.closeTab(activeRef.current);
      else if (k === 'Tab') a.cycle(e.shiftKey ? -1 : 1);
      else if (k === 'PageDown') a.cycle(1);
      else if (k === 'PageUp') a.cycle(-1);
      else if (e.shiftKey && k === 'c') a.doCopy();
      else if (e.shiftKey && k === 'v') a.doPaste();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  /* ---- rename ---- */
  const startRename = (key: string) => {
    const t = tabsRef.current.find((x) => x.key === key);
    if (!t) return;
    setRenameValue(t.title);
    setRenaming(key);
  };
  const commitRename = () => {
    const key = renaming;
    if (!key) return;
    const title = renameValue.trim().slice(0, TITLE_MAX);
    if (title) {
      setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, title } : t)));
      sessionsRef.current.get(key)?.setTitle(title);
    }
    setRenaming(null);
  };
  const cancelLongPress = () => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };
  const onTabPointerDown = (e: ReactPointerEvent, key: string) => {
    if (e.pointerType !== 'touch') return;
    cancelLongPress();
    longPressRef.current = setTimeout(() => {
      longPressRef.current = null;
      startRename(key);
    }, 550);
  };

  const active = tabs.find((t) => t.key === activeKey) ?? null;
  const elevatedUsable = caps.elevated.allowed && caps.elevated.available;
  const elevatedHint = !caps.elevated.allowed ? t('terminal.admin_only') : t('terminal.broker_hint');
  const atLimit = caps.maxTabs > 0 && tabs.length >= caps.maxTabs;

  /* ---- extra keys ---- */
  const sendExtra = (key: ExtraKey) => {
    const s = activeSession();
    if (!s) return;
    const { ctrl, alt } = latchRef.current;
    s.sendKey(key, ctrl, alt);
    if (ctrl || alt) setLatch(false, false);
  };
  const sendText = (text: string) => {
    const s = activeSession();
    if (!s) return;
    s.sendInput(transformInput(text));
  };

  return (
    <div
      ref={wrapRef}
      className="-m-4 flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden bg-ink-950 text-neutral-200 sm:-m-6"
    >
      {/* ---------------- tab bar ---------------- */}
      <div className="flex shrink-0 items-stretch border-b border-ink-700 bg-ink-900">
        <div
          ref={tabStripRef}
          role="tablist"
          aria-label={t('terminal.tabs_aria')}
          className="flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab) => {
            const isActive = tab.key === activeKey;
            return (
              <div
                key={tab.key}
                data-tab={tab.key}
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onClick={() => setActiveKey(tab.key)}
                onDoubleClick={() => startRename(tab.key)}
                onPointerDown={(e) => onTabPointerDown(e, tab.key)}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onContextMenu={(e) => e.preventDefault()}
                title={`${tab.title} — ${t(STATUS_TEXT[tab.status])}${tab.elevated ? ' — Administrator' : ''}`}
                className={`group relative flex h-11 max-w-[14rem] shrink-0 cursor-pointer items-center gap-2 border-r border-ink-700 pr-1 pl-3 text-sm select-none ${
                  isActive ? 'bg-ink-950 text-white' : 'text-neutral-400 hover:bg-ink-800 hover:text-neutral-100'
                }`}
              >
                {isActive && (
                  <span className={`absolute inset-x-0 top-0 h-0.5 ${tab.elevated ? 'bg-brand-500' : 'bg-brand-600'}`} />
                )}
                <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[tab.status]}`} aria-hidden="true" />
                {tab.elevated && (
                  <span className="shrink-0 text-brand-500" aria-label="Administrator">
                    <Icon d={I.shield} className="h-3.5 w-3.5" />
                  </span>
                )}
                {renaming === tab.key ? (
                  <input
                    autoFocus
                    value={renameValue}
                    maxLength={TITLE_MAX}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') commitRename();
                      else if (e.key === 'Escape') setRenaming(null);
                    }}
                    className="w-32 rounded border border-brand-600 bg-ink-950 px-1 py-0.5 text-base text-white outline-none sm:text-sm"
                    aria-label={t('terminal.tab_name')}
                  />
                ) : (
                  <span className="truncate">{tab.title}</span>
                )}
                <button
                  type="button"
                  aria-label={t('terminal.close_aria', { title: tab.title })}
                  title={t('terminal.close_tab_title')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.key);
                  }}
                  className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-ink-700 hover:text-white"
                >
                  <Icon d={I.x} className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {/* new-tab menu */}
        <div className="relative flex shrink-0 items-center border-l border-ink-700 px-1">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={t('terminal.new_tab_title')}
            disabled={atLimit}
            onClick={() => {
              setMenuOpen((o) => !o);
              void refreshCaps();
            }}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-neutral-300 hover:bg-ink-800 hover:text-white disabled:opacity-40"
          >
            <Icon d={I.plus} className="h-5 w-5" />
          </button>
          {menuOpen && (
            <>
              <button
                type="button"
                aria-label={t('terminal.close_menu')}
                className="fixed inset-0 z-20 cursor-default"
                onClick={() => setMenuOpen(false)}
              />
              <div
                role="menu"
                className="absolute top-full right-1 z-30 mt-1 w-72 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-ink-700 bg-ink-900 py-1 shadow-2xl"
              >
                <p className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">{t('terminal.new_tab')}</p>
                {caps.shells.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="menuitem"
                    onClick={() => openTab(s.id, false)}
                    className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-neutral-100 hover:bg-ink-800"
                  >
                    <Icon d={I.terminal} className="h-4 w-4 text-neutral-400" />
                    {s.label}
                  </button>
                ))}
                <div className="my-1 border-t border-ink-700" />
                <p className="px-3 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-brand-400 uppercase">
                  Run as administrator
                </p>
                {caps.shells.map((s) => (
                  <button
                    key={`adm-${s.id}`}
                    type="button"
                    role="menuitem"
                    disabled={!elevatedUsable}
                    title={elevatedUsable ? undefined : elevatedHint}
                    onClick={() => openTab(s.id, true)}
                    className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-neutral-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                  >
                    <Icon d={I.shield} className="h-4 w-4 text-brand-500" />
                    {s.label}
                  </button>
                ))}
                {!elevatedUsable && (
                  <p className="mx-3 my-2 rounded-lg border border-brand-800 bg-brand-900/30 p-2 text-xs leading-snug text-brand-200">
                    {caps.elevated.allowed ? (
                      <>
                        {t('terminal.broker_a')}{' '}
                        <code className="font-mono text-brand-100">scripts/register-elevated-broker.ps1</code>{' '}
                        {t('terminal.broker_b')}
                      </>
                    ) : (
                      t('terminal.admin_tabs_only')
                    )}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ---------------- toolbar ---------------- */}
      <div className="flex shrink-0 items-center gap-1 border-b border-ink-800 bg-ink-950 px-2 py-1 text-xs">
        {active ? (
          <>
            <span className={`h-2 w-2 rounded-full ${STATUS_DOT[active.status]}`} aria-hidden="true" />
            <span className="text-neutral-300" aria-live="polite">
              {t(STATUS_TEXT[active.status])}
            </span>
            {active.elevated && (
              <span className="badge ml-1 bg-brand-600 text-white">
                <Icon d={I.shield} className="h-3 w-3" />
                Administrator
              </span>
            )}
          </>
        ) : (
          <span className="text-neutral-500">{t('terminal.no_tab')}</span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <ToolBtn title={t('terminal.font_down')} onClick={() => changeFont(-1)}>
            <span className="font-mono text-[11px]">A−</span>
          </ToolBtn>
          <span className="w-6 text-center font-mono text-[11px] text-neutral-500">{fontSize}</span>
          <ToolBtn title={t('terminal.font_up')} onClick={() => changeFont(1)}>
            <span className="font-mono text-[13px]">A+</span>
          </ToolBtn>
          <ToolBtn title={t('terminal.copy')} onClick={doCopy}>
            <Icon d={I.copy} />
          </ToolBtn>
          <ToolBtn title={t('terminal.paste')} onClick={doPaste}>
            <Icon d={I.paste} />
          </ToolBtn>
          <ToolBtn
            title={t('terminal.extra_keys')}
            on={showKeys}
            onClick={() => {
              const next = !showKeys;
              setShowKeys(next);
              lsSet(LS_KEYS, next ? '1' : '0');
            }}
          >
            <Icon d={I.keyboard} />
          </ToolBtn>
          {active && (
            <button
              type="button"
              onClick={() => sessionsRef.current.get(active.key)?.reconnect()}
              disabled={active.status === 'connected' || active.status === 'connecting'}
              className="ml-1 flex h-8 items-center gap-1 rounded-lg border border-ink-700 px-2 text-neutral-200 hover:border-brand-600 hover:text-white disabled:opacity-40"
            >
              <Icon d={I.refresh} className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{active.status === 'exited' ? t('terminal.restart') : t('terminal.reconnect')}</span>
            </button>
          )}
        </div>
      </div>

      {/* ---------------- error banner ---------------- */}
      {active?.error && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-brand-800 bg-brand-900/40 px-3 py-2 text-sm text-brand-100">
          <Icon d={active.error.code.startsWith('elevated') ? I.shield : I.x} className="h-4 w-4 shrink-0 text-brand-400" />
          <span className="min-w-0 flex-1">{active.error.message}</span>
          {active.error.code !== 'session_expired' && (
            <button type="button" onClick={() => sessionsRef.current.get(active.key)?.reconnect()} className="btn-primary btn-sm">
              {t('terminal.retry')}
            </button>
          )}
          {active.error.code === 'session_expired' && (
            <a href="/login" className="btn-primary btn-sm">
              Login
            </a>
          )}
          <button type="button" onClick={() => closeTab(active.key)} className="btn-sm btn border border-brand-700 text-brand-100 hover:bg-brand-900/60">
            {t('terminal.close_tab')}
          </button>
        </div>
      )}

      {/* ---------------- terminal surface ---------------- */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={layerRef}
          className="absolute inset-1 sm:inset-2"
          onPointerUp={() => {
            const s = activeSession();
            if (s && !s.term.hasSelection()) s.term.focus();
          }}
        />
        {loaded && tabs.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon d={I.terminal} className="h-10 w-10 text-brand-600" />
            <p className="text-sm text-neutral-400">{t('terminal.empty')}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" className="btn-primary" onClick={() => openTab('powershell', false)}>
                PowerShell
              </button>
              <button type="button" className="btn border border-ink-600 text-neutral-200 hover:border-brand-600" onClick={() => openTab('cmd', false)}>
                Command Prompt
              </button>
            </div>
          </div>
        )}
        {!loaded && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-500">{t('terminal.loading')}</div>
        )}
        {toast && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-ink-700 px-3 py-1.5 text-xs text-white shadow-lg">
            {toast}
          </div>
        )}
      </div>

      {/* ---------------- extra keys (mobile) ---------------- */}
      {showKeys && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-t border-ink-700 bg-ink-900 px-1 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <KeyBtn label="Esc" onPress={() => sendExtra('esc')} />
          <KeyBtn label="Tab" onPress={() => sendExtra('tab')} />
          <KeyBtn label="Ctrl" on={ctrlLatch} title={t('terminal.ctrl_once')} onPress={() => setLatch(!latchRef.current.ctrl, latchRef.current.alt)} />
          <KeyBtn label="Alt" on={altLatch} title={t('terminal.alt_once')} onPress={() => setLatch(latchRef.current.ctrl, !latchRef.current.alt)} />
          <KeyBtn label="^C" wide title="Ctrl+C" onPress={() => { setLatch(false, false); activeSession()?.sendInput('\x03'); }} />
          <KeyBtn label="↑" onPress={() => sendExtra('up')} />
          <KeyBtn label="↓" onPress={() => sendExtra('down')} />
          <KeyBtn label="←" onPress={() => sendExtra('left')} />
          <KeyBtn label="→" onPress={() => sendExtra('right')} />
          <KeyBtn label="|" onPress={() => sendText('|')} />
          <KeyBtn label="~" onPress={() => sendText('~')} />
          <KeyBtn label="/" onPress={() => sendText('/')} />
          <KeyBtn label="-" onPress={() => sendText('-')} />
          <KeyBtn label="Home" wide onPress={() => sendExtra('home')} />
          <KeyBtn label="End" wide onPress={() => sendExtra('end')} />
          <KeyBtn label="PgUp" wide onPress={() => sendExtra('pgup')} />
          <KeyBtn label="PgDn" wide onPress={() => sendExtra('pgdn')} />
        </div>
      )}
    </div>
  );
}

function KeyBtn({
  label,
  onPress,
  on,
  wide,
  title,
}: {
  label: string;
  onPress: () => void;
  on?: boolean;
  wide?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title ?? label}
      aria-pressed={on}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onPress}
      className={`flex h-10 shrink-0 items-center justify-center rounded-lg px-2 font-mono text-sm select-none ${wide ? 'min-w-14' : 'min-w-10'} ${
        on ? 'bg-brand-600 text-white' : 'bg-ink-800 text-neutral-200 active:bg-ink-600'
      }`}
    >
      {label}
    </button>
  );
}

function ToolBtn({ children, title, onClick, on }: { children: ReactNode; title: string; onClick: () => void; on?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={on}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-8 min-w-8 items-center justify-center rounded-lg px-1.5 ${
        on ? 'bg-brand-600 text-white' : 'text-neutral-300 hover:bg-ink-800 hover:text-white'
      }`}
    >
      {children}
    </button>
  );
}

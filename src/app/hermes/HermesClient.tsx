'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  CommandPalette,
  IconArrowDown,
  IconArrowRight,
  IconBrain,
  IconButton,
  IconClock,
  IconDownload,
  IconGlobe,
  IconHome,
  IconLightbulb,
  IconListChecks,
  IconLoader,
  IconLock,
  IconPanelLeft,
  IconPanelRight,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSliders,
  IconX,
  SheetHandle,
  Toaster,
  cn,
  toast,
  type Command,
} from '@/components/ui';
import { isActive, type RunStatus, type SendMode, type StartRunResponse } from '@/lib/hermes-run-types';
import { ChatActionsContext, type ChatActions } from './actions';
import ChatItems from './ChatItems';
import Composer, { type OutgoingMessage, type QueuedChip, type SlashCommand } from './Composer';
import CredentialModal, { type SavedCredential } from './CredentialModal';
import EffortPicker, { EFFORTS, effortApi, effortLabel, readEffort, EFFORT_KEY, type EffortChoice } from './EffortPicker';
import HermesHeader from './HermesHeader';
import HermesToasts from './HermesToasts';
import ModelPicker, { type ModelChoice, type ModelsData } from './ModelPicker';
import RightPanel, { type RightTab, RIGHT_TABS, WORKSPACE_TABS } from './RightPanel';
import WorkspaceStrip from './WorkspaceStrip';
import { hideSilentWakes } from './workspace-chat';
import { ws } from './workspace-api';
import { useWorkspaceStatus } from './useWorkspace';
import SessionSidebar from './SessionSidebar';
import StatusRow from './StatusRow';
import { composeItems, footerOf, runInHistory, type Footer } from './compose';
import { STARTERS, LS, checkCredential, lsGet, lsSet, markMarkerSeen, markerSeen, postJson, readLocks, readUnread, strHash, writeLocks, writeUnread } from './client-utils';
import { historyToItems, nk, type Item, type RawMessage, type Session } from './lib';
import { detectLoginIntent, hostOf, parseNeedMarkers } from './login-intent';
import { pickActive, statusLabel, statusTone } from './run-describe';
import type { RunView } from './run-state';
import { useAgentSurface, type BrowserMode } from './useAgentSurface';
import { useHermesFeed, useRunNotifications } from './useHermesFeed';
import { useSessionRuns } from './useSessionRuns';
import { toSidebar, useSessions } from './useSessions';
import { VoiceButton, VoiceMode, useVoiceShortcut } from './voice';
import { useLocale, useT } from '@/lib/i18n/client';
import { ht, setHelperLocale } from './i18n-helper';

interface CredModalState {
  origin: string | null;
  key?: string;
  name?: string;
  intro?: string;
  /** message held back until the owner saves a login or chooses to send without one */
  pending?: OutgoingMessage;
  pendingMode?: SendMode;
  siteKey?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PANEL_MIN = 320;
const PANEL_MAX = 900;
const LS_LAST = 'hermes-last-session';
const LS_NEW = 'hermes-last-was-new';
const RIGHT_TAB_IDS = RIGHT_TABS.map((t) => t.id) as string[];
const TAB_ICON: Record<string, React.ReactNode> = {
  plan: <IconListChecks size={16} />,
  browser: <IconGlobe size={16} />,
  ideas: <IconLightbulb size={16} />,
  schedule: <IconClock size={16} />,
  agent: <IconBrain size={16} />,
  workspace: <IconSliders size={16} />,
};

export default function HermesClient({ username, mfaEnabled }: { username: string; mfaEnabled: boolean }) {
  const tr = useT();
  setHelperLocale(useLocale());
  const [gateway, setGateway] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [current, setCurrent] = useState<Session | null>(null);
  const [history, setHistory] = useState<Item[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [notices, setNotices] = useState<Item[]>([]);
  const [retired, setRetired] = useState<ReadonlySet<string>>(() => new Set());
  const [footers, setFooters] = useState<Footer[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [input, setInput] = useState('');
  const [liveMsg, setLiveMsg] = useState('');
  const [unread, setUnread] = useState<Record<string, boolean>>({});

  // layout
  const [isDesktop, setIsDesktop] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>('plan');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [panelHidden, setPanelHidden] = useState(false);
  const [panelW, setPanelW] = useState(440);
  const [vvHeight, setVvHeight] = useState<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [urlReady, setUrlReady] = useState(false);
  const autoSteerSent = useRef<Set<string>>(new Set());

  // models / effort
  const [models, setModels] = useState<ModelsData | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelChoice, setModelChoice] = useState<ModelChoice | null>(null);
  const [effort, setEffort] = useState<EffortChoice>('auto');

  // secure credential prompt
  const [credModal, setCredModal] = useState<CredModalState | null>(null);
  const [resolvedCreds, setResolvedCreds] = useState<ReadonlySet<string>>(() => new Set());
  const [credChecking, setCredChecking] = useState<string | null>(null);
  const skippedSitesRef = useRef<Set<string>>(new Set());

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const modelsRef = useRef<ModelsData | null>(null);
  const histReq = useRef(0);
  const currentRef = useRef<Session | null>(null);
  const toolStartedRef = useRef<(n: string) => void>(() => undefined);
  const terminalRef = useRef<(v: RunView) => void>(() => undefined);
  const steerActiveRef = useRef<(t: string) => void>(() => undefined);

  const readOnly = !!current && !!current.source && current.source !== 'api_server';

  // ------------------------------------------------------------ data hooks
  const sess = useSessions((list) => setCurrent((prev) => (prev ? (list.find((x) => x.id === prev.id) ?? prev) : prev)));
  const sessRef = useRef(sess);
  const feed = useHermesFeed();
  useRunNotifications(feed.runs, { currentSessionId: current?.id ?? null });

  const runs = useSessionRuns(current?.id ?? null, feed.runs, {
    onTerminal: (v) => terminalRef.current(v),
    onToolStarted: (n) => toolStartedRef.current(n),
    onAuthLost: () => setNotices((p) => [...p, { kind: 'notice', key: nk(), text: ht('hermes.c.auth_lost'), tone: 'error' }]),
  });
  const views = runs.views;
  const activeRun = pickActive(views);
  const runningRun = views.find((v) => isActive(v.status) && v.status !== 'queued') ?? null;
  const runActive = !!runningRun;
  const queuedViews = views.filter((v) => v.status === 'queued');

  const surface = useAgentSurface({ steerActive: (t) => steerActiveRef.current(t), runActive });

  useEffect(() => {
    currentRef.current = current;
    sessRef.current = sess;
    toolStartedRef.current = surface.onToolStarted;
    steerActiveRef.current = (t) => {
      const r = views.find((v) => v.status === 'running');
      if (r) void runs.steer(r.runId, t);
    };
  });

  // Workspace: automatic wake-ups that ended in [[NOTHING]] are hidden from the transcript.
  const items = useMemo(() => hideSilentWakes([...composeItems(history, views, retired, footers), ...notices]), [history, views, retired, footers, notices]);

  // Hermes Workspace status (Main session, unread proactive messages, goals due, camera, next wake).
  const wsHook = useWorkspaceStatus({ currentSessionId: current?.id ?? null });
  const wsStatus = wsHook.status;
  const [wsVersion, setWsVersion] = useState(0);
  const bumpWs = useCallback(() => {
    setWsVersion((v) => v + 1);
    void wsHook.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const inMain = !!wsStatus?.mainSessionId && current?.id === wsStatus.mainSessionId;
  const markWsRead = wsHook.markRead;
  const wsUnread = wsStatus?.unread ?? 0;
  useEffect(() => {
    if (inMain && wsUnread > 0 && !document.hidden) void markWsRead();
  }, [inMain, wsUnread, markWsRead]);

  // ------------------------------------------------------------ persisted prefs
  useEffect(() => {
    const ph = lsGet(LS.panelHidden);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setPanelHidden(ph === null ? window.innerWidth < 1700 : ph === '1');
    const tab = lsGet(LS.panelTab);
    if (RIGHT_TABS.some((t) => t.id === tab)) setRightTab(tab as RightTab);
    const w = Number(lsGet(LS.panelWidth));
    if (w >= PANEL_MIN && w <= PANEL_MAX) setPanelW(w);
    const sb = lsGet(LS.sidebar);
    setSidebarCollapsed(sb === null ? window.innerWidth < 1280 : sb === '1');
    setEffort(readEffort());
    setUnread(readUnread());
    try {
      const m = JSON.parse(lsGet(LS.model) ?? 'null') as ModelChoice | null;
      if (m && typeof m.model === 'string' && typeof m.provider === 'string') setModelChoice(m);
    } catch {
      /* ignore */
    }
  }, []);
  const setPanelHiddenPersist = (v: boolean) => {
    setPanelHidden(v);
    lsSet(LS.panelHidden, v ? '1' : '0');
  };
  const setTab = (t: RightTab) => {
    setRightTab(t);
    lsSet(LS.panelTab, t);
  };
  const setSidebarPersist = (collapsed: boolean) => {
    setSidebarCollapsed(collapsed);
    lsSet(LS.sidebar, collapsed ? '1' : '0');
  };
  const chooseModel = (c: ModelChoice | null) => {
    setModelChoice(c);
    lsSet(LS.model, c ? JSON.stringify(c) : null);
    if (c && /muse/i.test(`${c.provider} ${c.model}`)) setNotices((p) => [...p, { kind: 'notice', key: nk(), text: ht('hermes.c.muse_note'), tone: 'info' }]);
  };
  const chooseEffort = (e: EffortChoice) => {
    setEffort(e);
    lsSet(EFFORT_KEY, e);
  };

  // ------------------------------------------------------------ layout helpers
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const upd = () => setIsDesktop(mq.matches);
    upd();
    mq.addEventListener('change', upd);
    return () => mq.removeEventListener('change', upd);
  }, []);

  // Keep the composer above the mobile keyboard (iOS does not shrink dvh).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const upd = () => {
      const kb = window.innerHeight - vv.height;
      setVvHeight(kb > 80 ? vv.height - 56 : null);
    };
    vv.addEventListener('resize', upd);
    return () => vv.removeEventListener('resize', upd);
  }, []);

  // ------------------------------------------------------------ gateway + models
  const loadModels = useCallback(async (refresh = false): Promise<ModelsData | null> => {
    if (modelsRef.current && !refresh) return modelsRef.current;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const res = await fetch(`/api/hermes/models${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const d = (await res.json().catch(() => ({}))) as ModelsData & { error?: string };
      if (!res.ok || !d.providers) {
        setModelsError(d.error ?? ht('hermes.c.models_unavailable'));
        return null;
      }
      modelsRef.current = d;
      setModels(d);
      return d;
    } catch {
      setModelsError(ht('hermes.c.models_unavailable'));
      return null;
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/hermes/status', { cache: 'no-store' });
        const d = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
        setGateway({ ok: d.ok === true, reason: d.reason });
      } catch {
        setGateway({ ok: false, reason: ht('hermes.c.portal_unreachable') });
      }
    })();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void loadModels();
  }, [loadModels]);

  // ------------------------------------------------------------ history + sessions
  const fetchHistory = useCallback(async (s: Session): Promise<Item[]> => {
    const res = await fetch(`/api/hermes/sessions/${encodeURIComponent(s.id)}/messages`, { cache: 'no-store' });
    const d = (await res.json().catch(() => ({}))) as { data?: RawMessage[]; error?: string };
    if (!res.ok) throw Object.assign(new Error(d.error ?? ht('hermes.c.history_fail')), { status: res.status });
    return historyToItems(d.data ?? [], s.model);
  }, []);

  const clearUnread = useCallback((id: string) => {
    setUnread((u) => {
      if (!u[id]) return u;
      const n = { ...u };
      delete n[id];
      writeUnread(n);
      return n;
    });
  }, []);

  const resetConversation = useCallback(() => {
    histReq.current++;
    setHistory([]);
    setNotices([]);
    setRetired(new Set());
    setFooters([]);
    setDismissed(new Set());
    surface.resetUse();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openSession = useCallback(
    async (id: string) => {
      setDrawerOpen(false);
      if (currentRef.current?.id === id) return;
      const s: Session = sessRef.current.sessions.find((x) => x.id === id) ?? { id, source: 'api_server' };
      resetConversation();
      currentRef.current = s;
      setCurrent(s);
      clearUnread(id);
      lsSet(LS_LAST, id);
      lsSet(LS_NEW, '0');
      stickRef.current = true;
      setLoadingHistory(true);
      const my = histReq.current;
      try {
        const h = await fetchHistory(s);
        if (my === histReq.current) setHistory(h);
      } catch (e) {
        if (my === histReq.current) {
          const msg = e instanceof Error ? e.message : ht('hermes.c.history_fail');
          const stale = (e as { status?: number }).status === 404 || /not found|tidak ditemukan/i.test(msg);
          if (stale) {
            // deleted / unknown id (old bookmark or stale last-session): fall back to a fresh chat
            currentRef.current = null;
            setCurrent(null);
            lsSet(LS_LAST, null);
            setNotices([{ kind: 'notice', key: nk(), text: ht('hermes.c.session_gone'), tone: 'info' }]);
          } else setNotices([{ kind: 'notice', key: nk(), text: msg, tone: 'error' }]);
        }
      } finally {
        if (my === histReq.current) {
          setLoadingHistory(false);
          if (window.matchMedia('(pointer: fine)').matches) setTimeout(() => textareaRef.current?.focus(), 0);
        }
      }
    },
    [fetchHistory, resetConversation, clearUnread],
  );

  const [mainError, setMainError] = useState('');
  const openMain = useCallback(async () => {
    setMainError('');
    try {
      const r = await ws<{ sessionId: string }>('/main', { method: 'POST', body: {} });
      void sessRef.current.load();
      await openSession(r.sessionId);
      void wsHook.refresh();
    } catch (e) {
      setMainError(e instanceof Error ? e.message : ht('hermes.c.main_fail'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSession]);

  const [voiceOpen, setVoiceOpen] = useState(false);
  const openVoice = useCallback(async () => {
    if (!currentRef.current) {
      try {
        const stamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        let r = await postJson('/api/hermes/sessions', { title: `${ht('hermes.c.voice_title')} · ${stamp}` });
        if (!r.ok) r = await postJson('/api/hermes/sessions', { title: `${ht('hermes.c.voice_title')} · ${stamp} · ${Math.random().toString(36).slice(2, 6)}` });
        const sNew = (r.data.session ?? null) as Session | null;
        if (!r.ok || !sNew) throw new Error(ht('hermes.c.session_create_fail'));
        currentRef.current = sNew;
        setCurrent(sNew);
        void sessRef.current.load();
      } catch (e) {
        // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
        addNotice(e instanceof Error ? e.message : ht('hermes.c.voice_open_fail'), 'error');
        return;
      }
    }
    setVoiceOpen(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useVoiceShortcut(() => (voiceOpen ? setVoiceOpen(false) : void openVoice()));

  const newChat = useCallback(() => {
    lsSet(LS_NEW, '1');
    setModelChoice(null);
    lsSet(LS.model, null);
    resetConversation();
    currentRef.current = null;
    setCurrent(null);
    setInput('');
    setDrawerOpen(false);
    setLoadingHistory(false);
    setTimeout(() => textareaRef.current?.focus(), 0);
  }, [resetConversation]);

  // ------------------------------------------------------------ URL = last opened state
  // /hermes?session=<id>&panel=<tab>. Restored on load (also from localStorage when bare, unless the owner
  // pressed "chat baru" last), kept in sync with replaceState/pushState, and followed on back/forward.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) void openSession(id);
    };
    window.addEventListener('hermes:open-session', onOpen);
    return () => window.removeEventListener('hermes:open-session', onOpen);
  }, [openSession]);

  const applyPanelParam = useCallback((panel: string | null) => {
    if (!panel || !RIGHT_TAB_IDS.includes(panel)) return;
    setRightTab(panel as RightTab);
    lsSet(LS.panelTab, panel);
    if (window.matchMedia('(min-width: 1024px)').matches) {
      setPanelHidden(false);
      lsSet(LS.panelHidden, '0');
    } else setSheetOpen(true);
  }, []);

  useEffect(() => {
    let sid: string | null = null;
    let panel: string | null = null;
    try {
      const u = new URL(window.location.href);
      sid = u.searchParams.get('session');
      panel = u.searchParams.get('panel');
    } catch {
      /* ignore */
    }
    if (!sid && lsGet(LS_NEW) !== '1') sid = lsGet(LS_LAST);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    applyPanelParam(panel);
    if (sid) void openSession(sid).finally(() => setUrlReady(true));
    else setUrlReady(true);
    const onPop = () => {
      try {
        const u = new URL(window.location.href);
        const id = u.searchParams.get('session');
        applyPanelParam(u.searchParams.get('panel'));
        if (id) void openSession(id);
        else if (currentRef.current) newChatRef.current();
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const newChatRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
    newChatRef.current = newChat;
  });

  const firstSync = useRef(true);
  const panelShownNow = isDesktop ? !panelHidden : sheetOpen;
  useEffect(() => {
    if (!urlReady) return;
    try {
      const u = new URL(window.location.href);
      const curSid = u.searchParams.get('session');
      const want = current?.id ?? null;
      const prevPanel = u.searchParams.get('panel');
      if (want) u.searchParams.set('session', want);
      else u.searchParams.delete('session');
      if (panelShownNow) u.searchParams.set('panel', rightTab);
      else u.searchParams.delete('panel');
      const next = u.pathname + (u.search ? u.search : '') + u.hash;
      if (next === window.location.pathname + window.location.search + window.location.hash) {
        firstSync.current = false;
        return;
      }
      if (firstSync.current) window.history.replaceState(null, '', next);
      else if (curSid !== want && (want || curSid)) window.history.pushState(null, '', next);
      else if (prevPanel !== u.searchParams.get('panel') || curSid === want) window.history.replaceState(null, '', next);
      firstSync.current = false;
    } catch {
      /* ignore */
    }
  }, [urlReady, current?.id, rightTab, panelShownNow]);

  // Keyboard: Ctrl/Cmd+K palette, Ctrl+Shift+O new chat, "/" composer, Ctrl+B sidebar, Ctrl+. panel,
  // Alt+M Main, Alt+1..9 panel tabs, Esc closes drawers.
  const shortcutsRef = useRef<{ toggleSidebar: () => void; togglePanel: () => void; openMain: () => void; openTab: (t: RightTab) => void }>({ toggleSidebar: () => undefined, togglePanel: () => undefined, openMain: () => undefined, openTab: () => undefined });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (mod && e.shiftKey && k === 'o') {
        e.preventDefault();
        newChat();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && k === 'b') {
        e.preventDefault();
        shortcutsRef.current.toggleSidebar();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key === '.') {
        e.preventDefault();
        shortcutsRef.current.togglePanel();
        return;
      }
      if (e.altKey && !mod && k === 'm') {
        e.preventDefault();
        shortcutsRef.current.openMain();
        return;
      }
      if (e.altKey && !mod && /^[1-9]$/.test(e.key)) {
        const t = RIGHT_TABS[Number(e.key) - 1];
        if (t) {
          e.preventDefault();
          shortcutsRef.current.openTab(t.id);
        }
        return;
      }
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setSheetOpen(false);
        return;
      }
      if (e.key === '/' && !mod && !e.altKey) {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
        e.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newChat]);

  // ------------------------------------------------------------ unread (a run ended in a session that is not open)
  const prevStatus = useRef<Map<string, RunStatus> | null>(null);
  useEffect(() => {
    if (!feed.connected && !prevStatus.current) return;
    const prev = prevStatus.current;
    const next = new Map<string, RunStatus>();
    const add: string[] = [];
    for (const r of feed.runs) {
      next.set(r.runId, r.status);
      const was = prev?.get(r.runId);
      if (was && isActive(was) && (r.status === 'completed' || r.status === 'failed') && r.sessionId !== currentRef.current?.id) add.push(r.sessionId);
    }
    prevStatus.current = next;
    if (add.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      setUnread((u) => {
        const n = { ...u };
        for (const id of add) n[id] = true;
        writeUnread(n);
        return n;
      });
    }
  }, [feed.runs, feed.connected]);

  const runStatusBySession = useMemo(() => {
    const m: Record<string, RunStatus | undefined> = { ...feed.statusBySession };
    if (current && activeRun) m[current.id] = activeRun.status;
    return m;
  }, [feed.statusBySession, current, activeRun]);

  // ------------------------------------------------------------ run lifecycle
  const reconcile = useCallback(
    async (v: RunView) => {
      const sid = v.sessionId;
      const reload = () => void sessRef.current.load();
      if (currentRef.current?.id !== sid) {
        reload();
        return;
      }
      const f = footerOf(v);
      if (f) setFooters((p) => (p.some((x) => x.runId === f.runId) ? p : [...p, f]));
      if (v.model) setCurrent((c) => (c && c.id === sid ? { ...c, model: v.model } : c));
      const s = currentRef.current;
      const delays = v.status === 'completed' ? [0, 1500, 4000] : [0];
      for (const d of delays) {
        if (d) await sleep(d);
        if (currentRef.current?.id !== sid) return;
        try {
          const h = await fetchHistory(s);
          if (currentRef.current?.id !== sid) return;
          setHistory(h);
          if (v.status === 'completed' && runInHistory(h, v)) {
            setRetired((p) => new Set(p).add(v.runId));
            break;
          }
        } catch {
          /* keep the overlay */
        }
      }
      reload();
    },
    [fetchHistory],
  );
  useEffect(() => {
    terminalRef.current = (v) => void reconcile(v);
  }, [reconcile]);

  // screen-reader status announcements
  const statusKey = activeRun ? `${activeRun.runId}:${activeRun.status}` : '';
  useEffect(() => {
    if (!activeRun) return;
    const t = activeRun.status;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setLiveMsg(t === 'waiting_approval' ? ht('hermes.c.live.approval') : t === 'waiting_input' ? ht('hermes.c.live.input') : t === 'queued' ? ht('hermes.c.live.queued') : ht('hermes.c.live.working'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey]);
  const lastTerminal = useRef<string>('');
  useEffect(() => {
    const done = [...views].reverse().find((v) => !isActive(v.status) && v.status !== 'unknown');
    if (!done || lastTerminal.current === done.runId) return;
    lastTerminal.current = done.runId;
    setLiveMsg(done.status === 'completed' ? ht('hermes.c.live.done') : done.status === 'failed' ? ht('hermes.c.live.failed') : ht('hermes.c.live.stopped'));
  }, [views]);

  // ------------------------------------------------------------ auto scroll
  const statusLen = runningRun ? runningRun.steps.length : 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items, statusLen]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickRef.current = near;
    setShowJump(!near);
  };
  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  // ------------------------------------------------------------ sending
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- intentional: React Compiler rule; fixing would alter runtime behaviour
  const addNotice = useCallback((text: string, tone: 'error' | 'info' = 'error') => setNotices((p) => [...p, { kind: 'notice', key: nk(), text, tone }]), []);

  const sendMessage = async (m: OutgoingMessage, mode: SendMode = 'auto') => {
    if (readOnly) return;
    if (!m.text.trim() && m.images.length === 0) return;
    stickRef.current = true;
    let session = current;
    try {
      if (!session) {
        // Hermes requires unique session titles: suffix the first message with the time (WIB).
        const stamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const base = (m.display || m.files[0] || 'Gambar').replace(/\s+/g, ' ').slice(0, 48);
        let r = await postJson('/api/hermes/sessions', { title: `${base} · ${stamp}` });
        if (!r.ok && /already in use/i.test(String(r.data.error ?? ''))) {
          r = await postJson('/api/hermes/sessions', { title: `${base} · ${stamp} · ${Math.random().toString(36).slice(2, 6)}` });
        }
        const s = (r.data.session ?? null) as Session | null;
        if (!r.ok || !s) throw new Error(typeof r.data.error === 'string' ? r.data.error : ht('hermes.c.session_create_fail'));
        session = s;
        currentRef.current = s;
        setCurrent(s);
        // let the runs hook switch to the new session before the run is registered
        await sleep(30);
      }

      // Model: an explicit choice is locked to the session; "Bawaan" re-locks to the configured default.
      const locks = readLocks();
      const body: Record<string, unknown> = { sessionId: session.id, message: m.text, mode };
      if (m.images.length) body.images = m.images.map((dataUrl) => ({ dataUrl }));
      const eff = effortApi(effort);
      if (eff) body.effort = eff;
      if (modelChoice) {
        body.model = modelChoice.model;
        body.provider = modelChoice.provider;
        locks[session.id] = `${modelChoice.provider}::${modelChoice.model}`;
        writeLocks(locks);
      } else if (locks[session.id]) {
        const md = await loadModels();
        if (md?.current.model) {
          body.model = md.current.model;
          if (md.current.provider) body.provider = md.current.provider;
          delete locks[session.id];
          writeLocks(locks);
        }
      }

      const res = await postJson('/api/hermes/runs', body);
      if (!res.ok) {
        const ra = Number(res.headers.get('retry-after'));
        const msg =
          res.status === 429
            ? `${ht('hermes.c.busy_full')} ${ra > 0 ? ht('hermes.c.retry_in', { n: ra }) : ht('hermes.c.retry_soon')}`
            : res.status === 409
              ? typeof res.data.error === 'string'
                ? res.data.error
                : ht('hermes.c.session_busy')
              : res.status === 404
                ? ht('hermes.c.session_404')
                : typeof res.data.error === 'string'
                  ? res.data.error
                  : ht('hermes.c.send_http', { status: res.status });
        throw new Error(msg);
      }
      const out = res.data as unknown as StartRunResponse;
      if (out.mode === 'steer') {
        // Delivered into the running turn; the run.steered event renders the confirmation.
        addNotice(ht('hermes.c.steered'), 'info');
        return;
      }
      runs.register({
        runId: out.runId,
        sessionId: session.id,
        status: out.status,
        userText: m.text,
        userDisplay: m.display || (m.files.length ? '' : m.text),
        userImages: m.images.length ? m.images : undefined,
        userFiles: m.files.length ? m.files : undefined,
        startedAt: Date.now(),
      });
      if (out.mode === 'queue') addNotice(ht('hermes.c.queued'), 'info');
      void sess.load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : ht('hermes.c.send_fail');
      addNotice(msg, 'error');
      setLiveMsg(ht('hermes.c.failed_msg', { msg }));
      setInput((cur) => cur || m.display);
      if (m.images.length || m.files.length) addNotice(ht('hermes.c.reattach'), 'info');
    }
  };

  const stopRun = (runId: string) => {
    void runs.stop(runId).then((r) => {
      if (!r.ok) addNotice(r.error ?? ht('hermes.c.stop_fail'), 'error');
    });
  };

  const answerApproval = async (_key: string, runId: string, choice: string, requestId?: string): Promise<boolean> => {
    if (!requestId) {
      addNotice(ht('hermes.c.no_approval_id'), 'error');
      return false;
    }
    const r = await runs.approve(runId, requestId, choice);
    if (!r.ok) addNotice(r.error ?? ht('hermes.c.answer_fail'), 'error');
    return r.ok;
  };
  const answerClarifyCard = async (runId: string, requestId: string, answer: string): Promise<boolean> => {
    const r = await runs.clarify(runId, requestId, answer);
    if (!r.ok) addNotice(r.error ?? ht('hermes.c.answer_fail'), 'error');
    return r.ok;
  };

  const lastUserItem = (() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it && it.kind === 'user') return it;
    }
    return null;
  })();
  const regenerate = () => {
    if (!lastUserItem) return;
    void sendMessage({ text: lastUserItem.text, display: lastUserItem.text, images: lastUserItem.images ?? [], files: [] }, runActive ? 'queue' : 'auto');
  };

  /**
   * Composer / edit send. Browser first: the agent opens the site itself and only when a login wall appears does
   * it reply with the NEED_CREDENTIAL marker (CredentialNeedCard). No vault pre-check before sending.
   */
  const submitWithCheck = async (m: OutgoingMessage, mode: SendMode) => {
    if (readOnly || credModal?.pending) return;
    void sendMessage(m, mode);
  };
  const [pendingEdit, setPendingEdit] = useState<{ sessionId: string; text: string } | null>(null);
  const editResend = async (text: string, key: string) => {
    const send = (m: string) => void submitWithCheck({ text: m, display: m, images: [], files: [] }, runActive ? 'queue' : 'auto');
    if (key === lastUserItem?.key || !current) return send(text);
    // Earlier message: branch the session just before it (later turns stay in the original), then send the edit there.
    const mid = Number(/^h(\d+)$/.exec(key)?.[1]);
    if (!mid) return send(text);
    const child = await sess.fork(current.id, mid);
    if (!child) return addNotice(ht('hermes.c.send_fail'), 'error');
    setPendingEdit({ sessionId: child, text });
    await openSession(child);
  };
  useEffect(() => {
    if (!pendingEdit || current?.id !== pendingEdit.sessionId) return;
    const { text } = pendingEdit;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot hand-off after the branch session opened
    setPendingEdit(null);
    void submitWithCheck({ text, display: text, images: [], files: [] }, 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEdit, current?.id]);

  // ------------------------------------------------------------ session actions (sidebar / header)
  const renameSession = async (id: string, title: string) => {
    if (!title.trim()) throw new Error(ht('hermes.c.title_required'));
    await sess.rename(id, title);
    setCurrent((c) => (c && c.id === id ? { ...c, title: title.trim() } : c));
  };
  // Soft delete: rows disappear at once, the API call runs after a 6 s undo window (or on pagehide, via keepalive).
  const [softDeleted, setSoftDeleted] = useState<Set<string>>(() => new Set());
  const pendingDel = useRef<Map<number, { ids: string[]; timer: ReturnType<typeof setTimeout> }>>(new Map());
  const delSeq = useRef(0);
  const unhide = (ids: string[]) =>
    setSoftDeleted((s) => {
      const n = new Set(s);
      ids.forEach((i) => n.delete(i));
      return n;
    });
  const commitDelete = async (ids: string[]) => {
    const failed = await sess.removeMany(ids);
    const locks = readLocks();
    let dirty = false;
    ids.filter((i) => !failed.includes(i)).forEach((i) => {
      if (locks[i]) {
        delete locks[i];
        dirty = true;
      }
    });
    if (dirty) writeLocks(locks);
    unhide(ids);
    if (failed.length) toast.error(failed.length === 1 ? ht('hermes.c.del_fail1') : ht('hermes.c.del_failn', { n: failed.length }), ht('hermes.c.del_restored'));
  };
  const deleteSessions = (ids: string[]) => {
    const list = ids.filter((id) => id !== wsStatus?.mainSessionId);
    if (!list.length) return;
    setSoftDeleted((s) => new Set([...s, ...list]));
    if (currentRef.current && list.includes(currentRef.current.id)) newChat();
    const key = ++delSeq.current;
    const timer = setTimeout(() => {
      pendingDel.current.delete(key);
      void commitDelete(list);
    }, 6000);
    pendingDel.current.set(key, { ids: list, timer });
    toast.show(
      {
        tone: 'info',
        title: list.length === 1 ? ht('hermes.c.deleted1') : ht('hermes.c.deletedn', { n: list.length }),
        action: {
          label: ht('hermes.c.undo'),
          onClick: () => {
            const p = pendingDel.current.get(key);
            if (!p) return;
            clearTimeout(p.timer);
            pendingDel.current.delete(key);
            unhide(p.ids);
            toast.ok(p.ids.length === 1 ? ht('hermes.c.del_cancelled') : ht('hermes.c.restoredn', { n: p.ids.length }));
          },
        },
      },
      6000,
    );
  };
  useEffect(() => {
    const flush = () => {
      pendingDel.current.forEach((p) => {
        clearTimeout(p.timer);
        p.ids.forEach((id) => void fetch(`/api/hermes/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }).catch(() => undefined));
      });
      pendingDel.current.clear();
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);
  const forkSession = async (id: string) => {
    const child = await sess.fork(id);
    if (child) await openSession(child);
  };

  // ------------------------------------------------------------ chat actions (tool cards, credential + clarify cards)
  const panelOpenNow = isDesktop ? !panelHidden : sheetOpen;
  const openPanel = useCallback((mode: BrowserMode) => {
    setRightTab('browser');
    surface.setModePick(mode);
    if (mode === 'screen') surface.setScreenWanted(true);
    if (window.matchMedia('(min-width: 1024px)').matches) {
      setPanelHidden(false);
      lsSet(LS.panelHidden, '0');
    } else setSheetOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestCredential = useCallback((origin: string | null, key?: string, name?: string) => setCredModal((cur) => (cur?.pending ? cur : { origin, key, name })), []);

  const sendRef = useRef<(m: OutgoingMessage, mode?: SendMode) => Promise<void>>(async () => undefined);
  useEffect(() => {
    sendRef.current = sendMessage;
  });

  // A steer that Hermes never read before the run finished is sent on its own as a follow-up message.
  useEffect(() => {
    const v = views.find((x) => x.status === 'completed' && !!x.pendingSteer && !autoSteerSent.current.has(x.runId));
    if (!v || !v.pendingSteer || readOnly || v.sessionId !== current?.id) return;
    autoSteerSent.current.add(v.runId);
    const text = v.pendingSteer;
    addNotice(ht('hermes.c.steer_resent'), 'info');
    void sendRef.current({ text, display: text, images: [], files: [] }, 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views, current?.id, readOnly]);

  /** Tell Hermes something mid-run (steer) or as a new message; never contains secrets. */
  const tellHermes = useCallback(
    async (text: string, steerPrefix: string) => {
      const r = views.find((v) => v.status === 'running');
      if (r) {
        const res = await runs.steer(r.runId, `${steerPrefix}${text}`);
        addNotice(res.ok ? ht('hermes.c.steer_ok') : (res.error ?? ht('hermes.c.steer_fail')), res.ok ? 'info' : 'error');
        return;
      }
      if (currentRef.current && currentRef.current.source && currentRef.current.source !== 'api_server') return;
      await sendRef.current({ text, display: text, images: [], files: [] }, 'auto');
    },
    [views, runs, addNotice],
  );

  const answerClarify = useCallback(
    (text: string) => {
      const v = views.find((x) => x.pendingClarify);
      if (v?.pendingClarify) {
        void runs.clarify(v.runId, v.pendingClarify.requestId, text).then((r) => {
          if (!r.ok) addNotice(r.error ?? ht('hermes.c.answer_fail'), 'error');
        });
        return;
      }
      void tellHermes(text, '[Jawaban pengguna atas pertanyaan klarifikasi] ');
    },
    [views, runs, tellHermes, addNotice],
  );

  const onCredentialSaved = (c: SavedCredential, st: CredModalState) => {
    setCredModal(null);
    if (st.key) setResolvedCreds((s) => new Set([...s, st.key as string]));
    addNotice(ht(c.where === 'bitwarden' ? 'hermes.c.cred_saved_bw' : 'hermes.c.cred_saved', { name: c.name, origin: c.origin }), 'info');
    if (st.pending) {
      void sendMessage(st.pending, st.pendingMode ?? 'auto');
      return;
    }
    const msg = `Kredensial untuk ${c.origin} sudah tersedia di vault (nama: ${c.name}). Lanjutkan login memakai browser_vault (action=list, lalu fill dengan handle tersebut).`;
    if (currentRef.current) void tellHermes(msg, '[Portal] ');
  };
  const onCredentialSkip = (st: CredModalState) => {
    setCredModal(null);
    if (st.siteKey) skippedSitesRef.current.add(st.siteKey);
    if (st.pending) void sendMessage(st.pending, st.pendingMode ?? 'auto');
  };
  const onCredentialClose = (st: CredModalState) => {
    setCredModal(null);
    if (!st.pending) return;
    setInput((cur) => cur || st.pending?.display || '');
    if (st.pending.images.length || st.pending.files.length) addNotice(ht('hermes.c.unsent'), 'info');
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  // Hermes asked for a login with the [[NEED_CREDENTIAL …]] marker: open the secure form once per marker.
  useEffect(() => {
    if (runActive || loadingHistory || credModal || readOnly) return;
    let idx = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (!it) continue;
      if (it.kind === 'user') break;
      if (it.kind === 'assistant') {
        idx = i;
        break;
      }
    }
    const it = idx >= 0 ? items[idx] : undefined;
    if (!it || it.kind !== 'assistant' || it.streaming) return;
    const mk = parseNeedMarkers(it.text)[0];
    if (!mk || resolvedCreds.has(it.key)) return;
    const id = `${current?.id ?? 'baru'}|${mk.origin ?? ''}|${strHash(it.text)}`;
    if (markerSeen(id)) return;
    markMarkerSeen(id);
    const sid = current?.id ?? null;
    void (async () => {
      const r = mk.origin ? await checkCredential(mk.origin) : null;
      if ((currentRef.current?.id ?? null) !== sid || (r && r.hermes.match)) return;
      const host = hostOf(mk.origin).replace(/^www\./, '');
      setCredModal((cur) =>
        cur
          ? cur
          : {
              origin: mk.origin,
              key: it.key,
              name: mk.name || undefined,
              intro: ht('hermes.c.cred.need', { forhost: host ? ht('hermes.c.for_host', { host }) : '' }),
            },
      );
    })();
  }, [items, runActive, loadingHistory, credModal, readOnly, resolvedCreds, current?.id]);

  const chatActions = useMemo<ChatActions>(
    () => ({ openPanel, requestCredential, answerClarify, resolvedCreds, canAct: !readOnly, streaming: runActive }),
    [openPanel, requestCredential, answerClarify, resolvedCreds, readOnly, runActive],
  );

  // ------------------------------------------------------------ derived UI
  const browserVisible = rightTab === 'browser' && panelOpenNow;
  const screenActive = browserVisible && surface.browserMode === 'screen' && (surface.screenWanted || !!surface.screenAgent);
  const watchingUse = !!surface.agentUse && browserVisible && surface.browserMode === surface.agentUse.mode;
  const useChip = !!surface.agentUse && !watchingUse;
  const useLive = !!surface.agentUse && runActive;
  const useDot = useLive && !watchingUse;

  const shownModel = modelChoice?.model ?? current?.model ?? models?.current.model ?? '';
  const modelTooltip = modelChoice
    ? tr('hermes.c.model_manual', { provider: modelChoice.provider, model: modelChoice.model })
    : current?.model
      ? tr('hermes.c.model_session', { model: current.model })
      : tr('hermes.c.model_default', { provider: models?.current.provider ?? '', model: models?.current.model ?? '-' });

  const lastItem = items[items.length - 1];
  const showRetry = !runActive && !readOnly && !!lastUserItem && !!lastItem && lastItem.kind === 'notice' && lastItem.tone === 'error';

  const statusView =
    activeRun ??
    [...views].reverse().find((v) => !dismissed.has(v.runId) && !retired.has(v.runId) && (v.status === 'failed' || v.status === 'cancelled' || v.status === 'interrupted' || (v.status === 'completed' && !!v.pendingSteer))) ??
    null;
  const planTodos = [...views].reverse().find((v) => v.todos.length)?.todos ?? [];
  const planAgents = [...views].reverse().find((v) => v.subagents.length)?.subagents ?? [];

  const queuedChips: QueuedChip[] = queuedViews.map((v) => ({ runId: v.runId, label: v.userDisplay.replace(/\s+/g, ' ').slice(0, 80) || tr('hermes.c.queued_msg') }));
  const pill = activeRun ? { label: statusLabel(activeRun.status), tone: statusTone(activeRun.status), busy: activeRun.status === 'running' || activeRun.status === 'stopping' } : null;

  const sidebar = (
    <SessionSidebar
      className="min-h-0 flex-1"
      sessions={sess.sessions.filter((x) => x.id !== wsStatus?.mainSessionId && !softDeleted.has(x.id) && !(wsStatus?.hiddenSessionIds ?? []).includes(x.id)).map(toSidebar)}
      main={{ exists: !!wsStatus?.mainSessionId, unread: wsStatus?.unread ?? 0, running: !!wsStatus?.running, active: inMain }}
      onOpenMain={() => void openMain()}
      currentId={current?.id ?? null}
      runStatusBySession={runStatusBySession}
      unreadBySession={unread}
      loading={sess.loading}
      onSelect={(id) => void openSession(id)}
      onNewChat={newChat}
      onRename={renameSession}
      onDelete={deleteSessions}
      onPin={sess.pin}
      onArchive={sess.archive}
      onFork={forkSession}
      onExport={sess.exportSession}
      showArchived={sess.showArchived}
      onToggleArchived={() => sess.setShowArchived(!sess.showArchived)}
      allSources={sess.allSources}
      onToggleAllSources={() => sess.setAllSources(!sess.allSources)}
    />
  );

  // panel resize (pointer drag + arrow keys)
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = panelW;
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.min(PANEL_MAX, Math.max(PANEL_MIN, startW + (startX - ev.clientX)));
      setPanelW(w);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      lsSet(LS.panelWidth, String(Math.round(w)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const wsFull = WORKSPACE_TABS.includes(rightTab); // workspace tabs: full-screen sheet on mobile
  const openWsTab = (t: RightTab) => {
    setTab(t);
    if (isDesktop) setPanelHiddenPersist(false);
    else setSheetOpen(true);
  };
  const sendToChat = (text: string) => {
    setInput((cur) => (cur ? `${cur}
${text}` : text));
    if (!isDesktop) setSheetOpen(false);
    setTimeout(() => textareaRef.current?.focus(), 0);
  };
  const panelClass = cn(
    sheetOpen ? 'ui-slide-up flex' : 'hidden',
    panelHidden && 'lg:!hidden',
    'fixed inset-x-0 bottom-0 z-40 flex-col bg-surface shadow-sheet',
    wsFull ? 'h-[100dvh]' : 'h-[88dvh] rounded-t-2xl',
    'lg:static lg:z-auto lg:flex lg:h-auto lg:max-w-[56rem] lg:shrink-0 lg:animate-none lg:rounded-none lg:border-l lg:border-line lg:shadow-none',
  );

  // ------------------------------------------------------------ command palette + shortcuts
  const focusSidebarSearch = () => {
    if (isDesktop && sidebarCollapsed) setSidebarPersist(false);
    else if (!isDesktop) setDrawerOpen(true);
    setTimeout(() => document.getElementById('hermes-session-search')?.focus(), 90);
  };
  useEffect(() => {
    shortcutsRef.current = {
      toggleSidebar: () => (isDesktop ? setSidebarPersist(!sidebarCollapsed) : setDrawerOpen((o) => !o)),
      togglePanel: () => (isDesktop ? setPanelHiddenPersist(!panelHidden) : setSheetOpen((o) => !o)),
      openMain: () => void openMain(),
      openTab: (t) => openWsTab(t),
    };
  });
  const commands: Command[] = [
    { id: 'new', group: 'Chat', label: tr('hermes.c.cmd.new'), icon: <IconPlus size={16} />, shortcut: 'Ctrl Shift O', keywords: 'new baru percakapan chat conversation', run: newChat },
    { id: 'main', group: 'Chat', label: tr('hermes.c.cmd.main'), icon: <IconHome size={16} />, shortcut: 'Alt M', keywords: 'main proaktif proactive', run: () => void openMain() },
    { id: 'search', group: 'Chat', label: tr('hermes.c.cmd.search'), icon: <IconSearch size={16} />, keywords: 'cari sesi riwayat search session history', run: focusSidebarSearch },
    { id: 'focus', group: 'Chat', label: tr('hermes.c.cmd.focus'), icon: <IconArrowRight size={16} />, shortcut: '/', run: () => textareaRef.current?.focus() },
    ...(current
      ? [
          { id: 'exp-md', group: 'Chat', label: tr('hermes.c.cmd.exp_md'), icon: <IconDownload size={16} />, run: () => sess.exportSession(current.id, 'md') },
          { id: 'exp-json', group: 'Chat', label: tr('hermes.c.cmd.exp_json'), icon: <IconDownload size={16} />, run: () => sess.exportSession(current.id, 'json') },
        ]
      : []),
    { id: 'idea', group: 'Workspace', label: tr('hermes.c.cmd.idea'), icon: <IconLightbulb size={16} />, keywords: 'ide catat idea note', run: () => { openWsTab('ideas'); setTimeout(() => document.getElementById('idea-capture')?.focus(), 250); } },
    { id: 'settings', group: 'Workspace', label: tr('hermes.c.cmd.settings'), icon: <IconSliders size={16} />, keywords: 'pengaturan settings', run: () => openWsTab('workspace') },
    { id: 'browser', group: 'Panel', label: panelOpenNow && rightTab === 'browser' ? tr('hermes.c.cmd.browser_hide') : tr('hermes.c.cmd.browser_show'), icon: <IconGlobe size={16} />, keywords: 'browser layar pc', run: () => (panelOpenNow && rightTab === 'browser' ? (isDesktop ? setPanelHiddenPersist(true) : setSheetOpen(false)) : openWsTab('browser')) },
    { id: 'panel', group: 'Panel', label: panelOpenNow ? tr('hermes.c.cmd.panel_hide') : tr('hermes.c.cmd.panel_show'), icon: <IconPanelRight size={16} />, shortcut: 'Ctrl .', run: () => shortcutsRef.current.togglePanel() },
    { id: 'sidebar', group: 'Panel', label: tr('hermes.c.cmd.sidebar'), icon: <IconPanelLeft size={16} />, shortcut: 'Ctrl B', run: () => shortcutsRef.current.toggleSidebar() },
    ...RIGHT_TABS.map((t, i) => ({ id: `tab-${t.id}`, group: 'Panel', label: tr('hermes.c.cmd.panel_tab', { label: t.label }), icon: TAB_ICON[t.id] ?? <IconListChecks size={16} />, shortcut: i < 9 ? `Alt ${i + 1}` : undefined, keywords: t.id, run: () => openWsTab(t.id) })),
  ];

  // /compress: ask for a summary, then continue in a fresh session seeded with it
  const [compress, setCompress] = useState<{ from: string; base: number } | null>(null);
  const [seed, setSeed] = useState<string | null>(null);
  const startCompress = () => {
    if (!current) return addNotice(tr('hermes.cmd.no_session'), 'info');
    if (runActive) return addNotice(tr('hermes.cmd.compress_busy'), 'info');
    const text = tr('hermes.cmd.compress_prompt');
    setCompress({ from: current.id, base: items.length });
    addNotice(tr('hermes.cmd.compress_start'), 'info');
    void sendMessage({ text, display: text, images: [], files: [] }, 'auto');
  };
  useEffect(() => {
    if (!compress || runActive) return;
    if (current?.id !== compress.from) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the user left the session: abandon
      setCompress(null);
      return;
    }
    const last = [...items.slice(compress.base)].reverse().find((it) => it.kind === 'assistant' && !it.streaming && it.text.trim());
    if (!last || last.kind !== 'assistant') return;
    setCompress(null);
    setSeed(last.text.trim());
    newChat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compress, runActive, items, current?.id]);
  useEffect(() => {
    if (seed === null || current !== null) return;
    const text = tr('hermes.cmd.compress_seed', { summary: seed });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot hand-off into the fresh session
    setSeed(null);
    void sendMessage({ text, display: text, images: [], files: [] }, 'auto').then(() => addNotice(tr('hermes.cmd.compress_done'), 'info'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, current]);
  const startGoal = (goal: string) => {
    const text = tr('hermes.cmd.goal_prompt', { goal });
    void ws('/goals', { method: 'POST', body: { title: goal.slice(0, 200) } })
      .then(() => addNotice(tr('hermes.cmd.goal_saved'), 'info'))
      .catch(() => undefined);
    void sendMessage({ text, display: text, images: [], files: [] }, runActive ? 'queue' : 'auto');
  };

  // "/" menu in the composer: Hermes command names mapped to portal actions
  const slashCmds: SlashCommand[] = [
    { id: 'new', label: 'new', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.new'), run: newChat },
    { id: 'retry', label: 'retry', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.regen'), run: regenerate },
    { id: 'stop', label: 'stop', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.stop'), run: () => runningRun && stopRun(runningRun.runId) },
    { id: 'compress', label: 'compress', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.compress'), run: startCompress },
    { id: 'goal', label: 'goal', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.goal'), arg: { hint: tr('hermes.cmd.tpl_arg'), run: startGoal } },
    { id: 'branch', label: 'branch', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.branch'), run: () => (current ? void forkSession(current.id) : addNotice(tr('hermes.cmd.no_session'), 'info')) },
    { id: 'title', label: 'title', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.title'), arg: { hint: tr('hermes.cmd.tpl_arg'), run: (t) => (current ? void renameSession(current.id, t).catch((e: unknown) => addNotice(e instanceof Error ? e.message : String(e), 'error')) : addNotice(tr('hermes.cmd.no_session'), 'info')) } },
    {
      id: 'export',
      label: 'export',
      group: tr('hermes.cmd.g.session'),
      hint: tr('hermes.cmd.export'),
      choices: () => (current ? (['md', 'json'] as const).map((f) => ({ id: f, label: f.toUpperCase(), run: () => sess.exportSession(current.id, f) })) : []),
    },
    { id: 'sessions', label: 'sessions', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.sessions'), run: focusSidebarSearch },
    { id: 'main', label: 'main', group: tr('hermes.cmd.g.session'), hint: tr('hermes.cmd.main'), run: () => void openMain() },
    {
      id: 'status',
      label: 'status',
      group: tr('hermes.cmd.g.session'),
      hint: tr('hermes.cmd.status'),
      run: () => addNotice(tr('hermes.cmd.status_msg', { model: shownModel || '-', effort: effortLabel(effort), id: current?.id ?? '-' }), 'info'),
    },
    {
      id: 'model',
      label: 'model',
      group: tr('hermes.cmd.g.config'),
      hint: tr('hermes.cmd.model'),
      choices: () => [
        { id: 'default', label: tr('hermes.cmd.model_default'), hint: models?.current.model, current: !modelChoice, run: () => chooseModel(null) },
        ...(models?.providers ?? []).flatMap((p) =>
          p.models.map((m) => ({ id: `${p.slug}::${m}`, label: m, hint: p.name, current: modelChoice?.model === m && modelChoice.provider === p.slug, run: () => chooseModel({ provider: p.slug, model: m }) })),
        ),
      ],
    },
    {
      id: 'reasoning',
      label: 'reasoning',
      group: tr('hermes.cmd.g.config'),
      hint: tr('hermes.cmd.reasoning'),
      choices: () => EFFORTS.map((e) => ({ id: e.id, label: e.label, current: effort === e.id, run: () => chooseEffort(e.id) })),
    },
    { id: 'voice', label: 'voice', group: tr('hermes.cmd.g.config'), hint: tr('hermes.cmd.voice'), run: () => void openVoice() },
    { id: 'browser', label: 'browser', group: tr('hermes.cmd.g.panels'), hint: tr('hermes.cmd.browser'), run: () => openWsTab('browser') },
    {
      id: 'panel',
      label: 'panel',
      group: tr('hermes.cmd.g.panels'),
      hint: tr('hermes.cmd.panel'),
      choices: () => RIGHT_TABS.map((t) => ({ id: t.id, label: t.label, run: () => openWsTab(t.id) })),
    },
    { id: 'summarize', label: 'summarize', group: tr('hermes.cmd.g.prompts'), hint: tr('hermes.cmd.summarize'), insert: `${tr('hermes.cmd.summarize')}: ` },
    { id: 'explain', label: 'explain', group: tr('hermes.cmd.g.prompts'), hint: tr('hermes.cmd.explain'), insert: `${tr('hermes.cmd.explain')}: ` },
    { id: 'translate', label: 'translate', group: tr('hermes.cmd.g.prompts'), hint: tr('hermes.cmd.translate'), insert: `${tr('hermes.cmd.translate')}: ` },
  ];

  return (
    <div className="-m-4 flex h-[calc(100dvh-3.5rem)] min-h-0 overflow-hidden bg-surface text-fg sm:-m-6" style={vvHeight ? { height: `${vvHeight}px` } : undefined}>
      <HermesToasts />
      <Toaster />
      <VoiceMode open={voiceOpen} onClose={() => setVoiceOpen(false)} sessionId={current?.id ?? null} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      {/* ---------------- Left: sessions */}
      {isDesktop && !sidebarCollapsed && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sunken xl:w-72" aria-label={tr('hermes.c.sessions')}>
          {sidebar}
          <button
            type="button"
            className="ui-press flex h-9 items-center gap-2 border-t border-line px-4 text-xs text-fg-subtle hover:bg-hover hover:text-fg"
            onClick={() => setSidebarPersist(true)}
          >
            <IconPanelLeft size={14} />
            {tr('hermes.c.hide_list')}
            <span className="ml-auto text-[10.5px] opacity-70">Ctrl B</span>
          </button>
        </aside>
      )}
      {!isDesktop && drawerOpen && (
        <>
          <div className="ui-fade fixed inset-0 z-40 bg-[var(--scrim)]" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
          <aside className="ui-slide-left fixed inset-y-0 left-0 z-50 flex w-[88vw] max-w-sm flex-col bg-sunken pt-[env(safe-area-inset-top)] shadow-sheet" aria-label={tr('hermes.c.sessions')} role="dialog" aria-modal="true">
            <div className="flex items-center justify-between px-3 pt-2">
              <span className="text-sm font-semibold">{tr('hermes.c.conversations')}</span>
              <IconButton aria-label={tr('hermes.c.close_sessions')} icon={<IconX />} onClick={() => setDrawerOpen(false)} tooltip={false} />
            </div>
            {sidebar}
          </aside>
        </>
      )}

      {/* ---------------- Conversation */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size]" aria-label={tr('hermes.c.chat_label')}>
        <HermesHeader
          title={current ? current.title || current.preview || tr('hermes.c.session_title') : tr('hermes.c.cmd.new')}
          canRename={!!current && !readOnly}
          onRename={(t) => renameSession(current?.id ?? '', t)}
          gateway={gateway}
          model={shownModel}
          modelIsDefault={!modelChoice}
          modelTooltip={modelTooltip}
          pill={pill}
          isDesktop={isDesktop}
          onOpenDrawer={() => setDrawerOpen(true)}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarPersist(false)}
          onNewChat={newChat}
          canExport={!!current}
          onExport={(f) => current && sess.exportSession(current.id, f)}
          panelOpen={panelOpenNow}
          onTogglePanel={() => (isDesktop ? setPanelHiddenPersist(!panelHidden) : setSheetOpen((o) => !o))}
          panelDot={useDot || runActive}
          panelDotLabel={useDot ? tr('hermes.c.panel_using', { what: surface.agentUse?.label ?? 'browser' }) : tr('hermes.c.panel_working')}
          onOpenPalette={() => setPaletteOpen(true)}
        />
        <WorkspaceStrip status={wsStatus} onOpenTab={openWsTab} onOpenMain={() => void openMain()} mainActive={inMain} hasMain={!!wsStatus?.mainSessionId} />
        {mainError && (
          <p className="border-b border-brand-200 bg-brand-50 px-4 py-1.5 text-xs text-brand-800" role="alert">
            {mainError}
          </p>
        )}

        <div className="relative min-h-0 flex-1">
          <div ref={scrollRef} onScroll={onScroll} className="scroll-thin h-full overflow-y-auto px-3 pb-5 sm:px-6" role="log" aria-live="off" aria-label={tr('hermes.c.conversation_log')} aria-busy={runActive}>
            {statusView && (
              <StatusRow
                view={statusView}
                onStop={() => stopRun(statusView.runId)}
                onDismiss={() => setDismissed((p) => new Set(p).add(statusView.runId))}
              />
            )}
            <div className="mx-auto max-w-3xl space-y-5 pt-5 pb-4">
              {loadingHistory && (
                <div className="space-y-5" aria-label={tr('hermes.c.loading_history')}>
                  <div className="ui-skel ml-auto h-10 w-2/5 !rounded-2xl" />
                  <div className="space-y-2">
                    <div className="ui-skel h-4 w-11/12" />
                    <div className="ui-skel h-4 w-4/5" />
                    <div className="ui-skel h-4 w-3/5" />
                  </div>
                </div>
              )}
              {!loadingHistory && items.length === 0 && (
                <div className="mx-auto mt-10 max-w-xl sm:mt-[12vh]">
                  <div className="mb-5 flex size-10 items-center justify-center rounded-xl bg-fg text-base font-semibold text-surface">H</div>
                  <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem] sm:leading-9">{tr('hermes.c.hello', { username })}</h2>
                  <p className="mt-2 max-w-md text-[0.938rem] leading-relaxed text-pretty text-fg-muted">
                    {tr('hermes.c.background')}
                  </p>
                  {!readOnly && (
                    <ul className="mt-7 divide-y divide-line overflow-hidden rounded-xl border border-line">
                      {STARTERS.map((s) => (
                        <li key={s.title}>
                          <button
                            type="button"
                            className="ui-press group flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-hover"
                            onClick={() => {
                              setInput(s.text);
                              setTimeout(() => textareaRef.current?.focus(), 0);
                            }}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-medium">{s.title}</span>
                              <span className="block truncate text-[13px] text-fg-subtle">{s.text}</span>
                            </span>
                            <IconArrowRight size={16} className="shrink-0 -translate-x-1 text-fg-subtle opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-5 hidden flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-subtle sm:flex">
                    {tr('hermes.c.press')}
                    <kbd className="rounded border border-line-strong bg-sunken px-1 py-px font-sans">Ctrl</kbd>
                    <kbd className="rounded border border-line-strong bg-sunken px-1 py-px font-sans">K</kbd>
                    {tr('hermes.c.for_all_cmds')}
                  </p>
                </div>
              )}
              <ChatActionsContext.Provider value={chatActions}>
                <ChatItems items={items} streaming={runActive} readOnly={readOnly} onEditResend={editResend} onRegenerate={regenerate} onApprove={answerApproval} onClarify={answerClarifyCard} />
              </ChatActionsContext.Provider>
              {showRetry && (
                <div>
                  <Button size="sm" onClick={regenerate} leading={<IconRefresh size={14} />}>
                    {tr('hermes.c.retry')}
                  </Button>
                </div>
              )}
            </div>
          </div>
          {showJump && (
            <IconButton
              aria-label={tr('hermes.c.to_bottom')}
              icon={<IconArrowDown size={18} />}
              variant="secondary"
              onClick={jumpToBottom}
              tooltipPlacement="top"
              className="ui-fade absolute bottom-3 left-1/2 -translate-x-1/2 !rounded-full shadow-pop"
            />
          )}
        </div>
        <p className="sr-only" aria-live="polite" role="status">
          {liveMsg}
        </p>

        {/* Composer: always enabled */}
        <div className="shrink-0 bg-surface px-3 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6">
          {readOnly ? (
            <p className="mx-auto max-w-3xl py-3 text-center text-xs text-fg-muted">{tr('hermes.c.readonly', { source: current?.source ?? '' })}</p>
          ) : (
            <>
              {(useChip || credChecking) && (
                <div className="mx-auto mb-1.5 flex max-w-3xl flex-wrap items-center gap-2">
                  {useChip && surface.agentUse && (
                    <span className="inline-flex max-w-full items-center rounded-full border border-line bg-surface text-xs">
                      <button
                        type="button"
                        className="ui-press flex min-h-8 min-w-0 items-center gap-2 rounded-l-full py-1 pr-2 pl-3 text-left hover:bg-hover [@media(pointer:coarse)]:min-h-10"
                        onClick={() => openPanel(surface.agentUse?.mode ?? 'cdp')}
                        aria-label={tr('hermes.c.view_in_panel', { what: surface.agentUse.mode === 'cdp' ? tr('hermes.c.what_browser') : tr('hermes.c.what_screen') })}
                      >
                        <span className="relative flex size-2 shrink-0" aria-hidden="true">
                          <span className={cn('relative inline-flex size-2 rounded-full', useLive ? 'ui-live bg-accent' : 'bg-neutral-400')} />
                        </span>
                        <span className="truncate text-fg-muted">
                          {tr(useLive ? 'hermes.c.using_now' : 'hermes.c.used_before', { label: surface.agentUse.label })}
                        </span>
                        <span className="shrink-0 font-medium text-accent">{tr('hermes.c.view')}</span>
                      </button>
                      <button type="button" className="ui-press flex h-8 w-8 shrink-0 items-center justify-center rounded-r-full text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10" onClick={() => surface.setAgentUse(null)} aria-label={tr('hermes.c.hide_notice')}>
                        <IconX size={14} />
                      </button>
                    </span>
                  )}
                  {credChecking && (
                    <span className="inline-flex min-h-8 items-center gap-2 rounded-full bg-hover px-3 text-xs text-fg-muted" role="status">
                      <IconLoader size={13} className="ui-spin text-accent" />
                      {tr('hermes.c.checking_cred', { site: credChecking })}
                    </span>
                  )}
                </div>
              )}
              <Composer
                value={input}
                onChange={setInput}
                onSend={(m, mode) => {
                  setInput('');
                  void submitWithCheck(m, mode);
                }}
                onStop={() => runningRun && stopRun(runningRun.runId)}
                runActive={runActive}
                stopping={runningRun?.status === 'stopping'}
                queued={queuedChips}
                onCancelQueued={stopRun}
                disabled={gateway?.ok === false}
                placeholder={gateway?.ok === false ? tr('hermes.c.ph.unavailable') : runActive ? tr('hermes.c.ph.steer') : current ? tr('hermes.c.ph.reply') : tr('hermes.c.ph.ask')}
                textareaRef={textareaRef}
                commands={slashCmds}
                onSlashOpen={() => void loadModels()}
                leftTools={
                  <>
                    <VoiceButton onOpen={() => void openVoice()} disabled={gateway?.ok === false} />
                    <button
                      type="button"
                      className="ui-press flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50 [@media(pointer:coarse)]:h-11"
                      onClick={() => requestCredential(null)}
                      aria-label={tr('hermes.c.save_cred_aria')}
                      title={tr('hermes.c.save_cred_title')}
                      disabled={gateway?.ok === false}
                    >
                      <IconLock size={15} />
                      <span className="hidden sm:inline">{tr('hermes.c.credential')}</span>
                    </button>
                    <ModelPicker data={models} loading={modelsLoading} error={modelsError} choice={modelChoice} sessionModel={current?.model} onOpen={() => void loadModels()} onChange={chooseModel} />
                    <EffortPicker value={effort} onChange={chooseEffort} />
                  </>
                }
              />
              <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-fg-subtle">{tr('hermes.c.disclaimer')}</p>
            </>
          )}
        </div>
      </section>

      {credModal && (
        <CredentialModal
          origin={credModal.origin}
          nameHint={credModal.name}
          intro={credModal.intro}
          mfaEnabled={mfaEnabled}
          onClose={() => onCredentialClose(credModal)}
          onSaved={(c) => onCredentialSaved(c, credModal)}
          onSkip={credModal.pending ? () => onCredentialSkip(credModal) : undefined}
        />
      )}

      {/* ---------------- Right panel (desktop column / mobile sheet) */}
      {isDesktop && !panelHidden && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={tr('hermes.c.resize')}
          aria-valuenow={panelW}
          aria-valuemin={PANEL_MIN}
          aria-valuemax={PANEL_MAX}
          tabIndex={0}
          className="group/rz relative hidden w-0 shrink-0 cursor-col-resize touch-none outline-none lg:block"
          onPointerDown={startResize}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const w = Math.min(PANEL_MAX, Math.max(PANEL_MIN, panelW + (e.key === 'ArrowLeft' ? 24 : -24)));
            setPanelW(w);
            lsSet(LS.panelWidth, String(w));
          }}
        >
          <span className="absolute inset-y-0 -left-1.5 w-3 after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:bg-accent after:opacity-0 after:transition-opacity group-hover/rz:after:opacity-60 group-focus-visible/rz:after:opacity-100" />
        </div>
      )}
      {sheetOpen && <div className="ui-fade fixed inset-0 z-30 bg-[var(--scrim)] lg:hidden" onClick={() => setSheetOpen(false)} aria-hidden="true" />}
      <div className={panelClass} style={isDesktop ? { width: panelW } : undefined} data-sheet-root>
        <SheetHandle onClose={() => setSheetOpen(false)} />
        <RightPanel
          className="flex min-h-0 flex-1 flex-col"
          tab={rightTab}
          onTab={setTab}
          visible={panelOpenNow}
          onClose={() => setSheetOpen(false)}
          mfaEnabled={mfaEnabled}
          todos={planTodos}
          subagents={planAgents}
          planBusy={runActive}
          items={items}
          browserState={surface.browserState}
          screenState={surface.screenState}
          browserMode={surface.browserMode}
          modePick={surface.modePick}
          onPickMode={(m) => {
            surface.setModePick(m);
            if (m === 'screen') surface.setScreenWanted(true);
          }}
          screenActive={screenActive}
          screenAgent={surface.screenAgent}
          onBrowserState={surface.onBrowserState}
          onScreenState={surface.onScreenState}
          onScreenConnect={() => surface.setScreenWanted(true)}
          onScreenDisconnect={() => {
            surface.setScreenWanted(false);
            surface.setScreenAgent(null);
          }}
          sessionId={current?.id ?? null}
          model={shownModel}
          effortLabel={effortLabel(effort)}
          views={views}
          sessionTokens={{ input: current?.input_tokens, output: current?.output_tokens }}
          onExport={current ? (f) => sess.exportSession(current.id, f) : undefined}
          wsStatus={wsStatus}
          wsVersion={wsVersion}
          onWsChanged={bumpWs}
          onSendToChat={sendToChat}
        />
      </div>
    </div>
  );
}

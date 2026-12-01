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
import Composer, { type OutgoingMessage, type QueuedChip } from './Composer';
import CredentialModal, { type SavedCredential } from './CredentialModal';
import EffortPicker, { effortApi, effortLabel, readEffort, EFFORT_KEY, type EffortChoice } from './EffortPicker';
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
    onAuthLost: () => setNotices((p) => [...p, { kind: 'notice', key: nk(), text: 'Sesi login portal berakhir. Muat ulang halaman dan masuk lagi — tugas Hermes tetap berjalan.', tone: 'error' }]),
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
        setModelsError(d.error ?? 'Daftar model tidak tersedia.');
        return null;
      }
      modelsRef.current = d;
      setModels(d);
      return d;
    } catch {
      setModelsError('Daftar model tidak tersedia.');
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
        setGateway({ ok: false, reason: 'Portal tidak dapat menghubungi server.' });
      }
    })();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void loadModels();
  }, [loadModels]);

  // ------------------------------------------------------------ history + sessions
  const fetchHistory = useCallback(async (s: Session): Promise<Item[]> => {
    const res = await fetch(`/api/hermes/sessions/${encodeURIComponent(s.id)}/messages`, { cache: 'no-store' });
    const d = (await res.json().catch(() => ({}))) as { data?: RawMessage[]; error?: string };
    if (!res.ok) throw Object.assign(new Error(d.error ?? 'Gagal memuat riwayat.'), { status: res.status });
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
          const msg = e instanceof Error ? e.message : 'Gagal memuat riwayat.';
          const stale = (e as { status?: number }).status === 404 || /not found|tidak ditemukan/i.test(msg);
          if (stale) {
            // deleted / unknown id (old bookmark or stale last-session): fall back to a fresh chat
            currentRef.current = null;
            setCurrent(null);
            lsSet(LS_LAST, null);
            setNotices([{ kind: 'notice', key: nk(), text: 'Sesi yang dibuka tidak ditemukan (mungkin sudah dihapus). Memulai chat baru.', tone: 'info' }]);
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
      setMainError(e instanceof Error ? e.message : 'Gagal membuka Main');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSession]);

  const [voiceOpen, setVoiceOpen] = useState(false);
  const openVoice = useCallback(async () => {
    if (!currentRef.current) {
      try {
        const stamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        let r = await postJson('/api/hermes/sessions', { title: `Percakapan suara · ${stamp}` });
        if (!r.ok) r = await postJson('/api/hermes/sessions', { title: `Percakapan suara · ${stamp} · ${Math.random().toString(36).slice(2, 6)}` });
        const sNew = (r.data.session ?? null) as Session | null;
        if (!r.ok || !sNew) throw new Error('Gagal membuat sesi');
        currentRef.current = sNew;
        setCurrent(sNew);
        void sessRef.current.load();
      } catch (e) {
        // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
        addNotice(e instanceof Error ? e.message : 'Gagal membuka Mode Suara.', 'error');
        return;
      }
    }
    setVoiceOpen(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useVoiceShortcut(() => (voiceOpen ? setVoiceOpen(false) : void openVoice()));

  const newChat = useCallback(() => {
    lsSet(LS_NEW, '1');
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
    setLiveMsg(t === 'waiting_approval' ? 'Hermes menunggu persetujuan Anda.' : t === 'waiting_input' ? 'Hermes butuh input Anda.' : t === 'queued' ? 'Pesan antre di Hermes.' : 'Hermes sedang bekerja.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey]);
  const lastTerminal = useRef<string>('');
  useEffect(() => {
    const done = [...views].reverse().find((v) => !isActive(v.status) && v.status !== 'unknown');
    if (!done || lastTerminal.current === done.runId) return;
    lastTerminal.current = done.runId;
    setLiveMsg(done.status === 'completed' ? 'Jawaban Hermes selesai.' : done.status === 'failed' ? 'Tugas Hermes gagal.' : 'Tugas dihentikan.');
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
        if (!r.ok || !s) throw new Error(typeof r.data.error === 'string' ? r.data.error : 'Gagal membuat sesi');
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
            ? `Hermes sedang penuh (terlalu banyak tugas bersamaan).${ra > 0 ? ` Coba lagi sekitar ${ra} detik lagi.` : ' Coba lagi sebentar lagi.'}`
            : res.status === 409
              ? typeof res.data.error === 'string'
                ? res.data.error
                : 'Sesi sedang sibuk. Pilih "Antrekan" atau "Hentikan & kirim".'
              : res.status === 404
                ? 'Sesi tidak ditemukan di Hermes. Mulai chat baru.'
                : typeof res.data.error === 'string'
                  ? res.data.error
                  : `Gagal mengirim (HTTP ${res.status}).`;
        throw new Error(msg);
      }
      const out = res.data as unknown as StartRunResponse;
      if (out.mode === 'steer') {
        // Delivered into the running turn; the run.steered event renders the confirmation.
        addNotice('Pesan disisipkan ke tugas yang berjalan — Hermes akan membacanya di langkah berikutnya.', 'info');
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
      if (out.mode === 'queue') addNotice('Pesan diantrekan — akan dijalankan setelah tugas saat ini selesai.', 'info');
      void sess.load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal mengirim.';
      addNotice(msg, 'error');
      setLiveMsg(`Gagal: ${msg}`);
      setInput((cur) => cur || m.display);
      if (m.images.length || m.files.length) addNotice('Lampiran perlu dipilih ulang.', 'info');
    }
  };

  const stopRun = (runId: string) => {
    void runs.stop(runId).then((r) => {
      if (!r.ok) addNotice(r.error ?? 'Gagal menghentikan.', 'error');
    });
  };

  const answerApproval = async (_key: string, runId: string, choice: string, requestId?: string): Promise<boolean> => {
    if (!requestId) {
      addNotice('Permintaan persetujuan tidak punya ID — buka ulang sesi ini.', 'error');
      return false;
    }
    const r = await runs.approve(runId, requestId, choice);
    if (!r.ok) addNotice(r.error ?? 'Gagal mengirim jawaban.', 'error');
    return r.ok;
  };
  const answerClarifyCard = async (runId: string, requestId: string, answer: string): Promise<boolean> => {
    const r = await runs.clarify(runId, requestId, answer);
    if (!r.ok) addNotice(r.error ?? 'Gagal mengirim jawaban.', 'error');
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
   * Composer / edit send. A login request ("login ke canva") is checked against the vaults first;
   * with no saved login the secure credential form opens and the message waits for
   * "Simpan & lanjutkan" or "Kirim tanpa kredensial". The composer itself stays usable throughout.
   */
  const submitWithCheck = async (m: OutgoingMessage, mode: SendMode) => {
    if (readOnly || credModal?.pending) return;
    const intent = detectLoginIntent(m.display || m.text);
    if (!intent || skippedSitesRef.current.has(intent.key)) {
      void sendMessage(m, mode);
      return;
    }
    const siteLabel = intent.origin ? hostOf(intent.origin).replace(/^www\./, '') : intent.hint;
    setCredChecking(siteLabel);
    const r = await checkCredential(intent.origin ?? intent.hint);
    setCredChecking(null);
    if (!r || r.found) {
      void sendMessage(m, mode);
      return;
    }
    const bw = r.bitwarden;
    const intro =
      bw.match && !bw.shared
        ? `Login ${siteLabel} ada di Bitwarden tetapi belum dibagikan ke Hermes. Bagikan dari tab Vault, simpan login di sini, atau kirim tanpa kredensial.`
        : bw.status === 'locked'
          ? `Belum ada login ${siteLabel} di vault Hermes, dan Bitwarden sedang terkunci. Buka Bitwarden di bawah untuk menyimpan, atau simpan hanya di Hermes.`
          : `Belum ada login tersimpan untuk ${siteLabel}. Simpan dulu agar Hermes bisa login otomatis di browser yang bisa Anda pantau dan ambil alih.`;
    setCredModal({ origin: intent.origin, name: intent.origin ? undefined : intent.hint, intro, pending: m, pendingMode: mode, siteKey: intent.key });
  };
  const editResend = (text: string) => void submitWithCheck({ text, display: text, images: [], files: [] }, runActive ? 'queue' : 'auto');

  // ------------------------------------------------------------ session actions (sidebar / header)
  const renameSession = async (id: string, title: string) => {
    if (!title.trim()) throw new Error('Judul wajib diisi.');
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
    if (failed.length) toast.error(failed.length === 1 ? 'Gagal menghapus percakapan.' : `Gagal menghapus ${failed.length} percakapan.`, 'Percakapan dikembalikan ke daftar.');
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
        title: list.length === 1 ? 'Percakapan dihapus' : `${list.length} percakapan dihapus`,
        action: {
          label: 'Urungkan',
          onClick: () => {
            const p = pendingDel.current.get(key);
            if (!p) return;
            clearTimeout(p.timer);
            pendingDel.current.delete(key);
            unhide(p.ids);
            toast.ok(p.ids.length === 1 ? 'Penghapusan dibatalkan' : `${p.ids.length} percakapan dipulihkan`);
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
    addNotice('Arahan yang belum sempat dibaca dikirim otomatis sebagai pesan lanjutan.', 'info');
    void sendRef.current({ text, display: text, images: [], files: [] }, 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views, current?.id, readOnly]);

  /** Tell Hermes something mid-run (steer) or as a new message; never contains secrets. */
  const tellHermes = useCallback(
    async (text: string, steerPrefix: string) => {
      const r = views.find((v) => v.status === 'running');
      if (r) {
        const res = await runs.steer(r.runId, `${steerPrefix}${text}`);
        addNotice(res.ok ? 'Disampaikan ke Hermes yang sedang berjalan.' : (res.error ?? 'Gagal menyampaikan.'), res.ok ? 'info' : 'error');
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
          if (!r.ok) addNotice(r.error ?? 'Gagal mengirim jawaban.', 'error');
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
    const where = c.where === 'bitwarden' ? 'Bitwarden dan vault Hermes' : 'vault Hermes';
    addNotice(`Kredensial "${c.name}" untuk ${c.origin} tersimpan di ${where}.`, 'info');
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
    if (st.pending.images.length || st.pending.files.length) addNotice('Pesan belum dikirim. Lampiran perlu dipilih ulang.', 'info');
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
              intro: `Hermes membutuhkan login${host ? ` untuk ${host}` : ''} yang belum ada di vault. Simpan di sini — nilainya tidak masuk ke chat.`,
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
    ? `Model dipilih manual: ${modelChoice.provider} · ${modelChoice.model}`
    : `Model ${current?.model ? `sesi ini: ${current.model}` : `bawaan: ${models?.current.provider ?? ''} · ${models?.current.model ?? '-'}`}. Bawaan diatur di config.yaml Hermes (model.default); pilih model lain di kotak pesan.`;

  const lastItem = items[items.length - 1];
  const showRetry = !runActive && !readOnly && !!lastUserItem && !!lastItem && lastItem.kind === 'notice' && lastItem.tone === 'error';

  const statusView =
    activeRun ??
    [...views].reverse().find((v) => !dismissed.has(v.runId) && !retired.has(v.runId) && (v.status === 'failed' || v.status === 'cancelled' || v.status === 'interrupted' || (v.status === 'completed' && !!v.pendingSteer))) ??
    null;
  const planTodos = [...views].reverse().find((v) => v.todos.length)?.todos ?? [];
  const planAgents = [...views].reverse().find((v) => v.subagents.length)?.subagents ?? [];

  const queuedChips: QueuedChip[] = queuedViews.map((v) => ({ runId: v.runId, label: v.userDisplay.replace(/\s+/g, ' ').slice(0, 80) || 'Pesan dalam antrean' }));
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
    { id: 'new', group: 'Chat', label: 'Chat baru', icon: <IconPlus size={16} />, shortcut: 'Ctrl Shift O', keywords: 'new baru percakapan', run: newChat },
    { id: 'main', group: 'Chat', label: 'Buka Main (asisten proaktif)', icon: <IconHome size={16} />, shortcut: 'Alt M', keywords: 'main proaktif', run: () => void openMain() },
    { id: 'search', group: 'Chat', label: 'Cari percakapan', icon: <IconSearch size={16} />, keywords: 'cari sesi riwayat', run: focusSidebarSearch },
    { id: 'focus', group: 'Chat', label: 'Fokus ke kotak pesan', icon: <IconArrowRight size={16} />, shortcut: '/', run: () => textareaRef.current?.focus() },
    ...(current
      ? [
          { id: 'exp-md', group: 'Chat', label: 'Ekspor percakapan (Markdown)', icon: <IconDownload size={16} />, run: () => sess.exportSession(current.id, 'md') },
          { id: 'exp-json', group: 'Chat', label: 'Ekspor percakapan (JSON)', icon: <IconDownload size={16} />, run: () => sess.exportSession(current.id, 'json') },
        ]
      : []),
    { id: 'idea', group: 'Workspace', label: 'Tangkap ide', icon: <IconLightbulb size={16} />, keywords: 'ide catat', run: () => { openWsTab('ideas'); setTimeout(() => document.getElementById('idea-capture')?.focus(), 250); } },
    { id: 'settings', group: 'Workspace', label: 'Buka pengaturan Workspace', icon: <IconSliders size={16} />, keywords: 'pengaturan settings', run: () => openWsTab('workspace') },
    { id: 'browser', group: 'Panel', label: panelOpenNow && rightTab === 'browser' ? 'Sembunyikan panel browser' : 'Tampilkan panel browser', icon: <IconGlobe size={16} />, keywords: 'browser layar pc', run: () => (panelOpenNow && rightTab === 'browser' ? (isDesktop ? setPanelHiddenPersist(true) : setSheetOpen(false)) : openWsTab('browser')) },
    { id: 'panel', group: 'Panel', label: panelOpenNow ? 'Sembunyikan panel kanan' : 'Tampilkan panel kanan', icon: <IconPanelRight size={16} />, shortcut: 'Ctrl .', run: () => shortcutsRef.current.togglePanel() },
    { id: 'sidebar', group: 'Panel', label: 'Tampilkan/sembunyikan daftar sesi', icon: <IconPanelLeft size={16} />, shortcut: 'Ctrl B', run: () => shortcutsRef.current.toggleSidebar() },
    ...RIGHT_TABS.map((t, i) => ({ id: `tab-${t.id}`, group: 'Panel', label: `Panel: ${t.label}`, icon: TAB_ICON[t.id] ?? <IconListChecks size={16} />, shortcut: i < 9 ? `Alt ${i + 1}` : undefined, keywords: t.id, run: () => openWsTab(t.id) })),
  ];

  return (
    <div className="-m-4 flex h-[calc(100dvh-3.5rem)] min-h-0 overflow-hidden bg-surface text-fg sm:-m-6" style={vvHeight ? { height: `${vvHeight}px` } : undefined}>
      <HermesToasts />
      <Toaster />
      <VoiceMode open={voiceOpen} onClose={() => setVoiceOpen(false)} sessionId={current?.id ?? null} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      {/* ---------------- Left: sessions */}
      {isDesktop && !sidebarCollapsed && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sunken xl:w-72" aria-label="Sesi Hermes">
          {sidebar}
          <button
            type="button"
            className="ui-press flex h-9 items-center gap-2 border-t border-line px-4 text-xs text-fg-subtle hover:bg-hover hover:text-fg"
            onClick={() => setSidebarPersist(true)}
          >
            <IconPanelLeft size={14} />
            Sembunyikan daftar
            <span className="ml-auto text-[10.5px] opacity-70">Ctrl B</span>
          </button>
        </aside>
      )}
      {!isDesktop && drawerOpen && (
        <>
          <div className="ui-fade fixed inset-0 z-40 bg-[var(--scrim)]" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
          <aside className="ui-slide-left fixed inset-y-0 left-0 z-50 flex w-[88vw] max-w-sm flex-col bg-sunken pt-[env(safe-area-inset-top)] shadow-sheet" aria-label="Sesi Hermes" role="dialog" aria-modal="true">
            <div className="flex items-center justify-between px-3 pt-2">
              <span className="text-sm font-semibold">Percakapan</span>
              <IconButton aria-label="Tutup daftar sesi" icon={<IconX />} onClick={() => setDrawerOpen(false)} tooltip={false} />
            </div>
            {sidebar}
          </aside>
        </>
      )}

      {/* ---------------- Conversation */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size]" aria-label="Chat Hermes">
        <HermesHeader
          title={current ? current.title || current.preview || 'Sesi Hermes' : 'Chat baru'}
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
          panelDotLabel={useDot ? `Hermes sedang memakai ${surface.agentUse?.label ?? 'browser'}` : 'Hermes sedang bekerja'}
          onOpenPalette={() => setPaletteOpen(true)}
        />
        <WorkspaceStrip status={wsStatus} onOpenTab={openWsTab} onOpenMain={() => void openMain()} mainActive={inMain} hasMain={!!wsStatus?.mainSessionId} />
        {mainError && (
          <p className="border-b border-brand-200 bg-brand-50 px-4 py-1.5 text-xs text-brand-800" role="alert">
            {mainError}
          </p>
        )}

        <div className="relative min-h-0 flex-1">
          <div ref={scrollRef} onScroll={onScroll} className="scroll-thin h-full overflow-y-auto px-3 pb-5 sm:px-6" role="log" aria-live="off" aria-label="Percakapan" aria-busy={runActive}>
            {statusView && (
              <StatusRow
                view={statusView}
                onStop={() => stopRun(statusView.runId)}
                onDismiss={() => setDismissed((p) => new Set(p).add(statusView.runId))}
              />
            )}
            <div className="mx-auto max-w-3xl space-y-5 pt-5 pb-4">
              {loadingHistory && (
                <div className="space-y-5" aria-label="Memuat riwayat">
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
                  <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem] sm:leading-9">Halo {username}, ada yang bisa Hermes bantu?</h2>
                  <p className="mt-2 max-w-md text-[0.938rem] leading-relaxed text-pretty text-fg-muted">
                    Hermes bekerja di latar belakang. Anda boleh pindah menu atau menutup halaman, tugas tetap jalan.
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
                    Tekan
                    <kbd className="rounded border border-line-strong bg-sunken px-1 py-px font-sans">Ctrl</kbd>
                    <kbd className="rounded border border-line-strong bg-sunken px-1 py-px font-sans">K</kbd>
                    untuk semua perintah.
                  </p>
                </div>
              )}
              <ChatActionsContext.Provider value={chatActions}>
                <ChatItems items={items} streaming={runActive} readOnly={readOnly} onEditResend={editResend} onRegenerate={regenerate} onApprove={answerApproval} onClarify={answerClarifyCard} />
              </ChatActionsContext.Provider>
              {showRetry && (
                <div>
                  <Button size="sm" onClick={regenerate} leading={<IconRefresh size={14} />}>
                    Coba lagi
                  </Button>
                </div>
              )}
            </div>
          </div>
          {showJump && (
            <IconButton
              aria-label="Ke bawah"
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
            <p className="mx-auto max-w-3xl py-3 text-center text-xs text-fg-muted">Sesi dari sumber &quot;{current?.source}&quot; hanya bisa dibaca di sini. Mulai chat baru untuk berbicara dengan Hermes.</p>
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
                        aria-label={`Lihat ${surface.agentUse.mode === 'cdp' ? 'Browser Hermes' : 'layar PC'} di panel`}
                      >
                        <span className="relative flex size-2 shrink-0" aria-hidden="true">
                          <span className={cn('relative inline-flex size-2 rounded-full', useLive ? 'ui-live bg-accent' : 'bg-neutral-400')} />
                        </span>
                        <span className="truncate text-fg-muted">
                          Hermes {useLive ? 'sedang memakai' : 'tadi memakai'} {surface.agentUse.label}
                        </span>
                        <span className="shrink-0 font-medium text-accent">Lihat</span>
                      </button>
                      <button type="button" className="ui-press flex h-8 w-8 shrink-0 items-center justify-center rounded-r-full text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10" onClick={() => surface.setAgentUse(null)} aria-label="Sembunyikan pemberitahuan">
                        <IconX size={14} />
                      </button>
                    </span>
                  )}
                  {credChecking && (
                    <span className="inline-flex min-h-8 items-center gap-2 rounded-full bg-hover px-3 text-xs text-fg-muted" role="status">
                      <IconLoader size={13} className="ui-spin text-accent" />
                      Memeriksa kredensial untuk {credChecking}…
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
                placeholder={gateway?.ok === false ? 'Hermes tidak tersedia' : runActive ? 'Arahkan Hermes — pesan disisipkan ke tugas yang berjalan…' : current ? 'Balas Hermes…' : 'Tanyakan apa saja ke Hermes…'}
                textareaRef={textareaRef}
                leftTools={
                  <>
                    <VoiceButton onOpen={() => void openVoice()} disabled={gateway?.ok === false} />
                    <button
                      type="button"
                      className="ui-press flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50 [@media(pointer:coarse)]:h-11"
                      onClick={() => requestCredential(null)}
                      aria-label="Simpan kredensial situs dengan aman"
                      title="Simpan login situs ke penyimpanan aman (tidak masuk ke chat)"
                      disabled={gateway?.ok === false}
                    >
                      <IconLock size={15} />
                      <span className="hidden sm:inline">Kredensial</span>
                    </button>
                    <ModelPicker data={models} loading={modelsLoading} error={modelsError} choice={modelChoice} sessionModel={current?.model} onOpen={() => void loadModels()} onChange={chooseModel} />
                    <EffortPicker value={effort} onChange={chooseEffort} />
                  </>
                }
              />
              <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-fg-subtle">Hermes bisa salah dan menjalankan aksi nyata di laptop. Periksa sebelum menyetujui.</p>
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
          aria-label="Ubah lebar panel"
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

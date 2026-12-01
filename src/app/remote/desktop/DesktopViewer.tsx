'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './icons';
import { MOD_VK, SPECIAL_GROUPS, VK, charToVk, codeToVk, type Modifier, type SpecialKey } from './keymap';
import { decodeTile, isScreenInfo, parseFrame, type ScreenInfo } from './protocol';

type Status = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed';
type Preset = 'auto' | 'hemat' | 'seimbang' | 'tajam';
type InputMode = 'touchpad' | 'direct';
type Sheet = 'keys' | 'clip' | 'settings' | null;
type Latches = Record<Modifier, boolean>;

interface View {
  s: number;
  tx: number;
  ty: number;
}

type Gesture =
  | { kind: 'none' }
  | { kind: 'ignore' }
  | {
      kind: 'one';
      t0: number;
      moved: boolean;
      down: boolean;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      lastT: number;
    }
  | { kind: 'drag'; lastX: number; lastY: number; lastT: number }
  | {
      kind: 'two';
      t0: number;
      moved: boolean;
      pinching: boolean;
      d0: number;
      s0: number;
      mx: number;
      my: number;
      wy: number;
      wx: number;
    };

const PRESETS: { id: Preset; label: string; desc: string }[] = [
  { id: 'auto', label: 'Otomatis', desc: 'Menyesuaikan dengan kecepatan koneksi' },
  { id: 'hemat', label: 'Hemat data', desc: 'Resolusi 50%, cocok untuk data seluler' },
  { id: 'seimbang', label: 'Seimbang', desc: 'Resolusi 75%, tajam & ringan' },
  { id: 'tajam', label: 'Tajam', desc: 'Resolusi penuh, butuh koneksi cepat' },
];

const NO_RETRY_CODES = new Set([4001, 4003, 4009, 4010]);
const KBD_SENTINEL = ' ';
const NO_LATCH: Latches = { ctrl: false, alt: false, shift: false, win: false };

type FsDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
};
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type KbNav = Navigator & {
  keyboard?: { lock?: (codes?: string[]) => Promise<void>; unlock?: () => void };
};

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = window.localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

function ToolButton({
  icon,
  label,
  onClick,
  active,
  danger,
  className = '',
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : active}
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-brand-500 ${
        active
          ? 'bg-brand-600 text-white'
          : danger
            ? 'text-brand-300 hover:bg-brand-700 hover:text-white'
            : 'text-neutral-200 hover:bg-white/10 hover:text-white'
      } ${className}`}
    >
      <Icon name={icon} />
    </button>
  );
}

function SheetPanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      role="dialog"
      aria-label={title}
      className="absolute inset-x-2 bottom-2 z-30 max-h-[75%] overflow-y-auto rounded-2xl border border-white/10 bg-ink-900/95 p-4 text-white shadow-2xl backdrop-blur sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-16 sm:w-[30rem] sm:-translate-x-1/2"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold tracking-wide text-white">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Tutup panel"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-neutral-300 hover:bg-white/10 hover:text-white"
        >
          <Icon name="close" />
        </button>
      </div>
      {children}
    </div>
  );
}

export default function DesktopViewer({ username }: { username: string }) {
  // ---------------------------------------------------------------- refs
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const kbdRef = useRef<HTMLTextAreaElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const infoRef = useRef<ScreenInfo | null>(null);
  const viewRef = useRef<View>({ s: 1, tx: 0, ty: 0 });
  const fitRef = useRef(true);
  const cursorRef = useRef({ x: 0.5, y: 0.5 });
  const lastLocalMoveRef = useRef(0);
  const pendingMoveRef = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef(0);
  const frameChainRef = useRef<Promise<void>>(Promise.resolve());
  const statsRef = useRef({ frames: 0, bytes: 0 });
  const retryRef = useRef({ attempt: 0, timer: 0 as ReturnType<typeof setTimeout> | 0, manual: false });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<Gesture>({ kind: 'none' });
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelAccRef = useRef({ x: 0, y: 0 });
  const keysDownRef = useRef(new Set<number>());
  const kbdLastRef = useRef(KBD_SENTINEL);
  const composingRef = useRef(false);
  const clipWantedRef = useRef(false);

  // State mirrored into refs for native event handlers.
  const statusRef = useRef<Status>('idle');
  const viewOnlyRef = useRef(false);
  const inputModeRef = useRef<InputMode>('touchpad');
  const latchRef = useRef<Latches>(NO_LATCH);
  const presetRef = useRef<Preset>('auto');

  // ---------------------------------------------------------------- state
  const [status, setStatusState] = useState<Status>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [info, setInfo] = useState<ScreenInfo | null>(null);
  const [viewOnly, setViewOnlyState] = useState(false);
  const [startViewOnly, setStartViewOnly] = useState(false);
  const [preset, setPresetState] = useState<Preset>('auto');
  const [inputMode, setInputModeState] = useState<InputMode>('touchpad');
  const [latches, setLatchesState] = useState<Latches>(NO_LATCH);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [toolbarOpen, setToolbarOpen] = useState(true);
  const [stats, setStats] = useState({ fps: 0, kbps: 0, rtt: 0 });
  const [showStats, setShowStats] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [isTouch, setIsTouch] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [elevMode, setElevMode] = useState<boolean | null>(null); // helper via elevated broker
  const [zoomFit, setZoomFit] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [portrait, setPortrait] = useState(false);
  const [portraitDismissed, setPortraitDismissed] = useState(false);
  const [clipFromPc, setClipFromPc] = useState<string | null>(null);
  const [clipInput, setClipInput] = useState('');
  const [kbdOpen, setKbdOpen] = useState(false);

  const setStatus = (s: Status) => {
    statusRef.current = s;
    setStatusState(s);
  };
  const setViewOnly = (v: boolean) => {
    viewOnlyRef.current = v;
    setViewOnlyState(v);
  };
  const setInputMode = (m: InputMode) => {
    inputModeRef.current = m;
    setInputModeState(m);
    writePref('desktop.inputMode', m);
  };
  const setLatches = (l: Latches) => {
    latchRef.current = l;
    setLatchesState(l);
  };
  const setPreset = (p: Preset) => {
    presetRef.current = p;
    setPresetState(p);
    writePref('desktop.preset', p);
  };

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (t: string) => {
    setToast(t);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  };

  // ---------------------------------------------------------------- send helpers
  const send = (obj: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };
  const canInput = () => statusRef.current === 'connected' && !viewOnlyRef.current;

  const flushMove = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const p = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (p) send({ t: 'mm', x: p.x, y: p.y });
  };
  const queueMove = (x: number, y: number) => {
    if (!canInput()) return;
    pendingMoveRef.current = { x, y };
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        flushMove();
      });
    }
  };
  const mouseButton = (b: number, down: boolean) => {
    if (!canInput()) return;
    flushMove();
    send({ t: down ? 'md' : 'mu', b });
  };
  const clickAt = (b: number, x?: number, y?: number) => {
    if (!canInput()) return;
    if (x !== undefined && y !== undefined) {
      pendingMoveRef.current = { x, y };
      flushMove();
    }
    mouseButton(b, true);
    mouseButton(b, false);
  };

  const activeMods = (): number[] =>
    (Object.keys(latchRef.current) as Modifier[]).filter((m) => latchRef.current[m]).map((m) => MOD_VK[m]);

  /** Press a key combo, adding latched modifiers (one-shot). */
  const sendKeys = (keys: number[]) => {
    if (!canInput()) {
      if (viewOnlyRef.current) showToast('Mode lihat saja — input dinonaktifkan');
      return;
    }
    const mods = activeMods().filter((m) => !keys.includes(m));
    send({ t: 'combo', keys: [...mods, ...keys] });
    if (mods.length) setLatches(NO_LATCH);
  };

  /** Type text (Unicode). With a latch active, single letters become shortcuts. */
  const typeText = (s: string) => {
    if (!s || !canInput()) return;
    if (activeMods().length && s.length === 1) {
      const vk = charToVk(s);
      if (vk !== null) {
        sendKeys([vk]);
        return;
      }
    }
    for (let i = 0; i < s.length; i += 2000) send({ t: 'text', s: s.slice(i, i + 2000) });
  };

  // ---------------------------------------------------------------- view transform
  const applyView = () => {
    const c = canvasRef.current;
    if (!c) return;
    const v = viewRef.current;
    c.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`;
  };
  const fitScale = () => {
    const st = stageRef.current;
    const inf = infoRef.current;
    if (!st || !inf || !st.clientWidth || !st.clientHeight) return 1;
    return Math.min(st.clientWidth / inf.sw, st.clientHeight / inf.sh);
  };
  const clampView = () => {
    const st = stageRef.current;
    const inf = infoRef.current;
    if (!st || !inf) return;
    const v = viewRef.current;
    const cw = st.clientWidth;
    const ch = st.clientHeight;
    const w = inf.sw * v.s;
    const h = inf.sh * v.s;
    v.tx = w <= cw ? (cw - w) / 2 : clamp(v.tx, cw - w, 0);
    v.ty = h <= ch ? (ch - h) / 2 : clamp(v.ty, ch - h, 0);
  };
  const fitView = () => {
    viewRef.current.s = fitScale();
    fitRef.current = true;
    clampView();
    applyView();
    setZoomFit(true);
  };
  const zoomAt = (ns: number, ax: number, ay: number) => {
    const inf = infoRef.current;
    if (!inf) return;
    const fs = fitScale();
    const max = Math.max(fs * 6, (inf.w / inf.sw) * 2);
    ns = clamp(ns, fs, max);
    const v = viewRef.current;
    const cx = (ax - v.tx) / v.s;
    const cy = (ay - v.ty) / v.s;
    v.s = ns;
    v.tx = ax - cx * ns;
    v.ty = ay - cy * ns;
    fitRef.current = Math.abs(ns - fs) < 1e-3;
    clampView();
    applyView();
    setZoomFit(fitRef.current);
  };
  const zoomCenter = (factor: number | 'actual') => {
    const st = stageRef.current;
    const inf = infoRef.current;
    if (!st || !inf) return;
    const ns = factor === 'actual' ? inf.w / inf.sw : viewRef.current.s * factor;
    zoomAt(ns, st.clientWidth / 2, st.clientHeight / 2);
  };
  /** Client px -> normalized remote coords (0..1). */
  const toNorm = (clientX: number, clientY: number) => {
    const st = stageRef.current;
    const inf = infoRef.current;
    if (!st || !inf) return null;
    const r = st.getBoundingClientRect();
    const v = viewRef.current;
    return {
      x: clamp((clientX - r.left - v.tx) / v.s / inf.sw, 0, 1),
      y: clamp((clientY - r.top - v.ty) / v.s / inf.sh, 0, 1),
    };
  };
  /** Keep the remote cursor visible when zoomed (touchpad mode). */
  const followCursor = () => {
    if (fitRef.current) return;
    const st = stageRef.current;
    const inf = infoRef.current;
    if (!st || !inf) return;
    const v = viewRef.current;
    const m = 56;
    const px = v.tx + cursorRef.current.x * inf.sw * v.s;
    const py = v.ty + cursorRef.current.y * inf.sh * v.s;
    if (px < m) v.tx += m - px;
    else if (px > st.clientWidth - m) v.tx -= px - (st.clientWidth - m);
    if (py < m) v.ty += m - py;
    else if (py > st.clientHeight - m) v.ty -= py - (st.clientHeight - m);
    clampView();
    applyView();
  };
  const relMove = (dx: number, dy: number, dt: number) => {
    const inf = infoRef.current;
    if (!inf || !canInput()) return;
    const speed = Math.hypot(dx, dy) / Math.max(1, dt);
    const f = speed < 0.25 ? 0.75 : Math.min(2.6, 1 + speed * 0.55);
    const v = viewRef.current;
    const c = cursorRef.current;
    c.x = clamp(c.x + (dx * f) / (v.s * inf.sw), 0, 1);
    c.y = clamp(c.y + (dy * f) / (v.s * inf.sh), 0, 1);
    // eslint-disable-next-line react-hooks/purity -- intentional: React Compiler rule; fixing would alter runtime behaviour
    lastLocalMoveRef.current = performance.now();
    queueMove(c.x, c.y);
    followCursor();
  };

  // ---------------------------------------------------------------- frames
  const handleInfo = (inf: ScreenInfo) => {
    const c = canvasRef.current;
    if (c && (c.width !== inf.sw || c.height !== inf.sh)) {
      c.width = inf.sw;
      c.height = inf.sh;
      c.style.width = `${inf.sw}px`;
      c.style.height = `${inf.sh}px`;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#0a0a0a';
        ctx.fillRect(0, 0, inf.sw, inf.sh);
      }
    }
    const prev = infoRef.current;
    infoRef.current = inf;
    setInfo(inf);
    if (fitRef.current || !prev) fitView();
    else {
      // Keep the same zoom relative to physical pixels when the scale changes.
      if (prev.sw !== inf.sw) viewRef.current.s *= prev.sw / inf.sw;
      clampView();
      applyView();
    }
  };

  const handleFrame = async (buf: ArrayBuffer) => {
    const f = parseFrame(buf);
    if (!f) return;
    try {
      const c = canvasRef.current;
      const ctx = c ? c.getContext('2d') : null;
      const imgs = await Promise.all(f.tiles.map((t) => decodeTile(t.data).catch(() => null)));
      if (ctx) {
        f.tiles.forEach((t, i) => {
          const img = imgs[i];
          if (img) ctx.drawImage(img, t.x, t.y, t.w, t.h);
        });
      }
      for (const img of imgs) if (img && img.close) img.close();
    } finally {
      send({ t: 'ack', seq: f.seq });
    }
    statsRef.current.frames++;
    if (retryRef.current.attempt) {
      retryRef.current.attempt = 0;
      setAttempt(0);
    }
    const inf = infoRef.current;
    // eslint-disable-next-line react-hooks/purity -- intentional: React Compiler rule; fixing would alter runtime behaviour
    if (f.cursor && inf && performance.now() - lastLocalMoveRef.current > 400) {
      cursorRef.current = { x: f.cursor.x / inf.sw, y: f.cursor.y / inf.sh };
    }
  };

  const onClip = (text: string) => {
    setClipFromPc(text);
    if (!clipWantedRef.current) return;
    clipWantedRef.current = false;
    if (!text) {
      showToast('Clipboard PC kosong (atau bukan teks)');
      return;
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        () => showToast(`Disalin ke perangkat (${text.length} karakter)`),
        () => showToast('Tidak bisa menyalin otomatis — salin dari kotak teks'),
      );
    } else {
      showToast('Salin manual dari kotak teks');
    }
  };

  // ---------------------------------------------------------------- connection
  const clearRetry = () => {
    if (retryRef.current.timer) clearTimeout(retryRef.current.timer);
    retryRef.current.timer = 0;
  };

  const connect = () => {
    clearRetry();
    retryRef.current.manual = false;
    const old = wsRef.current;
    if (old) {
      old.onclose = null;
      try {
        old.close();
      } catch {
        /* ignore */
      }
    }
    if (statusRef.current !== 'reconnecting') setStatus('connecting');
    setMessage(null);
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const px = Math.round(Math.max(window.screen.width, window.screen.height) * (window.devicePixelRatio || 1));
    const vo = statusRef.current === 'reconnecting' ? viewOnlyRef.current : startViewOnly;
    const url = `${proto}://${window.location.host}/ws/desktop?q=${presetRef.current}&vo=${vo ? 1 : 0}&px=${px}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      setStatus('failed');
      setMessage('Browser tidak bisa membuka koneksi WebSocket.');
      return;
    }
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    let fatal: string | null = null;

    ws.onopen = () => {
      setStatus('connected');
      setBlocked(false);
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (ev.data instanceof ArrayBuffer) {
        const buf = ev.data;
        statsRef.current.bytes += buf.byteLength;
        frameChainRef.current = frameChainRef.current.then(() => handleFrame(buf)).catch(() => undefined);
        return;
      }
      if (typeof ev.data !== 'string') return;
      statsRef.current.bytes += ev.data.length;
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        return;
      }
      switch (m.t) {
        case 'hello':
          setViewOnly(m.viewOnly === true);
          break;
        case 'info':
          if (typeof m.elevated === 'boolean') setElevMode(m.elevated);
          if (isScreenInfo(m)) {
            const inf: ScreenInfo = {
              w: m.w,
              h: m.h,
              sw: m.sw,
              sh: m.sh,
              scale: typeof m.scale === 'number' ? m.scale : 100,
              monitor: typeof m.monitor === 'number' ? m.monitor : 0,
              monitors: m.monitors,
            };
            frameChainRef.current = frameChainRef.current.then(() => handleInfo(inf));
          }
          break;
        case 'status':
          setBlocked(m.state === 'blocked');
          break;
        case 'clip':
          onClip(typeof m.text === 'string' ? m.text : '');
          break;
        case 'pong':
          if (typeof m.ts === 'number') {
            const rtt = Math.round(performance.now() - m.ts);
            setStats((s) => ({ ...s, rtt }));
          }
          break;
        case 'viewonly':
          setViewOnly(m.on === true);
          showToast(m.on === true ? 'Mode lihat saja aktif' : 'Kontrol penuh aktif');
          break;
        case 'preset':
          if (typeof m.preset === 'string' && PRESETS.some((p) => p.id === m.preset)) setPreset(m.preset as Preset);
          break;
        case 'notice':
          if (typeof m.message === 'string') showToast(m.message);
          break;
        case 'error':
          if (typeof m.message === 'string') {
            fatal = m.message;
            setMessage(m.message);
          }
          break;
        default:
      }
    };
    ws.onclose = (ev: CloseEvent) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      keysDownRef.current.clear();
      if (retryRef.current.manual) {
        setStatus('idle');
        return;
      }
      if (NO_RETRY_CODES.has(ev.code)) {
        setStatus('failed');
        setMessage(fatal ?? 'Koneksi ditolak server.');
        return;
      }
      const n = retryRef.current.attempt + 1;
      retryRef.current.attempt = n;
      setAttempt(n);
      if (n > 10) {
        setStatus('failed');
        setMessage('Tidak bisa tersambung ke PC. Coba lagi nanti.');
        return;
      }
      setStatus('reconnecting');
      const delay = Math.min(15000, 1000 * 2 ** (n - 1));
      retryRef.current.timer = setTimeout(connect, delay);
    };
  };

  const disconnect = () => {
    retryRef.current.manual = true;
    clearRetry();
    send({ t: 'releaseall' });
    const ws = wsRef.current;
    if (ws) {
      try {
        ws.close(1000, 'bye');
      } catch {
        /* ignore */
      }
    } else {
      setStatus('idle');
    }
    setSheet(null);
    retryRef.current.attempt = 0;
    setAttempt(0);
    void exitFullscreen();
  };

  // ---------------------------------------------------------------- fullscreen
  const exitFullscreen = async () => {
    const d = document as FsDoc;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (d.webkitFullscreenElement && d.webkitExitFullscreen) await d.webkitExitFullscreen();
    } catch {
      /* ignore */
    }
  };
  const toggleFullscreen = async () => {
    const d = document as FsDoc;
    const el = rootRef.current as FsEl | null;
    if (!el) return;
    if (document.fullscreenElement || d.webkitFullscreenElement) {
      await exitFullscreen();
      return;
    }
    try {
      if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
      const kb = (navigator as KbNav).keyboard;
      if (kb && kb.lock) await kb.lock().catch(() => undefined);
      if (!isTouch) stageRef.current?.focus({ preventScroll: true });
    } catch {
      showToast('Layar penuh tidak didukung browser ini');
    }
  };

  // ---------------------------------------------------------------- actions
  const changePreset = (p: Preset) => {
    setPreset(p);
    const px = Math.round(Math.max(window.screen.width, window.screen.height) * (window.devicePixelRatio || 1));
    send({ t: 'quality', preset: p, px });
  };
  const toggleViewOnly = () => {
    send({ t: 'viewonly', on: !viewOnlyRef.current });
  };
  const toggleLatch = (m: Modifier) => {
    setLatches({ ...latchRef.current, [m]: !latchRef.current[m] });
  };
  const pressSpecial = (k: SpecialKey) => {
    if (k.confirm && !window.confirm(k.confirm)) return;
    sendKeys(k.keys);
  };
  const lockPc = () => {
    if (!canInput()) return;
    if (
      window.confirm(
        'Kunci PC sekarang (Win+L)?\n\nSetelah terkunci, layar login tidak bisa ditampilkan atau dibuka dari sini — Anda perlu membukanya langsung di PC atau lewat aplikasi RDP.',
      )
    ) {
      send({ t: 'lock' });
    }
  };
  const screenshot = () => {
    const c = canvasRef.current;
    if (!c) return;
    c.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      a.download = `layar-pc-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
      a.href = URL.createObjectURL(blob);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      showToast('Tangkapan layar diunduh');
    }, 'image/png');
  };
  const openKeyboard = () => {
    if (viewOnlyRef.current) {
      showToast('Mode lihat saja — keyboard dinonaktifkan');
      return;
    }
    if (isTouch) {
      const el = kbdRef.current;
      if (!el) return;
      if (kbdOpen) {
        el.blur();
        return;
      }
      el.value = KBD_SENTINEL;
      kbdLastRef.current = KBD_SENTINEL;
      el.focus({ preventScroll: true });
    } else {
      stageRef.current?.focus({ preventScroll: true });
      showToast('Keyboard aktif — ketik langsung. Ctrl+Alt+Shift untuk melepas.');
    }
  };
  const getPcClipboard = () => {
    clipWantedRef.current = true;
    send({ t: 'clipget' });
  };
  const pasteFromDevice = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setClipInput(t);
      if (!t) showToast('Clipboard perangkat kosong');
    } catch {
      showToast('Izin clipboard ditolak — tempel manual ke kotak teks');
    }
  };
  const sendClipboard = (alsoPaste: boolean) => {
    if (!canInput()) {
      showToast('Mode lihat saja — tidak bisa mengirim ke PC');
      return;
    }
    if (!clipInput) {
      showToast('Kotak teks masih kosong');
      return;
    }
    send({ t: 'clipset', text: clipInput });
    if (alsoPaste) setTimeout(() => sendKeys([VK.CTRL, 0x56]), 200);
    showToast(alsoPaste ? 'Dikirim & ditempel di PC' : 'Dikirim ke clipboard PC');
  };

  // ---------------------------------------------------------------- effects
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setPreset(readPref<Preset>('desktop.preset', ['auto', 'hemat', 'seimbang', 'tajam'], 'auto'));
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    setIsTouch(coarse);
    setInputMode(readPref<InputMode>('desktop.inputMode', ['touchpad', 'direct'], coarse ? 'touchpad' : 'direct'));
    const d = document as FsDoc;
    setCanFullscreen(!!(document.fullscreenEnabled || d.webkitFullscreenEnabled));
    const mq = window.matchMedia('(orientation: portrait) and (max-width: 700px)');
    const onMq = () => setPortrait(mq.matches);
    onMq();
    mq.addEventListener('change', onMq);
    const onFs = () => {
      const on = !!(document.fullscreenElement || d.webkitFullscreenElement);
      setIsFullscreen(on);
      if (!on) {
        const kb = (navigator as KbNav).keyboard;
        if (kb && kb.unlock) kb.unlock();
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      mq.removeEventListener('change', onMq);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
     
  }, []);

  // Unmount: close the socket for good.
  useEffect(
    () => () => {
      retryRef.current.manual = true;
      clearRetry();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onclose = null;
        try {
          ws.close(1000, 'leave');
        } catch {
          /* ignore */
        }
      }
    },
     
    [],
  );

  // Stats + ping while connected.
  useEffect(() => {
    if (status !== 'connected') return;
    // eslint-disable-next-line react-hooks/purity -- intentional: React Compiler rule; fixing would alter runtime behaviour
    let last = performance.now();
    const t1 = setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const st = statsRef.current;
      setStats((s) => ({ ...s, fps: Math.round(st.frames / dt), kbps: Math.round((st.bytes * 8) / 1000 / dt) }));
      st.frames = 0;
      st.bytes = 0;
    }, 1000);
    const ping = () => send({ t: 'ping', ts: performance.now() });
    ping();
    const t2 = setInterval(ping, 2000);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
     
  }, [status]);

  // Screen Wake Lock while connected.
  useEffect(() => {
    if (status !== 'connected' || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (s) => {
          if (cancelled) void s.release();
          else sentinel = s;
        },
        () => undefined,
      );
    };
    acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') acquire();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (sentinel) void sentinel.release();
    };
  }, [status]);

  // Refit on stage resize (rotation, fullscreen, sidebar…).
  useEffect(() => {
    const st = stageRef.current;
    if (!st || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (fitRef.current) fitView();
      else {
        clampView();
        applyView();
      }
    });
    ro.observe(st);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Native input listeners on the stage (need passive:false + pointer capture).
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;

    const clearLong = () => {
      if (longPressRef.current) clearTimeout(longPressRef.current);
      longPressRef.current = null;
    };
    const vibrate = () => {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(25);
    };
    const localPoint = (e: { clientX: number; clientY: number }) => {
      const r = st.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const twoInfo = () => {
      const pts = [...pointersRef.current.values()];
      if (pts.length < 2) return null;
      const [a, b] = pts;
      const r = st.getBoundingClientRect();
      return {
        d: Math.hypot(a.x - b.x, a.y - b.y),
        mx: (a.x + b.x) / 2 - r.left,
        my: (a.y + b.y) / 2 - r.top,
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
      };
    };
    const sendWheel = (dy: number, dx: number) => {
      const acc = wheelAccRef.current;
      acc.y += dy;
      acc.x += dx;
      const iy = Math.trunc(acc.y);
      const ix = Math.trunc(acc.x);
      if (iy || ix) {
        acc.y -= iy;
        acc.x -= ix;
        if (canInput()) {
          flushMove();
          send({ t: 'wh', dy: clamp(iy, -2400, 2400), dx: clamp(ix, -2400, 2400) });
        }
      }
    };

    // ---- touch
    const touchDown = (e: PointerEvent) => {
      const ptrs = pointersRef.current;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        st.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const now = performance.now();
      if (ptrs.size === 1) {
        gestureRef.current = {
          kind: 'one',
          t0: now,
          moved: false,
          down: false,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          lastT: now,
        };
        clearLong();
        longPressRef.current = setTimeout(onLongPress, 450);
      } else if (ptrs.size === 2) {
        clearLong();
        const g = gestureRef.current;
        if (g.kind === 'drag') return;
        if (g.kind === 'one' && g.down) mouseButton(0, false);
        const ti = twoInfo();
        if (!ti) return;
        gestureRef.current = {
          kind: 'two',
          t0: now,
          moved: false,
          pinching: false,
          d0: ti.d,
          s0: viewRef.current.s,
          mx: ti.mx,
          my: ti.my,
          wy: 0,
          wx: 0,
        };
      } else {
        clearLong();
        gestureRef.current = { kind: 'ignore' };
      }
    };

    const onLongPress = () => {
      longPressRef.current = null;
      const g = gestureRef.current;
      if (g.kind !== 'one' || g.moved || !canInput()) return;
      vibrate();
      if (inputModeRef.current === 'touchpad') {
        mouseButton(0, true);
        gestureRef.current = { kind: 'drag', lastX: g.lastX, lastY: g.lastY, lastT: performance.now() };
      } else {
        const p = toNorm(g.startX, g.startY);
        if (p) clickAt(2, p.x, p.y);
        gestureRef.current = { kind: 'ignore' };
      }
    };

    const touchMove = (e: PointerEvent) => {
      const ptrs = pointersRef.current;
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = gestureRef.current;
      const now = performance.now();
      if (g.kind === 'one') {
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 10) {
          g.moved = true;
          clearLong();
        }
        if (g.moved) {
          if (inputModeRef.current === 'touchpad') {
            relMove(e.clientX - g.lastX, e.clientY - g.lastY, now - g.lastT);
          } else if (canInput()) {
            if (!g.down) {
              const p0 = toNorm(g.startX, g.startY);
              if (p0) {
                pendingMoveRef.current = p0;
                flushMove();
              }
              mouseButton(0, true);
              g.down = true;
            }
            const p = toNorm(e.clientX, e.clientY);
            if (p) queueMove(p.x, p.y);
          }
        }
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        g.lastT = now;
      } else if (g.kind === 'drag') {
        relMove(e.clientX - g.lastX, e.clientY - g.lastY, now - g.lastT);
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        g.lastT = now;
      } else if (g.kind === 'two') {
        const ti = twoInfo();
        if (!ti) return;
        const dmx = ti.mx - g.mx;
        const dmy = ti.my - g.my;
        if (!g.pinching && Math.abs(ti.d - g.d0) > 28) g.pinching = true;
        if (Math.abs(dmx) + Math.abs(dmy) > 0.5) {
          g.wx += dmx;
          g.wy += dmy;
          if (Math.hypot(g.wx, g.wy) > 10) g.moved = true;
        }
        if (g.pinching) {
          const v = viewRef.current;
          v.tx += dmx;
          v.ty += dmy;
          zoomAt(g.s0 * (ti.d / Math.max(1, g.d0)), ti.mx, ti.my);
        } else if (g.moved) {
          const panView = inputModeRef.current === 'direct' && !fitRef.current;
          if (panView) {
            const v = viewRef.current;
            v.tx += dmx;
            v.ty += dmy;
            clampView();
            applyView();
          } else {
            // Natural scrolling: fingers down => content down => wheel up.
            sendWheel(dmy * 3, -dmx * 3);
          }
        }
        g.mx = ti.mx;
        g.my = ti.my;
      }
    };

    const touchUp = (e: PointerEvent, cancelled: boolean) => {
      const ptrs = pointersRef.current;
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      const g = gestureRef.current;
      const now = performance.now();
      if (g.kind === 'one') {
        clearLong();
        if (inputModeRef.current === 'touchpad') {
          if (!cancelled && !g.moved && now - g.t0 < 300) clickAt(0);
        } else if (g.down) {
          mouseButton(0, false);
        } else if (!cancelled && !g.moved) {
          const p = toNorm(g.startX, g.startY);
          if (p) clickAt(0, p.x, p.y);
        }
        gestureRef.current = { kind: 'none' };
      } else if (g.kind === 'drag') {
        mouseButton(0, false);
        gestureRef.current = { kind: 'none' };
      } else if (g.kind === 'two') {
        if (ptrs.size === 0) {
          if (!cancelled && !g.moved && !g.pinching && now - g.t0 < 400) {
            if (inputModeRef.current === 'touchpad') clickAt(2);
            else {
              const lp = localPoint(e);
              const r = st.getBoundingClientRect();
              const p = toNorm(lp.x + r.left, lp.y + r.top);
              if (p) clickAt(2, p.x, p.y);
            }
          }
          gestureRef.current = { kind: 'none' };
        }
      } else if (ptrs.size === 0) {
        gestureRef.current = { kind: 'none' };
      }
    };

    // ---- pointer dispatch
    const onDown = (e: PointerEvent) => {
      if (statusRef.current !== 'connected') return;
      if (e.pointerType === 'touch') {
        e.preventDefault();
        touchDown(e);
        return;
      }
      e.preventDefault();
      st.focus({ preventScroll: true });
      try {
        st.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const p = toNorm(e.clientX, e.clientY);
      if (!p || !canInput()) return;
      pendingMoveRef.current = p;
      flushMove();
      mouseButton(e.button === 1 ? 1 : e.button === 2 ? 2 : e.button === 3 ? 3 : e.button === 4 ? 4 : 0, true);
    };
    const onMove = (e: PointerEvent) => {
      if (statusRef.current !== 'connected') return;
      if (e.pointerType === 'touch') {
        e.preventDefault();
        touchMove(e);
        return;
      }
      const inf = infoRef.current;
      if (!fitRef.current && inf) {
        // Proportional pan: the pointer position across the stage picks the visible region.
        const lp = localPoint(e);
        const v = viewRef.current;
        const w = inf.sw * v.s;
        const h = inf.sh * v.s;
        if (w > st.clientWidth) v.tx = -clamp(lp.x / st.clientWidth, 0, 1) * (w - st.clientWidth);
        if (h > st.clientHeight) v.ty = -clamp(lp.y / st.clientHeight, 0, 1) * (h - st.clientHeight);
        clampView();
        applyView();
      }
      const p = toNorm(e.clientX, e.clientY);
      if (p) queueMove(p.x, p.y);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        touchUp(e, false);
        return;
      }
      if (statusRef.current !== 'connected') return;
      const p = toNorm(e.clientX, e.clientY);
      if (p && canInput()) {
        pendingMoveRef.current = p;
        flushMove();
      }
      mouseButton(e.button === 1 ? 1 : e.button === 2 ? 2 : e.button === 3 ? 3 : e.button === 4 ? 4 : 0, false);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerType === 'touch') touchUp(e, true);
    };
    const onWheel = (e: WheelEvent) => {
      if (statusRef.current !== 'connected') return;
      e.preventDefault();
      if (e.ctrlKey) {
        // Trackpad pinch / Ctrl+wheel => local zoom.
        const lp = localPoint(e);
        zoomAt(viewRef.current.s * Math.exp(-e.deltaY * 0.01), lp.x, lp.y);
        return;
      }
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      const p = toNorm(e.clientX, e.clientY);
      if (p) queueMove(p.x, p.y);
      sendWheel(-e.deltaY * unit * 1.2, e.deltaX * unit * 1.2);
    };
    const onContext = (e: Event) => e.preventDefault();

    // ---- keyboard (physical keyboards; stage focused)
    const onKeyDown = (e: KeyboardEvent) => {
      if (statusRef.current !== 'connected') return;
      if (e.ctrlKey && e.altKey && e.shiftKey && ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
        // Escape hatch: release keyboard capture.
        e.preventDefault();
        send({ t: 'releaseall' });
        keysDownRef.current.clear();
        const first = toolbarRef.current?.querySelector('button');
        if (first instanceof HTMLElement) first.focus();
        else st.blur();
        return;
      }
      if (viewOnlyRef.current) return;
      const vk = codeToVk(e.code);
      e.preventDefault();
      e.stopPropagation();
      if (vk !== null) {
        keysDownRef.current.add(vk);
        send({ t: 'kd', vk });
      } else if (e.key && e.key.length === 1) {
        typeText(e.key);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (statusRef.current !== 'connected' || viewOnlyRef.current) return;
      const vk = codeToVk(e.code);
      e.preventDefault();
      e.stopPropagation();
      if (vk !== null && keysDownRef.current.has(vk)) {
        keysDownRef.current.delete(vk);
        send({ t: 'ku', vk });
      }
    };
    const onBlur = () => {
      if (keysDownRef.current.size) {
        keysDownRef.current.clear();
        send({ t: 'releaseall' });
      }
    };

    st.addEventListener('pointerdown', onDown, { passive: false });
    st.addEventListener('pointermove', onMove, { passive: false });
    st.addEventListener('pointerup', onUp);
    st.addEventListener('pointercancel', onCancel);
    st.addEventListener('wheel', onWheel, { passive: false });
    st.addEventListener('contextmenu', onContext);
    st.addEventListener('keydown', onKeyDown);
    st.addEventListener('keyup', onKeyUp);
    st.addEventListener('blur', onBlur);
    // iOS Safari: block native pinch-zoom of the page while on the stage.
    const onGesture = (e: Event) => e.preventDefault();
    st.addEventListener('gesturestart', onGesture);
    return () => {
      clearLong();
      st.removeEventListener('pointerdown', onDown);
      st.removeEventListener('pointermove', onMove);
      st.removeEventListener('pointerup', onUp);
      st.removeEventListener('pointercancel', onCancel);
      st.removeEventListener('wheel', onWheel);
      st.removeEventListener('contextmenu', onContext);
      st.removeEventListener('keydown', onKeyDown);
      st.removeEventListener('keyup', onKeyUp);
      st.removeEventListener('blur', onBlur);
      st.removeEventListener('gesturestart', onGesture);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------- hidden input (phone keyboard)
  const onKbdInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    if (composingRef.current) return;
    syncKbd(e.currentTarget);
  };
  const syncKbd = (el: HTMLTextAreaElement) => {
    const v = el.value;
    const prev = kbdLastRef.current;
    let p = 0;
    while (p < v.length && p < prev.length && v[p] === prev[p]) p++;
    const dels = prev.length - p;
    const ins = v.slice(p);
    for (let i = 0; i < dels; i++) sendKeys([VK.BACK]);
    if (ins) {
      const parts = ins.split('\n');
      parts.forEach((part, i) => {
        if (part) typeText(part);
        if (i < parts.length - 1) sendKeys([VK.ENTER]);
      });
    }
    kbdLastRef.current = v;
    if (v.length === 0 || v.length > 48 || v.includes('\n')) {
      el.value = KBD_SENTINEL;
      kbdLastRef.current = KBD_SENTINEL;
    }
  };
  const onKbdKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const special: Record<string, number> = {
      Enter: VK.ENTER,
      Tab: VK.TAB,
      Escape: VK.ESC,
      ArrowLeft: VK.LEFT,
      ArrowRight: VK.RIGHT,
      ArrowUp: VK.UP,
      ArrowDown: VK.DOWN,
      Delete: VK.DEL,
      Home: VK.HOME,
      End: VK.END,
      PageUp: VK.PGUP,
      PageDown: VK.PGDN,
    };
    const sk = special[e.key];
    if (sk !== undefined) {
      e.preventDefault();
      sendKeys([sk]);
      return;
    }
    if (e.key === 'Backspace' && e.currentTarget.value === KBD_SENTINEL) {
      // Nothing to delete locally: send it directly.
      e.preventDefault();
      sendKeys([VK.BACK]);
      return;
    }
    if ((e.ctrlKey || e.altKey || e.metaKey) && !e.shiftKey) {
      const vk = codeToVk(e.nativeEvent.code);
      if (vk !== null) {
        e.preventDefault();
        const mods: number[] = [];
        if (e.ctrlKey) mods.push(VK.CTRL);
        if (e.altKey) mods.push(VK.ALT);
        if (e.metaKey) mods.push(VK.WIN);
        sendKeys([...mods, vk]);
      }
    }
  };

  // ---------------------------------------------------------------- render
  const connected = status === 'connected';
  const live = connected || status === 'reconnecting';
  const anyLatch = latches.ctrl || latches.alt || latches.shift || latches.win;
  const statusDot =
    status === 'connected' ? (blocked ? 'bg-amber-400' : 'bg-emerald-400') : status === 'reconnecting' ? 'bg-amber-400 animate-pulse' : 'bg-neutral-500';
  const statusLabel =
    status === 'connected'
      ? blocked
        ? 'Tersambung — layar terkunci'
        : 'Tersambung'
      : status === 'reconnecting'
        ? 'Menyambung ulang…'
        : status === 'connecting'
          ? 'Menyambungkan…'
          : 'Tidak tersambung';

  return (
    <div
      ref={rootRef}
      className="relative flex h-[calc(100dvh-3.5rem)] w-full flex-col overflow-hidden bg-ink-950 text-white select-none"
    >
      {/* Stage: canvas + input surface */}
      <div
        ref={stageRef}
        tabIndex={0}
        role="application"
        aria-roledescription="layar jarak jauh"
        aria-label={`Layar PC jarak jauh. ${statusLabel}. Saat fokus, semua tombol keyboard dikirim ke PC; tekan Ctrl+Alt+Shift untuk melepas.`}
        className="relative flex-1 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-600"
        style={{ touchAction: 'none', cursor: connected && !viewOnly ? 'crosshair' : 'default' }}
      >
        <canvas
          ref={canvasRef}
          className="absolute top-0 left-0 origin-top-left"
          style={{ visibility: live && info ? 'visible' : 'hidden' }}
          aria-hidden="true"
        />

        {/* Landing / failed */}
        {(status === 'idle' || status === 'failed') && (
          <div className="absolute inset-0 overflow-y-auto">
            <div className="mx-auto flex min-h-full max-w-lg flex-col items-center justify-center gap-5 px-5 py-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-600/15 text-brand-400">
                <Icon name="monitor" className="h-8 w-8" />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight">Remote Desktop</h1>
                <p className="mt-1 text-sm text-neutral-400">
                  Lihat dan kendalikan layar PC ini langsung dari browser — di laptop maupun HP.
                </p>
              </div>
              {status === 'failed' && message && (
                <p role="alert" className="w-full rounded-xl border border-brand-800 bg-brand-900/40 px-4 py-3 text-sm text-brand-100">
                  {message}
                </p>
              )}
              <button type="button" onClick={connect} className="btn-primary w-full max-w-xs text-base">
                <Icon name="power" />
                {status === 'failed' ? 'Coba sambungkan lagi' : 'Mulai Remote Desktop'}
              </button>
              <fieldset className="w-full">
                <legend className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Kualitas gambar</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={preset === p.id}
                      onClick={() => setPreset(p.id)}
                      title={p.desc}
                      className={`min-h-11 rounded-xl border px-2 text-sm font-semibold transition-colors ${
                        preset === p.id
                          ? 'border-brand-600 bg-brand-600 text-white'
                          : 'border-ink-600 text-neutral-300 hover:border-brand-600'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-neutral-300">
                <input
                  type="checkbox"
                  checked={startViewOnly}
                  onChange={(e) => setStartViewOnly(e.target.checked)}
                  className="h-5 w-5 accent-brand-600"
                />
                Mulai dalam mode lihat saja (tanpa kontrol)
              </label>
              <ul className="space-y-1 text-left text-xs text-neutral-500">
                <li>• Orang di depan PC akan melihat tanda merah &ldquo;Remote session aktif — {username}&rdquo;.</li>
                <li>• Ctrl+Alt+Del tidak bisa dikirim; gunakan Task Manager (Ctrl+Shift+Esc) di menu Tombol.</li>
                <li>• Di HP: mode Touchpad — geser untuk menggerakkan kursor, ketuk untuk klik.</li>
              </ul>
              <a href="#rdp" className="text-sm font-semibold text-brand-400 hover:text-brand-300">
                Akses via aplikasi Remote Desktop (RDP) ↓
              </a>
            </div>
          </div>
        )}

        {/* Connecting / reconnecting overlay */}
        {(status === 'connecting' || status === 'reconnecting' || (connected && !info)) && (
          <div className="absolute inset-0 flex items-center justify-center bg-ink-950/70" role="status" aria-live="polite">
            <div className="flex flex-col items-center gap-3 rounded-2xl bg-ink-900/90 px-6 py-5 text-center">
              <span className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" aria-hidden="true" />
              <p className="text-sm font-semibold">
                {status === 'reconnecting' ? `Koneksi terputus — menyambung ulang (percobaan ${attempt})…` : 'Menyambungkan ke PC…'}
              </p>
              {message && status === 'reconnecting' && <p className="text-xs text-neutral-400">{message}</p>}
              <button type="button" onClick={disconnect} className="btn-sm btn-ghost text-neutral-300 hover:bg-white/10 hover:text-white">
                Batal
              </button>
            </div>
          </div>
        )}

        {/* Lock screen / UAC */}
        {connected && blocked && (
          <div className="pointer-events-none absolute inset-x-0 top-1/3 flex justify-center px-4">
            <p role="status" className="max-w-md rounded-2xl bg-ink-900/95 px-5 py-4 text-center text-sm text-amber-200 shadow-xl">
              Layar PC sedang terkunci atau menampilkan prompt UAC — tidak bisa ditampilkan/dikendalikan dari sini. Buka kunci
              langsung di PC atau lewat aplikasi RDP.
            </p>
          </div>
        )}
      </div>

      {/* Hidden input that opens the phone keyboard */}
      <textarea
        ref={kbdRef}
        aria-label="Ketik untuk mengirim teks ke PC"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        defaultValue={KBD_SENTINEL}
        onInput={onKbdInput}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          syncKbd(e.currentTarget);
        }}
        onKeyDown={onKbdKeyDown}
        onKeyUp={(e) => e.stopPropagation()}
        onFocus={() => setKbdOpen(true)}
        onBlur={() => setKbdOpen(false)}
        className="pointer-events-none absolute bottom-0 left-0 h-px w-px resize-none overflow-hidden border-0 bg-transparent p-0 text-base opacity-0"
        style={{ fontSize: 16 }}
      />

      {/* Toolbar */}
      {live && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center px-2">
          {toolbarOpen ? (
            <div
              ref={toolbarRef}
              role="toolbar"
              aria-label="Kontrol remote desktop"
              className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-2xl border border-white/10 bg-ink-900/90 p-1 shadow-2xl backdrop-blur"
            >
              <div className="flex shrink-0 items-center gap-2 px-2" title={statusLabel}>
                <span className={`h-2.5 w-2.5 rounded-full ${statusDot}`} aria-hidden="true" />
                <span className="sr-only">{statusLabel}</span>
                {showStats && connected && (
                  <span className="hidden font-mono text-[11px] leading-tight text-neutral-400 sm:block" aria-label="Statistik koneksi">
                    {stats.fps} fps · {stats.kbps >= 1000 ? `${(stats.kbps / 1000).toFixed(1)} Mbps` : `${stats.kbps} kbps`} · {stats.rtt} ms
                  </span>
                )}
                {connected && elevMode !== null && (
                  <span
                    className={elevMode ? 'badge-amber' : 'badge-gray'}
                    title={elevMode ? 'Helper berjalan sebagai administrator: jendela admin juga bisa dikendalikan' : 'Helper non-admin: jendela Administrator tidak bisa dikendalikan'}
                  >
                    {elevMode ? 'Mode admin' : 'Mode standar'}
                  </span>
                )}
                {viewOnly && <span className="badge-red">Lihat saja</span>}
                {anyLatch && (
                  <span className="badge-dark border border-brand-600" aria-label="Modifier aktif">
                    {(['ctrl', 'alt', 'shift', 'win'] as Modifier[])
                      .filter((m) => latches[m])
                      .map((m) => m[0].toUpperCase() + m.slice(1))
                      .join('+')}
                  </span>
                )}
              </div>
              <ToolButton icon="keyboard" label={kbdOpen ? 'Tutup keyboard' : 'Keyboard'} onClick={openKeyboard} active={kbdOpen} />
              <ToolButton icon="keys" label="Tombol khusus" onClick={() => setSheet(sheet === 'keys' ? null : 'keys')} active={sheet === 'keys'} />
              <ToolButton icon="clipboard" label="Clipboard" onClick={() => setSheet(sheet === 'clip' ? null : 'clip')} active={sheet === 'clip'} />
              <ToolButton icon="settings" label="Pengaturan" onClick={() => setSheet(sheet === 'settings' ? null : 'settings')} active={sheet === 'settings'} />
              {canFullscreen && (
                <ToolButton
                  icon={isFullscreen ? 'shrink' : 'expand'}
                  label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
                  onClick={() => void toggleFullscreen()}
                />
              )}
              <ToolButton icon="power" label="Putuskan" onClick={disconnect} danger />
              <ToolButton icon="chevronUp" label="Sembunyikan toolbar" onClick={() => setToolbarOpen(false)} />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setToolbarOpen(true)}
              aria-label={`Tampilkan toolbar (${statusLabel})`}
              className="pointer-events-auto inline-flex h-9 items-center gap-2 rounded-b-xl rounded-t-md border border-white/10 bg-ink-900/80 px-3 text-neutral-200 shadow-lg backdrop-blur"
            >
              <span className={`h-2 w-2 rounded-full ${statusDot}`} aria-hidden="true" />
              <Icon name="chevronDown" className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {/* Sheets */}
      {live && sheet === 'keys' && (
        <SheetPanel title="Tombol khusus" onClose={() => setSheet(null)}>
          <div className="mb-4">
            <p className="mb-2 text-xs text-neutral-400">
              Tahan modifier: ketuk sekali, lalu tekan tombol/huruf berikutnya (sekali pakai).
            </p>
            <div className="grid grid-cols-4 gap-2">
              {(['ctrl', 'alt', 'shift', 'win'] as Modifier[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={latches[m]}
                  onClick={() => toggleLatch(m)}
                  className={`min-h-11 rounded-xl border text-sm font-semibold ${
                    latches[m] ? 'border-brand-500 bg-brand-600 text-white' : 'border-ink-600 bg-ink-800 text-neutral-200 hover:border-brand-600'
                  }`}
                >
                  {m === 'win' ? 'Win' : m[0].toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
          </div>
          {SPECIAL_GROUPS.map((g) => (
            <div key={g.title} className="mb-4">
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">{g.title}</h3>
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                {g.items.map((k) => (
                  <button
                    key={k.label}
                    type="button"
                    aria-label={k.aria}
                    onClick={() => pressSpecial(k)}
                    className="min-h-11 rounded-xl border border-ink-600 bg-ink-800 px-1 text-sm font-semibold text-neutral-100 hover:border-brand-600 active:bg-brand-700"
                  >
                    {k.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button type="button" onClick={lockPc} className="btn-danger w-full">
            <Icon name="lock" />
            Kunci PC (Win+L)
          </button>
          <p className="mt-2 text-xs text-neutral-500">Ctrl+Alt+Del tidak bisa dikirim dari browser — gunakan Task Mgr.</p>
        </SheetPanel>
      )}

      {live && sheet === 'clip' && (
        <SheetPanel title="Clipboard" onClose={() => setSheet(null)}>
          <section className="mb-5">
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Dari PC ke perangkat ini</h3>
            <button type="button" onClick={getPcClipboard} className="btn-dark w-full border border-ink-600">
              <Icon name="download" />
              Salin clipboard PC
            </button>
            {clipFromPc !== null && (
              <textarea
                readOnly
                value={clipFromPc}
                aria-label="Isi clipboard PC"
                onFocus={(e) => e.currentTarget.select()}
                rows={3}
                className="mt-2 w-full rounded-xl border border-ink-600 bg-ink-950 p-2 font-mono text-xs text-neutral-200"
              />
            )}
          </section>
          <section>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Dari perangkat ini ke PC</h3>
            <textarea
              value={clipInput}
              onChange={(e) => setClipInput(e.target.value)}
              placeholder="Tempel atau ketik teks di sini…"
              aria-label="Teks untuk dikirim ke clipboard PC"
              rows={3}
              className="w-full rounded-xl border border-ink-600 bg-ink-950 p-2 text-base text-white placeholder:text-neutral-500 sm:text-sm"
            />
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button type="button" onClick={() => void pasteFromDevice()} className="btn-sm btn-ghost border border-ink-600 text-neutral-200 hover:bg-white/10 hover:text-white">
                Ambil clipboard HP
              </button>
              <button type="button" onClick={() => sendClipboard(false)} className="btn-sm btn-dark border border-ink-600">
                Kirim ke PC
              </button>
              <button type="button" onClick={() => sendClipboard(true)} className="btn-sm btn-primary">
                Kirim & tempel
              </button>
            </div>
          </section>
        </SheetPanel>
      )}

      {live && sheet === 'settings' && (
        <SheetPanel title="Pengaturan" onClose={() => setSheet(null)}>
          <fieldset className="mb-5">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Kualitas gambar</legend>
            <div className="grid grid-cols-2 gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={preset === p.id}
                  onClick={() => changePreset(p.id)}
                  className={`rounded-xl border px-3 py-2 text-left ${
                    preset === p.id ? 'border-brand-500 bg-brand-600/20' : 'border-ink-600 bg-ink-800 hover:border-brand-600'
                  }`}
                >
                  <span className="block text-sm font-semibold">{p.label}</span>
                  <span className="block text-xs text-neutral-400">{p.desc}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="mb-5">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Mode sentuh</legend>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['touchpad', 'Touchpad', 'trackpad'],
                  ['direct', 'Sentuh langsung', 'touch'],
                ] as const
              ).map(([id, label, icon]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={inputMode === id}
                  onClick={() => setInputMode(id)}
                  className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold ${
                    inputMode === id ? 'border-brand-500 bg-brand-600 text-white' : 'border-ink-600 bg-ink-800 text-neutral-200'
                  }`}
                >
                  <Icon name={icon} />
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-neutral-400">
              {inputMode === 'touchpad'
                ? 'Geser 1 jari = gerak kursor · ketuk = klik · ketuk 2 jari = klik kanan · geser 2 jari = scroll · tahan lalu geser = drag · cubit = zoom.'
                : 'Ketuk = klik di titik itu · tahan = klik kanan · geser = drag · cubit = zoom · geser 2 jari = scroll (geser tampilan saat di-zoom).'}
            </p>
          </fieldset>

          <fieldset className="mb-5">
            <legend className="mb-2 text-xs font-semibold tracking-wide text-neutral-400 uppercase">Tampilan</legend>
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                aria-pressed={zoomFit}
                onClick={fitView}
                className={`min-h-11 rounded-xl border text-sm font-semibold ${zoomFit ? 'border-brand-500 bg-brand-600 text-white' : 'border-ink-600 bg-ink-800'}`}
              >
                Pas layar
              </button>
              <button type="button" onClick={() => zoomCenter('actual')} className="min-h-11 rounded-xl border border-ink-600 bg-ink-800 text-sm font-semibold">
                1:1
              </button>
              <button type="button" aria-label="Perkecil" onClick={() => zoomCenter(1 / 1.25)} className="min-h-11 rounded-xl border border-ink-600 bg-ink-800 text-lg font-semibold">
                −
              </button>
              <button type="button" aria-label="Perbesar" onClick={() => zoomCenter(1.25)} className="min-h-11 rounded-xl border border-ink-600 bg-ink-800 text-lg font-semibold">
                +
              </button>
            </div>
            {info && info.monitors.length > 1 && (
              <div className="mt-3">
                <label htmlFor="desk-monitor" className="mb-1 block text-xs text-neutral-400">
                  Monitor
                </label>
                <select
                  id="desk-monitor"
                  value={info.monitor}
                  onChange={(e) => send({ t: 'monitor', i: Number(e.target.value) })}
                  className="min-h-11 w-full rounded-xl border border-ink-600 bg-ink-800 px-3 text-sm text-white"
                >
                  {info.monitors.map((m, i) => (
                    <option key={i} value={i}>
                      Monitor {i + 1} — {m.w}×{m.h}
                      {m.primary ? ' (utama)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {info && (
              <p className="mt-2 text-xs text-neutral-500">
                Layar PC {info.w}×{info.h} · dikirim {info.sw}×{info.sh} ({info.scale}%)
              </p>
            )}
          </fieldset>

          <div className="mb-5 space-y-2">
            <button
              type="button"
              role="switch"
              aria-checked={viewOnly}
              onClick={toggleViewOnly}
              className="flex min-h-11 w-full items-center justify-between rounded-xl border border-ink-600 bg-ink-800 px-3 text-sm font-semibold"
            >
              <span className="flex items-center gap-2">
                <Icon name={viewOnly ? 'eyeOff' : 'eye'} />
                Mode lihat saja
              </span>
              <span className={`h-6 w-11 rounded-full p-0.5 transition-colors ${viewOnly ? 'bg-brand-600' : 'bg-ink-600'}`} aria-hidden="true">
                <span className={`block h-5 w-5 rounded-full bg-white transition-transform ${viewOnly ? 'translate-x-5' : ''}`} />
              </span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={showStats}
              onClick={() => setShowStats(!showStats)}
              className="flex min-h-11 w-full items-center justify-between rounded-xl border border-ink-600 bg-ink-800 px-3 text-sm font-semibold"
            >
              <span>Tampilkan statistik</span>
              <span className={`h-6 w-11 rounded-full p-0.5 transition-colors ${showStats ? 'bg-brand-600' : 'bg-ink-600'}`} aria-hidden="true">
                <span className={`block h-5 w-5 rounded-full bg-white transition-transform ${showStats ? 'translate-x-5' : ''}`} />
              </span>
            </button>
          </div>

          {connected && (
            <p className="mb-4 font-mono text-xs text-neutral-400">
              {stats.fps} fps · {stats.kbps} kbps · latensi {stats.rtt} ms
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={screenshot} className="btn-sm btn-dark border border-ink-600">
              <Icon name="camera" className="h-4 w-4" />
              Tangkapan layar
            </button>
            <button type="button" onClick={() => send({ t: 'refresh' })} className="btn-sm btn-dark border border-ink-600">
              <Icon name="refresh" className="h-4 w-4" />
              Segarkan layar
            </button>
          </div>
        </SheetPanel>
      )}

      {/* Portrait hint */}
      {connected && isTouch && portrait && !portraitDismissed && !sheet && (
        <div className="absolute inset-x-3 bottom-3 z-10 flex items-center gap-3 rounded-2xl bg-ink-900/95 px-4 py-3 text-sm shadow-xl">
          <span className="flex-1">Putar HP ke landscape untuk layar lebih besar.</span>
          <button
            type="button"
            onClick={() => setPortraitDismissed(true)}
            aria-label="Tutup saran"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-300 hover:bg-white/10"
          >
            <Icon name="close" className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Toast */}
      <div aria-live="polite" role="status" className="pointer-events-none absolute inset-x-0 bottom-20 z-40 flex justify-center px-4">
        {toast && <p className="rounded-xl bg-ink-800/95 px-4 py-2 text-sm text-white shadow-xl">{toast}</p>}
      </div>
    </div>
  );
}

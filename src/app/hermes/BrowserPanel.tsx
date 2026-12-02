'use client';

// Live view of the Chromium that Hermes drives, streamed over /ws/hermes-browser
// (CDP screencast relayed server-side; the CDP port is never exposed). While the
// user holds control, mouse/touch/keyboard input is forwarded to the page.
// Orientation = real viewport emulation (CDP), zoom/pan = CSS transform on the
// canvas; all geometry lives in src/lib/browser-view.ts (unit-tested).
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import { ht } from './i18n-helper';
import {
  actualZoom,
  clampView,
  clientToPage,
  dsfFor,
  fillRatio,
  fitSize,
  frameRequest,
  fitView,
  normalizeUrlInput,
  panView,
  pinchView,
  shownScale,
  tabLabel,
  viewportFor,
  zoomAround,
  type OrientMode,
  type PinchStart,
  type View,
} from '@/lib/browser-view';

interface Tab {
  id: string;
  title: string;
  url: string;
}
interface FrameMeta {
  w: number;
  h: number;
  top: number;
  s: number;
}
interface ViewInfo {
  emulated: boolean;
  busy: boolean;
  win: { w: number; h: number; dpr: number; sw: number; sh: number } | null;
}
type Holder = { username: string; you: boolean; since: string } | null;

export interface BrowserState {
  available: boolean;
  controlling: boolean;
}

function modifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

const BUTTONS = ['left', 'middle', 'right'] as const;
const MODE_KEY = 'hermes.browser.orient';
const MODES: OrientMode[] = ['native', 'auto', 'portrait', 'landscape'];
const MODE_LABEL: Record<OrientMode, MessageKey> = { native: 'hermes.br.mode.native', auto: 'hermes.br.mode.auto', portrait: 'hermes.br.mode.portrait', landscape: 'hermes.br.mode.landscape' };
const MODE_TIP: Record<OrientMode, MessageKey> = {
  native: 'hermes.br.tip.native',
  auto: 'hermes.br.tip.auto',
  portrait: 'hermes.br.tip.portrait',
  landscape: 'hermes.br.tip.landscape',
};
const MODE_ICON: Record<OrientMode, IconName> = { native: 'laptop', auto: 'fill', portrait: 'phone', landscape: 'landscape' };
const IDENTITY: View = { z: 1, tx: 0, ty: 0 };

function readSavedMode(): OrientMode {
  try {
    const saved = typeof window === 'undefined' ? null : localStorage.getItem(MODE_KEY);
    if (saved && (MODES as string[]).includes(saved)) return saved as OrientMode;
  } catch {
    /* storage unavailable */
  }
  return 'native'; // default: don't resize the tab Hermes is working in
}

function qualityBucket(z: number): number {
  return z < 1.5 ? 1 : z < 2.5 ? 2 : 3;
}

type IconName =
  | 'back' | 'forward' | 'reload' | 'plus' | 'close' | 'minus' | 'expand' | 'shrink' | 'laptop' | 'fill'
  | 'phone' | 'landscape' | 'move' | 'chevup' | 'keyboard' | 'hand' | 'eye' | 'info' | 'actual';
const ICON_PATH: Record<IconName, string> = {
  back: 'M15 18l-6-6 6-6',
  forward: 'M9 6l6 6-6 6',
  reload: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  minus: 'M5 12h14',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  shrink: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  laptop: 'M5 5h14v10H5zM2 19h20',
  fill: 'M3 5h18v14H3zM9 12H6m0 0l1.5-1.5M6 12l1.5 1.5M15 12h3m0 0l-1.5-1.5M18 12l-1.5 1.5',
  phone: 'M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2',
  landscape: 'M3 8v8a1 1 0 001 1h16a1 1 0 001-1V8a1 1 0 00-1-1H4a1 1 0 00-1 1zM18 11v2',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3',
  chevup: 'M6 15l6-6 6 6',
  keyboard: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  hand: 'M9 11V5.5a1.5 1.5 0 013 0V10M12 10V4.5a1.5 1.5 0 013 0V10M15 10V6.5a1.5 1.5 0 013 0V13a6 6 0 01-6 6h-1a6 6 0 01-5-3l-2-3.2a1.5 1.5 0 012.4-1.7L9 14',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM9 12a3 3 0 106 0 3 3 0 10-6 0',
  info: 'M12 8h.01M11 12h1v5h1M3 12a9 9 0 1018 0 9 9 0 10-18 0',
  actual: 'M4 4h16v16H4zM9 9l3-2v10',
};
function Ico({ n, className = 'h-[18px] w-[18px]' }: { n: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICON_PATH[n]} />
    </svg>
  );
}

// Shared look: compact icon button with hover / pressed / focus / disabled states.
const IBTN =
  'inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 text-xs font-semibold text-neutral-600 transition-colors sm:h-8 sm:min-w-8 hover:bg-neutral-100 hover:text-ink-950 active:bg-neutral-200 aria-pressed:bg-brand-600 aria-pressed:text-white aria-pressed:hover:bg-brand-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent';

export default function BrowserPanel({
  visible,
  onState,
}: {
  visible: boolean;
  onState?: (s: BrowserState) => void;
}) {
  const tr = useT();
  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const kbRef = useRef<HTMLInputElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const metaRef = useRef<FrameMeta | null>(null);
  const visibleRef = useRef(visible);
  const touchRef = useRef<{ x: number; y: number; lx: number; ly: number; moved: boolean } | null>(null);
  const moveRaf = useRef<number | null>(null);
  const pendingMove = useRef<{ x: number; y: number; b: string; m: number } | null>(null);
  // zoom / gesture bookkeeping
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<PinchStart | null>(null);
  const panRef = useRef<{ x: number; y: number; view: View } | null>(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const modeRef = useRef<OrientMode>('native');
  const qRef = useRef(1);
  // (modeRef is synced from state in the effect below)
  const viewRef = useRef<View>(IDENTITY);
  const boxSizeRef = useRef({ w: 0, h: 0 });
  const fitRef = useRef({ w: 0, h: 0 });
  const activeRef = useRef<string | null>(null);

  const [conn, setConn] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [available, setAvailable] = useState<boolean | null>(null);
  const [reason, setReason] = useState('');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [page, setPage] = useState<{ url: string; title: string }>({ url: '', title: '' });
  const [holder, setHolder] = useState<Holder>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [notice, setNotice] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [editingUrl, setEditingUrl] = useState(false);
  const [mode, setMode] = useState<OrientMode>(readSavedMode);
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  const [frame, setFrame] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>(IDENTITY);
  const [panMode, setPanMode] = useState(false);
  const [expandedState, setExpanded] = useState(false);
  const expanded = expandedState && visible; // hidden panel never keeps a full-screen overlay
  const [barsHidden, setBarsHidden] = useState(false);
  const [hintOff, setHintOff] = useState(false);
  const [vinfo, setVinfo] = useState<ViewInfo>({ emulated: false, busy: false, win: null });

  const controlling = !!holder?.you;

  // Derived geometry (render-pure).
  const fit = fitSize(boxSize.w, boxSize.h, frame.w, frame.h);
  const cview = clampView(view, boxSize, fit);
  const qBucket = qualityBucket(cview.z);

  useEffect(() => {
    modeRef.current = mode;
    viewRef.current = cview;
    boxSizeRef.current = boxSize;
    fitRef.current = fit;
  });

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((n) => (n === msg ? '' : n)), 5000);
  }, []);

  const send = useCallback((obj: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }, []);

  const sendWatch = useCallback(() => {
    const box = boxRef.current;
    const dpr = window.devicePixelRatio || 1;
    const cw = box?.clientWidth || 0;
    const ch = box?.clientHeight || 0;
    // Frame size = the panel's physical pixels (x zoom quality), so the picture is
    // as sharp as it is shown, never a tiny upscaled bitmap.
    const fr = frameRequest(cw, ch, dpr, qRef.current);
    const vp = viewportFor(modeRef.current, cw, ch);
    send({
      t: 'watch',
      on: visibleRef.current,
      w: fr.w,
      h: fr.h,
      vp: vp ? { ...vp, dsf: dsfFor(vp, cw, ch, dpr) } : null,
    });
  }, [send]);

  const changeMode = (m: OrientMode) => {
    modeRef.current = m;
    setMode(m);
    setView(IDENTITY);
    setPanMode(false);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* ignore */
    }
    sendWatch();
  };

  // Connection with reconnect.
  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const draw = async (buf: ArrayBuffer) => {
      const view = new DataView(buf);
      if (view.byteLength < 3 || view.getUint8(0) !== 1) return;
      const metaLen = view.getUint16(1);
      let meta: FrameMeta;
      try {
        meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 3, metaLen))) as FrameMeta;
      } catch {
        return;
      }
      const jpeg = new Blob([new Uint8Array(buf, 3 + metaLen)], { type: 'image/jpeg' });
      try {
        const bmp = await createImageBitmap(jpeg);
        const c = canvasRef.current;
        if (!c) {
          bmp.close();
          return;
        }
        if (c.width !== bmp.width || c.height !== bmp.height) {
          c.width = bmp.width;
          c.height = bmp.height;
        }
        c.getContext('2d')?.drawImage(bmp, 0, 0);
        // meta = the page's CSS size in the coordinate space of input events (verified
        // against live CDP, native and emulated). Fall back to the bitmap if missing.
        const fw = Math.round((meta.w || bmp.width) * 100) / 100;
        const fh = Math.round((meta.h || bmp.height) * 100) / 100;
        metaRef.current = { w: fw, h: fh, top: meta.top || 0, s: meta.s || 1 };
        // Layout aspect follows the page (css px), not the (possibly scaled) bitmap.
        setFrame((f) => (f.w === fw && f.h === fh ? f : { w: fw, h: fh }));
        bmp.close();
        setHasFrame(true);
      } catch {
        /* undecodable frame */
      }
    };

    const connect = () => {
      if (stopped) return;
      setConn('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws/hermes-browser`);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConn('open');
        sendWatch();
        ping = setInterval(() => send({ t: 'ping' }), 25_000);
      };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          void draw(ev.data);
          return;
        }
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        switch (m.t) {
          case 'status':
            setAvailable(m.available === true);
            setReason(typeof m.reason === 'string' ? m.reason : '');
            if (m.available !== true) setHasFrame(false);
            break;
          case 'tabs':
            setTabs(Array.isArray(m.tabs) ? (m.tabs as Tab[]) : []);
            {
              const next = typeof m.active === 'string' ? m.active : null;
              if (next !== activeRef.current) {
                activeRef.current = next;
                setView(IDENTITY);
                setPanMode(false);
              }
              setActive(next);
            }
            setFollow(m.follow !== false);
            break;
          case 'page':
            setPage((p) => ({
              url: typeof m.url === 'string' ? m.url : p.url,
              title: typeof m.title === 'string' ? m.title : p.title,
            }));
            break;
          case 'view': {
            const w = m.win as { w?: number; h?: number; dpr?: number; sw?: number; sh?: number } | null;
            setVinfo({
              emulated: m.emulated === true,
              busy: m.busy === true,
              win:
                w && Number(w.w) > 0 && Number(w.h) > 0
                  ? { w: Math.round(Number(w.w)), h: Math.round(Number(w.h)), dpr: Number(w.dpr) || 1, sw: Number(w.sw) || 0, sh: Number(w.sh) || 0 }
                  : null,
            });
            if (m.busy === true) flash(ht('hermes.br.busy'));
            break;
          }
          case 'newtab':
            // We opened a blank tab: jump straight to the address bar.
            setPage({ url: 'about:blank', title: '' });
            setUrlInput('');
            setEditingUrl(true);
            break;
          case 'control':
            setHolder((m.holder as Holder) ?? null);
            break;
          case 'error':
            flash(typeof m.message === 'string' ? m.message : ht('hermes.br.error'));
            break;
          default:
            break;
        }
      };
      ws.onclose = () => {
        if (ping) clearInterval(ping);
        ping = null;
        if (wsRef.current === ws) wsRef.current = null;
        setConn('closed');
        setHolder(null);
        if (!stopped) {
          attempt += 1;
          retry = setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4)));
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (ping) clearInterval(ping);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [send, sendWatch, flash]);

  // Start/stop the screencast with visibility; resend size on resize.
  useEffect(() => {
    visibleRef.current = visible;
    sendWatch();
  }, [visible, sendWatch]);

  // The stage element is recreated when the view expands/collapses (portal), so
  // (re)bind the size observer to it and ask for a fresh frame at the new size.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      setBoxSize((b) => (b.w === w && b.h === h ? b : { w, h }));
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        // The soft keyboard shrinks the box: do not relayout the page for that.
        if (document.activeElement === kbRef.current) return;
        if (visibleRef.current) sendWatch();
      }, 400);
    });
    ro.observe(box);
    return () => {
      ro.disconnect();
      if (t) clearTimeout(t);
    };
  }, [sendWatch, expanded]);

  // Sharper frames when zoomed in (request a bigger screencast, debounced).
  useEffect(() => {
    if (qRef.current === qBucket) return;
    qRef.current = qBucket;
    const t = setTimeout(() => {
      if (visibleRef.current) sendWatch();
    }, 500);
    return () => clearTimeout(t);
  }, [qBucket, sendWatch]);

  useEffect(() => {
    onState?.({ available: available === true, controlling });
  }, [available, controlling, onState]);

  // Keep the active tab chip in view.
  useEffect(() => {
    stripRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [tabs, active, expanded]);

  // ---- expand (near full-screen overlay) ----------------------------------------
  const openExpanded = () => {
    setBarsHidden(typeof window !== 'undefined' && window.innerHeight < 480); // phone in landscape
    setHasFrame(false); // the canvas is recreated; a fresh frame follows the resize
    setExpanded(true);
  };
  const closeExpanded = useCallback(() => {
    setHasFrame(false);
    setExpanded(false);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // While controlling, Esc belongs to the page (the canvas handler consumes it).
      if (e.key === 'Escape' && !e.defaultPrevented) closeExpanded();
    };
    window.addEventListener('keydown', onKeyDown);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prev;
    };
  }, [expanded, closeExpanded]);

  // ---- zoom helpers ----------------------------------------------------------
  const zoomTo = (z: number, ax?: number, ay?: number) => {
    const b = boxSizeRef.current;
    setView(zoomAround(viewRef.current, z, ax ?? b.w / 2, ay ?? b.h / 2, b, fitRef.current));
  };
  const zoomFit = () => setView(fitView(boxSizeRef.current, fitRef.current));
  const zoomActual = () => {
    const f = metaRef.current;
    zoomTo(actualZoom(fitRef.current, f ? f.w : 0));
  };
  const toggleZoomAt = (x: number, y: number) => {
    if (viewRef.current.z > 1.05) zoomFit();
    else zoomTo(2.5, x, y);
  };

  // ---- input mapping ---------------------------------------------------------
  const toPage = (clientX: number, clientY: number, allowOutside = false): { x: number; y: number } | null => {
    const c = canvasRef.current;
    const meta = metaRef.current;
    if (!c || !meta) return null;
    // The rect includes the zoom/pan transform, so mapping stays exact at any zoom.
    return clientToPage(clientX, clientY, c.getBoundingClientRect(), meta, allowOutside);
  };

  const boxPt = (e: { clientX: number; clientY: number }) => {
    const r = boxRef.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  const flushMove = () => {
    moveRaf.current = null;
    const p = pendingMove.current;
    pendingMove.current = null;
    if (p) send({ t: 'mouse', e: 'move', x: p.x, y: p.y, b: p.b, c: 0, m: p.m });
  };

  const pinchPoints = () => {
    const pts = Array.from(pointersRef.current.values());
    if (pts.length < 2) return null;
    const [a, b] = pts;
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const bp = boxPt(e);
    if (e.pointerType === 'touch') {
      pointersRef.current.set(e.pointerId, bp);
      if (pointersRef.current.size === 2) {
        // Second finger: pinch/pan gesture, cancel any tap or drag in progress.
        e.preventDefault();
        touchRef.current = null;
        panRef.current = null;
        lastTapRef.current = null;
        const pp = pinchPoints();
        if (pp) pinchRef.current = { dist: pp.dist, mx: pp.mx, my: pp.my, view: viewRef.current };
        return;
      }
      if (pointersRef.current.size > 2) return;
    }
    if (panMode || !controlling) {
      e.preventDefault();
      const now = Date.now();
      const lt = lastTapRef.current;
      if (lt && now - lt.t < 320 && Math.hypot(bp.x - lt.x, bp.y - lt.y) < 30) {
        lastTapRef.current = null;
        toggleZoomAt(bp.x, bp.y);
        return;
      }
      lastTapRef.current = { t: now, x: bp.x, y: bp.y };
      panRef.current = { x: bp.x, y: bp.y, view: viewRef.current };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    e.preventDefault();
    canvasRef.current?.focus();
    const p = toPage(e.clientX, e.clientY);
    if (!p) return;
    if (e.pointerType === 'touch') {
      touchRef.current = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
      return;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    send({ t: 'mouse', e: 'down', x: p.x, y: p.y, b: BUTTONS[e.button] ?? 'left', c: e.detail || 1, m: modifiers(e) });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch' && pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, boxPt(e));
    if (pinchRef.current) {
      const pp = pinchPoints();
      if (pp) setView(pinchView(pinchRef.current, pp.dist, pp.mx, pp.my, boxSizeRef.current, fitRef.current));
      return;
    }
    if (panRef.current) {
      const bp = boxPt(e);
      const s = panRef.current;
      if (Math.hypot(bp.x - s.x, bp.y - s.y) > 6) lastTapRef.current = null;
      setView(panView(s.view, bp.x - s.x, bp.y - s.y, boxSizeRef.current, fitRef.current));
      return;
    }
    if (!controlling) return;
    if (e.pointerType === 'touch') {
      const t = touchRef.current;
      if (!t) return;
      const dx = e.clientX - t.lx;
      const dy = e.clientY - t.ly;
      if (!t.moved && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 8) t.moved = true;
      if (t.moved) {
        const p = toPage(e.clientX, e.clientY);
        const meta = metaRef.current;
        const r = canvasRef.current?.getBoundingClientRect();
        const scale = meta && r && r.width ? meta.w / r.width : 1;
        if (p) send({ t: 'wheel', x: p.x, y: p.y, dx: -dx * scale, dy: -dy * scale, m: 0 });
        t.lx = e.clientX;
        t.ly = e.clientY;
      }
      return;
    }
    const p = toPage(e.clientX, e.clientY, true);
    if (!p) return;
    const b = e.buttons & 1 ? 'left' : e.buttons & 2 ? 'right' : e.buttons & 4 ? 'middle' : 'none';
    pendingMove.current = { x: p.x, y: p.y, b, m: modifiers(e) };
    if (moveRaf.current === null) moveRaf.current = requestAnimationFrame(flushMove);
  };

  const endGesture = () => {
    pointersRef.current.clear();
    pinchRef.current = null;
    panRef.current = null;
    touchRef.current = null;
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') pointersRef.current.delete(e.pointerId);
    if (pinchRef.current) {
      if (pointersRef.current.size < 2) pinchRef.current = null;
      touchRef.current = null;
      return;
    }
    if (panRef.current) {
      panRef.current = null;
      return;
    }
    if (!controlling) return;
    e.preventDefault();
    const p = toPage(e.clientX, e.clientY, e.pointerType !== 'touch');
    if (e.pointerType === 'touch') {
      const t = touchRef.current;
      touchRef.current = null;
      if (t && !t.moved && p) {
        send({ t: 'mouse', e: 'move', x: p.x, y: p.y, b: 'none', c: 0, m: 0 });
        send({ t: 'mouse', e: 'down', x: p.x, y: p.y, b: 'left', c: 1, m: 0 });
        send({ t: 'mouse', e: 'up', x: p.x, y: p.y, b: 'left', c: 1, m: 0 });
      }
      return;
    }
    if (!p) return;
    send({ t: 'mouse', e: 'up', x: p.x, y: p.y, b: BUTTONS[e.button] ?? 'left', c: e.detail || 1, m: modifiers(e) });
  };

  // Wheel needs a non-passive listener: ctrl+wheel (and trackpad pinch) zooms,
  // plain wheel scrolls the page while controlling, or pans when zoomed in view-only.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      const br = box.getBoundingClientRect();
      if (e.ctrlKey) {
        e.preventDefault();
        const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01));
        setView(zoomAround(viewRef.current, viewRef.current.z * f, e.clientX - br.left, e.clientY - br.top, boxSizeRef.current, fitRef.current));
        return;
      }
      if (controlling && !panMode) {
        const p = toPage(e.clientX, e.clientY);
        if (!p) return;
        e.preventDefault();
        const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
        send({ t: 'wheel', x: p.x, y: p.y, dx: e.deltaX * k, dy: e.deltaY * k, m: modifiers(e) });
      } else if (viewRef.current.z > 1) {
        e.preventDefault();
        const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
        setView(panView(viewRef.current, -e.deltaX * k, -e.deltaY * k, boxSizeRef.current, fitRef.current));
      }
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [controlling, panMode, send, expanded]);

  const onKey = (e: React.KeyboardEvent<HTMLElement>, type: 'down' | 'up') => {
    if (!controlling) return;
    if (e.nativeEvent.isComposing) return;
    // Let the browser's own paste happen so we receive the paste event.
    if (type === 'down' && (e.ctrlKey || e.metaKey) && (e.key === 'v' || e.key === 'V')) return;
    e.preventDefault();
    const printable = e.key.length === 1;
    send({
      t: 'key',
      e: type,
      key: e.key,
      code: e.code,
      kc: e.keyCode || 0,
      m: modifiers(e),
      ...(type === 'down' && printable ? { text: e.key } : {}),
    });
  };

  const onPaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (!controlling) return;
    const text = e.clipboardData.getData('text/plain');
    if (text) {
      e.preventDefault();
      send({ t: 'text', s: text.slice(0, 4000) });
    }
  };

  // Mobile soft keyboard: a hidden input whose text is forwarded.
  const onKbInput = (e: React.FormEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (el.value) send({ t: 'text', s: el.value });
    el.value = '';
  };
  const onKbKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (['Backspace', 'Enter', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 'Delete'].includes(e.key)) {
      e.preventDefault();
      send({ t: 'key', e: 'down', key: e.key, code: e.code || e.key, kc: e.keyCode || 0, m: modifiers(e) });
      send({ t: 'key', e: 'up', key: e.key, code: e.code || e.key, kc: e.keyCode || 0, m: modifiers(e) });
    }
  };

  const take = () => {
    send({ t: 'take' });
    setTimeout(() => canvasRef.current?.focus(), 50);
  };
  const release = () => {
    setPanMode(false);
    setEditingUrl(false);
    send({ t: 'release' });
  };

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const u = normalizeUrlInput(urlInput);
    if (!u) {
      flash(ht('hermes.br.bad_url'));
      return;
    }
    send({ t: 'nav', a: 'goto', url: u });
    setEditingUrl(false);
  };

  const newTab = () => {
    if (!controlling) {
      flash(ht('hermes.br.take_newtab'));
      return;
    }
    send({ t: 'newtab' });
  };
  const closeTab = (id: string) => {
    if (!controlling) return;
    send({ t: 'closetab', id });
  };
  const openUrlBar = () => {
    if (!controlling) {
      flash(ht('hermes.br.take_type'));
      return;
    }
    setUrlInput(page.url === 'about:blank' ? '' : page.url);
    setEditingUrl(true);
  };


  const statusText =
    conn !== 'open'
      ? conn === 'connecting'
        ? tr('hermes.br.connecting')
        : tr('hermes.br.reconnecting')
      : available === false
        ? reason || tr('hermes.br.not_running')
        : available === null
          ? tr('hermes.br.searching')
          : !hasFrame
            ? tr('hermes.br.waiting_frame')
            : '';

  const zoomed = cview.z > 1.01;
  const scale = shownScale(boxSize, frame); // screen px per page px at zoom 1
  const shown = scale * cview.z;
  const tiny = hasFrame && mode === 'native' && !vinfo.emulated && !hintOff && !expanded && shown < 0.55 && fillRatio(boxSize, frame) < 0.7;
  const pageSize = frame.w > 0 ? `${Math.round(frame.w)}×${Math.round(frame.h)}` : '';
  const infoText = !pageSize
    ? ''
    : vinfo.emulated
      ? `${tr(MODE_LABEL[mode])} ${pageSize}`
      : vinfo.win
        ? tr('hermes.br.info.laptop', { w: vinfo.win.w, h: vinfo.win.h })
        : pageSize;
  const infoTip = vinfo.emulated
    ? tr('hermes.br.tip.emulated', { size: pageSize, pct: Math.round(shown * 100) })
    : vinfo.win
      ? tr('hermes.br.tip.win', { w: vinfo.win.w, h: vinfo.win.h, dpr: vinfo.win.dpr, sw: vinfo.win.sw, sh: vinfo.win.sh, pct: Math.round(shown * 100) })
      : tr('hermes.br.tip.page', { size: pageSize, pct: Math.round(shown * 100) });

  const content = (
    <div className="flex h-full min-h-0 flex-col bg-white">
      {!barsHidden && (
        <>
          {/* Tab strip */}
          <div className="flex items-center gap-1 border-b border-neutral-200 px-2 py-1">
            <span
              className={`mx-1 inline-block h-2 w-2 shrink-0 rounded-full ${available ? 'bg-emerald-500' : 'bg-neutral-300'}`}
              role="img"
              aria-label={available ? tr('hermes.br.running') : tr('hermes.br.not_running_short')}
            />
            <button
              type="button"
              aria-pressed={follow}
              disabled={!available}
              onClick={() => send({ t: 'tab', id: null })}
              title={follow ? tr('hermes.br.following_title') : tr('hermes.br.follow_back_title')}
              aria-label={follow ? tr('hermes.br.following') : tr('hermes.br.follow')}
              className={IBTN}
            >
              <Ico n="eye" />
              <span className="hidden sm:inline">{follow ? 'Ikuti Hermes' : 'Ikuti'}</span>
            </button>
            <div ref={stripRef} role="tablist" aria-label={tr('hermes.br.tabs')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
              {tabs.length === 0 && <span className="px-2 text-xs text-neutral-400">{tr('hermes.br.no_tabs')}</span>}
              {tabs.map((t) => {
                const on = t.id === active;
                return (
                  <div
                    key={t.id}
                    className={`flex h-8 max-w-[11rem] shrink-0 items-center rounded-lg text-xs transition-colors ${
                      on ? 'bg-ink-950 text-white' : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                    }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={on}
                      title={t.url || t.title}
                      onClick={() => send({ t: 'tab', id: t.id })}
                      className="min-w-0 flex-1 truncate rounded-lg px-2.5 text-left font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600"
                    >
                      {tabLabel(t).slice(0, 40)}
                    </button>
                    {controlling && tabs.length > 1 && (
                      <button
                        type="button"
                        aria-label={tr('hermes.br.close_tab_n', { name: tabLabel(t).slice(0, 30) })}
                        title={tr('hermes.br.close_tab')}
                        onClick={() => closeTab(t.id)}
                        className={`mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${on ? 'hover:bg-white/20' : 'hover:bg-neutral-300'}`}
                      >
                        <Ico n="close" className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={newTab}
              disabled={!available || conn !== 'open'}
              aria-label={tr('hermes.br.new_tab')}
              title={controlling ? tr('hermes.br.new_tab') : tr('hermes.br.new_tab_take')}
              className={IBTN}
            >
              <Ico n="plus" />
            </button>
          </div>

          {/* Address bar + take-over */}
          <div className="flex items-center gap-1 border-b border-neutral-100 px-2 py-1 text-xs">
            {controlling && (
              <>
                <button type="button" className={IBTN} onClick={() => send({ t: 'nav', a: 'back' })} aria-label={tr('hermes.br.back')} title={tr('hermes.br.back')}>
                  <Ico n="back" />
                </button>
                <button type="button" className={IBTN} onClick={() => send({ t: 'nav', a: 'forward' })} aria-label={tr('hermes.br.forward')} title={tr('hermes.br.forward')}>
                  <Ico n="forward" />
                </button>
                <button type="button" className={IBTN} onClick={() => send({ t: 'nav', a: 'reload' })} aria-label={tr('hermes.br.reload')} title={tr('hermes.br.reload')}>
                  <Ico n="reload" />
                </button>
              </>
            )}
            {controlling && editingUrl ? (
              <form onSubmit={go} className="flex min-w-0 flex-1 gap-1">
                <label htmlFor="hb-url" className="sr-only">
                  {tr('hermes.br.address')}
                </label>
                <input
                  id="hb-url"
                  className="input !min-h-8 !py-0 !text-xs"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder={tr('hermes.br.address_ph')}
                  autoFocus
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button type="submit" className="btn-outline btn-sm">
                  {tr('hermes.br.go')}
                </button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setEditingUrl(false)}>
                  {tr('hermes.br.cancel')}
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="min-h-8 min-w-0 flex-1 truncate rounded-lg bg-neutral-100 px-2.5 text-left font-mono text-neutral-600 transition-colors hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600"
                title={page.url}
                onClick={openUrlBar}
              >
                {page.title ? <span className="font-sans font-semibold text-ink-950">{page.title} · </span> : null}
                {page.url === 'about:blank' ? tr('hermes.br.blank_hint') : page.url || '—'}
              </button>
            )}
            {!(controlling && editingUrl) &&
              (controlling ? (
                <button type="button" className="btn-primary btn-sm shrink-0" onClick={release} title={tr('hermes.br.release_title')}>
                  {tr('hermes.br.release')}
                  <span className="hidden sm:inline">{tr('hermes.br.to_hermes')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-dark btn-sm inline-flex shrink-0 items-center gap-1"
                  onClick={take}
                  disabled={!available || conn !== 'open'}
                  title={holder && !holder.you ? tr('hermes.br.held_by', { name: holder.username }) : tr('hermes.br.take_title')}
                >
                  <Ico n="hand" className="h-4 w-4" />
                  {tr('hermes.br.take')}
                </button>
              ))}
          </div>
        </>
      )}

      {/* View toolbar: size mode, zoom, expand */}
      <div className="flex items-center gap-2 overflow-x-auto border-b border-neutral-200 px-2 py-1 [scrollbar-width:none]" role="toolbar" aria-label={tr('hermes.br.view_toolbar')}>
        <div className="flex shrink-0 rounded-xl bg-neutral-100 p-0.5" role="radiogroup" aria-label={tr('hermes.br.size_group')}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => changeMode(m)}
              title={tr(MODE_TIP[m])}
              aria-label={`${tr(MODE_LABEL[m])}. ${tr(MODE_TIP[m])}`}
              className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 ${
                mode === m ? 'bg-white text-ink-950 shadow-sm' : 'text-neutral-500 hover:text-ink-950'
              } ${m === 'portrait' || m === 'landscape' ? '' : ''}`}
            >
              <Ico n={MODE_ICON[m]} className="h-4 w-4" />
              <span className={m === 'portrait' || m === 'landscape' ? 'hidden md:inline' : mode === m ? '' : 'hidden sm:inline'}>{tr(MODE_LABEL[m])}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center" role="group" aria-label="Zoom">
          <button type="button" className={IBTN} onClick={() => zoomTo(cview.z / 1.4)} disabled={!zoomed} aria-label={tr('hermes.br.zoom_out')} title={tr('hermes.br.zoom_out_tip')}>
            <Ico n="minus" />
          </button>
          <button
            type="button"
            className={`${IBTN} w-12 tabular-nums`}
            onClick={zoomFit}
            aria-label={tr('hermes.br.fit')}
            title={tr('hermes.br.fit_tip')}
          >
            {zoomed ? `${Math.round(cview.z * 100)}%` : tr('hermes.br.fit_short')}
          </button>
          <button type="button" className={IBTN} onClick={() => zoomTo(cview.z * 1.4)} disabled={cview.z >= 5} aria-label={tr('hermes.br.zoom_in')} title={tr('hermes.br.zoom_in_tip')}>
            <Ico n="plus" />
          </button>
          <button type="button" className={IBTN} onClick={zoomActual} aria-label={tr('hermes.br.actual')} title={tr('hermes.br.actual_tip')}>
            <Ico n="actual" />
          </button>
          {zoomed && controlling && (
            <button
              type="button"
              className={IBTN}
              aria-pressed={panMode}
              onClick={() => setPanMode((p) => !p)}
              title={tr('hermes.br.pan_tip')}
              aria-label={tr('hermes.br.pan')}
            >
              <Ico n="move" />
            </button>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {infoText && (
            <span
              className="hidden max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-md bg-neutral-100 px-2 py-1 text-[11px] font-medium tabular-nums text-neutral-600 sm:inline-flex"
              title={infoTip}
            >
              <Ico n="info" className="h-3 w-3" />
              {infoText}
            </span>
          )}
          {controlling && (
            <button type="button" className={`${IBTN} lg:hidden`} onClick={() => kbRef.current?.focus()} aria-label={tr('hermes.br.kb')} title={tr('hermes.br.kb_tip')}>
              <Ico n="keyboard" />
            </button>
          )}
          {expanded && (
            <button type="button" className={IBTN} onClick={() => setBarsHidden((b) => !b)} aria-pressed={barsHidden} aria-label={tr('hermes.br.hide_bar')} title={tr('hermes.br.hide_bar_tip')}>
              <Ico n="chevup" />
            </button>
          )}
          <button
            type="button"
            className={IBTN}
            onClick={expanded ? closeExpanded : openExpanded}
            disabled={!available}
            aria-label={expanded ? tr('hermes.br.close_big') : tr('hermes.br.expand')}
            title={expanded ? tr('hermes.br.close_big_tip') : tr('hermes.br.expand_tip')}
          >
            <Ico n={expanded ? 'shrink' : 'expand'} />
          </button>
        </div>
      </div>

      {/* Control banner */}
      {controlling ? (
        <div className="flex flex-wrap items-center gap-2 bg-brand-600 px-3 py-1 text-xs font-semibold text-white" role="status">
          <span>{tr('hermes.br.you_control')}</span>
          <span className="hidden font-normal opacity-90 sm:inline">{tr('hermes.br.no_pause')}</span>
        </div>
      ) : holder ? (
        <div className="bg-ink-950 px-3 py-1 text-xs text-white" role="status">
          {tr('hermes.br.held_other', { name: holder.username })}
        </div>
      ) : null}

      {/* Screen */}
      <div
        ref={boxRef}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-neutral-900 ${controlling ? 'ring-4 ring-brand-600 ring-inset' : ''}`}
      >
        <canvas
          ref={canvasRef}
          tabIndex={controlling ? 0 : -1}
          aria-label={controlling ? tr('hermes.br.canvas_ctl') : tr('hermes.br.canvas_view')}
          role="img"
          className={`absolute top-0 left-0 touch-none bg-white outline-none ${hasFrame ? '' : 'invisible'} ${
            panMode || !controlling ? (zoomed ? 'cursor-grab' : 'cursor-default') : 'cursor-default'
          }`}
          style={{
            width: fit.w,
            height: fit.h,
            transformOrigin: '0 0',
            transform: `translate3d(${cview.tx}px, ${cview.ty}px, 0) scale(${cview.z})`,
            willChange: 'transform',
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={endGesture}
          onContextMenu={(e) => controlling && e.preventDefault()}
          onKeyDown={(e) => onKey(e, 'down')}
          onKeyUp={(e) => onKey(e, 'up')}
          onPaste={onPaste}
        />
        {tiny && (
          <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-xl bg-ink-950/90 px-3 py-2 text-xs text-white shadow-lg backdrop-blur-sm" role="note">
            <span className="min-w-0 flex-1">
              {tr('hermes.br.tiny_a', { pct: Math.round(shown * 100) })} <strong>{tr('hermes.br.mode.auto')}</strong> {tr('hermes.br.tiny_b')} <strong>{tr('hermes.br.expand_short')}</strong> {tr('hermes.br.tiny_c')}
            </span>
            <button type="button" className="shrink-0 rounded-lg bg-white/15 px-2 py-1 font-semibold hover:bg-white/25" onClick={() => changeMode('auto')}>
              {tr('hermes.br.mode.auto')}
            </button>
            <button type="button" className="shrink-0 rounded-lg bg-white/15 px-2 py-1 font-semibold hover:bg-white/25" onClick={openExpanded}>
              {tr('hermes.br.expand_short')}
            </button>
            <button type="button" className="shrink-0 rounded-lg p-1 hover:bg-white/20" onClick={() => setHintOff(true)} aria-label={tr('hermes.br.close_hint')} title={tr('hermes.br.close_hint')}>
              <Ico n="close" className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {barsHidden && expanded && (
          <div className="absolute top-2 right-2 flex items-center gap-1 rounded-xl bg-ink-950/80 p-1 text-white backdrop-blur-sm">
            <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white" onClick={() => setBarsHidden(false)} aria-label={tr('hermes.br.show_bar')} title={tr('hermes.br.show_bar')}>
              <Ico n="chevup" className="h-[18px] w-[18px] rotate-180" />
            </button>
            <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white" onClick={closeExpanded} aria-label={tr('hermes.br.close_big')} title={tr('hermes.br.close_esc')}>
              <Ico n="close" className="h-[18px] w-[18px]" />
            </button>
          </div>
        )}
        {statusText && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-neutral-300">
            <span>{statusText}</span>
            {available === false && (
              <span className="max-w-xs text-xs text-neutral-500">
                {tr('hermes.br.empty_hint1')} {tr('hermes.br.empty_hint2')}
              </span>
            )}
          </div>
        )}
        {notice && (
          <div className="absolute top-2 left-1/2 max-w-[90%] -translate-x-1/2 rounded-lg bg-ink-950/90 px-3 py-1.5 text-center text-xs text-white" role="alert">
            {notice}
          </div>
        )}
        <input
          ref={kbRef}
          aria-label={tr('hermes.br.type_to')}
          className="absolute -left-[9999px] h-px w-px opacity-0"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          onInput={onKbInput}
          onKeyDown={onKbKeyDown}
        />
      </div>
    </div>
  );

  if (!expanded) return content;
  return (
    <>
      <div className="flex h-full items-center justify-center bg-neutral-900 p-6 text-center text-xs text-neutral-400">
        {tr('hermes.br.big_shown')}
        <button type="button" className="ml-2 underline" onClick={closeExpanded}>
          {tr('hermes.br.back_to_panel')}
        </button>
      </div>
      {createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr('hermes.br.big_dialog')}
          className="fixed inset-0 z-[300] h-[100dvh] bg-white pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
        >
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}

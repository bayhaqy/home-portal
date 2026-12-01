'use client';

// Compact "Layar PC" viewer for the Hermes side panel. Speaks the same
// protocol as the full Remote Desktop page (/ws/desktop, server/desktop.js):
//   binary  [u8 2][u32 seq][u16 count][u16 curX][u16 curY][u8 flags] + tiles,
//           each frame acknowledged with {t:'ack', seq} (flow control)
//   JSON    hello | info | status | notice | viewonly | error | pong
// Starts view-only (?vo=1). "Ambil alih" flips the server session to control
// ({t:'viewonly', on:false}); "Kembalikan" flips it back. The socket is only
// open while `active` is true, so the 2-viewer slot is freed when hidden.
import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeTile, isScreenInfo, parseFrame, type ScreenInfo } from '../remote/desktop/protocol';
import { codeToVk } from '../remote/desktop/keymap';

type Status = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'busy' | 'failed';

export interface ScreenState {
  status: Status;
  controlling: boolean;
}

const NO_RETRY = new Set([4001, 4003, 4009, 4010]);

export default function ScreenPanel({
  active,
  onState,
  onRequestConnect,
  onDisconnect,
  reasonText,
}: {
  /** Connect while true; disconnect (free the slot) when false. */
  active: boolean;
  onState?: (s: ScreenState) => void;
  /** Ask the parent to set `active` (user pressed "Hubungkan"). */
  onRequestConnect?: () => void;
  /** User pressed "Putuskan". */
  onDisconnect?: () => void;
  /** Why the panel shows the PC screen (e.g. Hermes uses computer_use). */
  reasonText?: string;
}) {
  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const kbRef = useRef<HTMLInputElement | null>(null);
  const infoRef = useRef<ScreenInfo | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const controlRef = useRef(false);
  const keysDown = useRef<Set<number>>(new Set());
  const touchRef = useRef<{ x: number; y: number; ly: number; moved: boolean } | null>(null);
  const moveRaf = useRef<number | null>(null);
  const pendingMove = useRef<{ x: number; y: number } | null>(null);

  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [controlling, setControlling] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [elevMode, setElevMode] = useState<boolean | null>(null); // helper via elevated broker

  const send = useCallback((o: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o));
  }, []);

  const showToast = (t: string) => {
    setToast(t);
    setTimeout(() => setToast((cur) => (cur === t ? null : cur)), 4000);
  };

  useEffect(() => {
    onState?.({ status, controlling });
  }, [status, controlling, onState]);

  // ---- fit canvas into the box (contain)
  const fit = useCallback(() => {
    const box = boxRef.current;
    const inf = infoRef.current;
    if (!box || !inf) return;
    const s = Math.min(box.clientWidth / inf.sw, box.clientHeight / inf.sh);
    if (!Number.isFinite(s) || s <= 0) return;
    setSize({ w: Math.floor(inf.sw * s), h: Math.floor(inf.sh * s) });
  }, []);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(box);
    return () => ro.disconnect();
  }, [fit]);

  // ---- connection lifecycle
  useEffect(() => {
    if (!active) return; // state was reset by the previous run's cleanup
    let stopped = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;

    const handleInfo = (inf: ScreenInfo) => {
      const c = canvasRef.current;
      if (c && (c.width !== inf.sw || c.height !== inf.sh)) {
        c.width = inf.sw;
        c.height = inf.sh;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#0a0a0a';
          ctx.fillRect(0, 0, inf.sw, inf.sh);
        }
      }
      infoRef.current = inf;
      fit();
    };

    const handleFrame = async (ws: WebSocket, buf: ArrayBuffer) => {
      const f = parseFrame(buf);
      if (!f) return;
      try {
        const ctx = canvasRef.current?.getContext('2d');
        const imgs = await Promise.all(f.tiles.map((t) => decodeTile(t.data).catch(() => null)));
        if (ctx) {
          f.tiles.forEach((t, i) => {
            const img = imgs[i];
            if (img) ctx.drawImage(img, t.x, t.y, t.w, t.h);
          });
        }
        for (const img of imgs) if (img && img.close) img.close();
      } finally {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ack', seq: f.seq }));
      }
      attempt = 0;
      setHasFrame(true);
      const inf = infoRef.current;
      setCursor(f.cursor && inf ? { x: f.cursor.x / inf.sw, y: f.cursor.y / inf.sh } : null);
    };

    const connect = () => {
      if (stopped) return;
      setStatus(attempt ? 'reconnecting' : 'connecting');
      setMessage(null);
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      // "hemat" = 50% scale, 10 fps: plenty for a side panel, light on the 8 GB laptop.
      const vo = controlRef.current ? 0 : 1;
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${proto}://${window.location.host}/ws/desktop?q=hemat&vo=${vo}&px=1000`);
      } catch {
        setStatus('failed');
        setMessage('Browser tidak bisa membuka koneksi WebSocket.');
        return;
      }
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      let fatal: string | null = null;
      let busy = false;
      ws.onopen = () => {
        setStatus('connected');
        ping = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ping', ts: performance.now() }));
        }, 25_000);
      };
      ws.onmessage = (ev: MessageEvent) => {
        if (ev.data instanceof ArrayBuffer) {
          const buf = ev.data;
          chainRef.current = chainRef.current.then(() => handleFrame(ws, buf)).catch(() => undefined);
          return;
        }
        if (typeof ev.data !== 'string') return;
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        switch (m.t) {
          case 'hello': {
            const ctl = m.viewOnly !== true;
            controlRef.current = ctl;
            setControlling(ctl);
            break;
          }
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
              chainRef.current = chainRef.current.then(() => handleInfo(inf));
            }
            break;
          case 'viewonly': {
            const ctl = m.on !== true;
            controlRef.current = ctl;
            setControlling(ctl);
            if (!ctl) {
              keysDown.current.clear();
            }
            break;
          }
          case 'status':
            if (m.state === 'blocked') showToast('Layar terkunci/UAC — tampilan PC diblokir Windows.');
            break;
          case 'notice':
            if (typeof m.message === 'string') showToast(m.message);
            break;
          case 'error':
            if (typeof m.message === 'string') fatal = m.message;
            if (m.code === 'busy') busy = true;
            break;
          default:
        }
      };
      ws.onclose = (ev: CloseEvent) => {
        if (ping) clearInterval(ping);
        ping = null;
        if (wsRef.current === ws) wsRef.current = null;
        keysDown.current.clear();
        setHasFrame(false);
        if (stopped) return;
        if (busy || ev.code === 4009) {
          setStatus('busy');
          setMessage(fatal ?? 'Layar PC sedang dipakai penonton lain.');
          return;
        }
        if (NO_RETRY.has(ev.code)) {
          setStatus('failed');
          setMessage(fatal ?? 'Koneksi ditolak server.');
          return;
        }
        attempt += 1;
        if (attempt > 6) {
          setStatus('failed');
          setMessage('Tidak bisa tersambung ke layar PC.');
          return;
        }
        setStatus('reconnecting');
        retry = setTimeout(connect, Math.min(15_000, 1000 * 2 ** (attempt - 1)));
      };
    };
    connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (ping) clearInterval(ping);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'releaseall' }));
          ws.close(1000, 'panel hidden');
        } catch {
          /* ignore */
        }
      }
      controlRef.current = false;
      setControlling(false);
      setHasFrame(false);
      setStatus('idle');
    };
  }, [active, retryNonce, fit]);

  // ---- control
  const take = () => {
    send({ t: 'viewonly', on: false });
    send({ t: 'quality', preset: 'seimbang', px: 1600 });
    setTimeout(() => canvasRef.current?.focus(), 50);
  };
  const giveBack = () => {
    send({ t: 'releaseall' });
    send({ t: 'viewonly', on: true });
    send({ t: 'quality', preset: 'hemat', px: 1000 });
  };

  // ---- input (only while controlling)
  const norm = (clientX: number, clientY: number) => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (clientY - r.top) / r.height)),
    };
  };
  const flushMove = () => {
    if (moveRaf.current !== null) cancelAnimationFrame(moveRaf.current);
    moveRaf.current = null;
    const p = pendingMove.current;
    pendingMove.current = null;
    if (p) send({ t: 'mm', x: p.x, y: p.y });
  };
  const btn = (b: number) => (b === 1 ? 1 : b === 2 ? 2 : 0);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    e.preventDefault();
    canvasRef.current?.focus();
    const p = norm(e.clientX, e.clientY);
    if (!p) return;
    if (e.pointerType === 'touch') {
      touchRef.current = { x: e.clientX, y: e.clientY, ly: e.clientY, moved: false };
      return;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    pendingMove.current = p;
    flushMove();
    send({ t: 'md', b: btn(e.button) });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    if (e.pointerType === 'touch') {
      const t = touchRef.current;
      if (!t) return;
      if (!t.moved && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) t.moved = true;
      if (t.moved) {
        const dy = e.clientY - t.ly;
        t.ly = e.clientY;
        const n = Math.round(dy * 4);
        if (n) send({ t: 'wh', dy: Math.max(-2400, Math.min(2400, n)), dx: 0 });
      }
      return;
    }
    const p = norm(e.clientX, e.clientY);
    if (!p) return;
    pendingMove.current = p;
    if (moveRaf.current === null) moveRaf.current = requestAnimationFrame(flushMove);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    e.preventDefault();
    if (e.pointerType === 'touch') {
      const t = touchRef.current;
      touchRef.current = null;
      const p = norm(e.clientX, e.clientY);
      if (t && !t.moved && p) {
        pendingMove.current = p;
        flushMove();
        send({ t: 'md', b: 0 });
        send({ t: 'mu', b: 0 });
      }
      return;
    }
    flushMove();
    send({ t: 'mu', b: btn(e.button) });
  };

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      if (!controlRef.current) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      const dy = Math.round(-e.deltaY * unit * 1.2);
      const dx = Math.round(e.deltaX * unit * 1.2);
      if (dy || dx) send({ t: 'wh', dy: Math.max(-2400, Math.min(2400, dy)), dx: Math.max(-2400, Math.min(2400, dx)) });
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [send]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!controlling || e.nativeEvent.isComposing) return;
    // Let the browser paste so onPaste receives the text.
    if ((e.ctrlKey || e.metaKey) && (e.key === 'v' || e.key === 'V')) return;
    const vk = codeToVk(e.code);
    e.preventDefault();
    e.stopPropagation();
    if (vk !== null) {
      keysDown.current.add(vk);
      send({ t: 'kd', vk });
    } else if (e.key.length === 1) {
      send({ t: 'text', s: e.key });
    }
  };
  const onKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!controlling) return;
    const vk = codeToVk(e.code);
    e.preventDefault();
    if (vk !== null && keysDown.current.has(vk)) {
      keysDown.current.delete(vk);
      send({ t: 'ku', vk });
    }
  };
  const onBlur = () => {
    if (keysDown.current.size) {
      keysDown.current.clear();
      send({ t: 'releaseall' });
    }
  };
  const onPaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (!controlling) return;
    const text = e.clipboardData.getData('text/plain');
    if (text) {
      e.preventDefault();
      for (let i = 0; i < text.length && i < 8000; i += 2000) send({ t: 'text', s: text.slice(i, i + 2000) });
    }
  };
  const onKbInput = (e: React.FormEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (el.value) send({ t: 'text', s: el.value.slice(0, 2000) });
    el.value = '';
  };
  const onKbKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const map: Record<string, number> = { Backspace: 0x08, Enter: 0x0d, Tab: 0x09, Escape: 0x1b, Delete: 0x2e, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28 };
    const vk = map[e.key];
    if (vk) {
      e.preventDefault();
      send({ t: 'combo', keys: [vk] });
    }
  };

  // ---------------------------------------------------------------- render
  const overlay = (() => {
    if (!active) {
      return (
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-10 w-10 text-neutral-500" aria-hidden="true">
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M8 20h8M12 16v4" />
          </svg>
          <p className="text-sm text-neutral-200">Layar PC tidak ditampilkan.</p>
          <p className="text-xs text-neutral-400">
            Akan tersambung otomatis saat Hermes mengendalikan layar (computer use), atau sambungkan sekarang. Mode awal hanya lihat.
          </p>
          <button type="button" className="btn-primary btn-sm" onClick={onRequestConnect}>
            Hubungkan
          </button>
        </div>
      );
    }
    if (status === 'busy') {
      return (
        <div className="flex max-w-xs flex-col items-center gap-3 text-center" role="alert">
          <p className="text-sm font-semibold text-white">Layar PC sedang sibuk</p>
          <p className="text-xs text-neutral-300">{message ?? 'Maksimal 2 penonton sekaligus.'} Tutup Remote Desktop di tab/perangkat lain lalu coba lagi.</p>
          <button type="button" className="btn-primary btn-sm" onClick={() => setRetryNonce((n) => n + 1)}>
            Coba lagi
          </button>
        </div>
      );
    }
    if (status === 'failed') {
      return (
        <div className="flex max-w-xs flex-col items-center gap-3 text-center" role="alert">
          <p className="text-sm text-neutral-200">{message ?? 'Koneksi gagal.'}</p>
          <button type="button" className="btn-primary btn-sm" onClick={() => setRetryNonce((n) => n + 1)}>
            Coba lagi
          </button>
        </div>
      );
    }
    if (!hasFrame) {
      return (
        <div className="flex items-center gap-2 text-sm text-neutral-300">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-500 border-t-white" aria-hidden="true" />
          {status === 'reconnecting' ? 'Menyambung ulang…' : 'Menyambungkan ke layar PC…'}
        </div>
      );
    }
    return null;
  })();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-2">
        <span
          className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
            status === 'connected' ? (controlling ? 'bg-brand-600' : 'bg-emerald-500') : status === 'busy' || status === 'failed' ? 'bg-amber-500' : 'bg-neutral-300'
          }`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate text-xs text-neutral-600">
          {reasonText || (active ? (controlling ? 'Kontrol penuh' : 'Hanya lihat') : 'Tidak tersambung')}
        </span>
        {active && status === 'connected' && elevMode !== null && (
          <span
            className={elevMode ? 'badge-amber' : 'badge-gray'}
            title={elevMode ? 'Helper berjalan sebagai administrator: jendela admin juga bisa dikendalikan' : 'Helper non-admin: jendela Administrator tidak bisa dikendalikan'}
          >
            {elevMode ? 'Mode admin' : 'Mode standar'}
          </span>
        )}
        {active && status === 'connected' && (
          controlling ? (
            <button type="button" className="btn-primary btn-sm" onClick={giveBack}>
              Kembalikan
            </button>
          ) : (
            <button type="button" className="btn-dark btn-sm" onClick={take}>
              Ambil alih
            </button>
          )
        )}
        {active && (
          <button type="button" className="btn-ghost btn-sm" onClick={onDisconnect} aria-label="Putuskan layar PC" title="Putuskan (bebaskan slot penonton)">
            Putuskan
          </button>
        )}
      </div>

      {controlling && (
        <div className="flex flex-wrap items-center gap-2 bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white" role="status">
          <span>Anda mengendalikan PC.</span>
          <span className="font-normal opacity-90">Klik/ketik dikirim ke laptop. Hermes mungkin tetap bertindak.</span>
          <button type="button" className="ml-auto rounded-md bg-white/15 px-2 py-0.5 hover:bg-white/25 lg:hidden" onClick={() => kbRef.current?.focus()}>
            Keyboard
          </button>
        </div>
      )}

      <div ref={boxRef} className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-neutral-900 ${controlling ? 'ring-4 ring-brand-600 ring-inset' : ''}`}>
        <div className="relative" style={size ? { width: size.w, height: size.h } : { width: 0, height: 0 }}>
          <canvas
            ref={canvasRef}
            tabIndex={controlling ? 0 : -1}
            role="img"
            aria-label={controlling ? 'Layar PC — Anda mengendalikan' : 'Layar PC (hanya lihat)'}
            className={`block h-full w-full outline-none ${hasFrame && active ? '' : 'invisible'} ${controlling ? 'cursor-none touch-none' : 'cursor-default'}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              touchRef.current = null;
            }}
            onContextMenu={(e) => controlling && e.preventDefault()}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={onBlur}
            onPaste={onPaste}
          />
          {cursor && hasFrame && active && (
            <span
              className="pointer-events-none absolute h-3 w-3 -translate-x-0.5 -translate-y-0.5 rounded-full border-2 border-white bg-brand-600 shadow"
              style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
              aria-hidden="true"
            />
          )}
        </div>
        {overlay && <div className="absolute inset-0 flex items-center justify-center p-6">{overlay}</div>}
        {toast && (
          <div className="absolute top-2 left-1/2 max-w-[90%] -translate-x-1/2 rounded-lg bg-ink-950/90 px-3 py-1.5 text-xs text-white" role="status">
            {toast}
          </div>
        )}
        <input
          ref={kbRef}
          aria-label="Ketik ke PC"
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
}

'use client';
import { IconChevronLeft, IconChevronRight } from '@/components/ui';

// Full-screen image viewer: zoom (wheel / buttons / pinch / double-click), pan
// (drag), arrow-key + swipe navigation between the images of one message,
// Esc to close, "Unduh" + "Buka". A <GalleryProvider> around a message lets
// each image register itself; without a provider a single-image viewer is used.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ht } from './i18n-helper';

export interface GalleryItem {
  src: string;
  download: string;
  alt: string;
  name: string;
}

interface Entry extends GalleryItem {
  id: string;
  el: HTMLElement | null;
}

interface Ctx {
  register: (e: Entry) => () => void;
  open: (id: string) => void;
}

const GalleryCtx = createContext<Ctx | null>(null);

export function GalleryProvider({ children }: { children: ReactNode }) {
  const entries = useRef(new Map<string, Entry>());
  const [view, setView] = useState<{ items: GalleryItem[]; index: number } | null>(null);
  const register = useCallback((e: Entry) => {
    entries.current.set(e.id, e);
    return () => {
      entries.current.delete(e.id);
    };
  }, []);
  const open = useCallback((id: string) => {
    // Order by position in the document, not by registration order.
    const list = [...entries.current.values()].sort((a, b) => {
      if (!a.el || !b.el) return 0;
      return a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
    const index = Math.max(0, list.findIndex((x) => x.id === id));
    setView({ items: list.map(({ src, download, alt, name }) => ({ src, download, alt, name })), index });
  }, []);
  const ctx = useMemo(() => ({ register, open }), [register, open]);
  return (
    <GalleryCtx.Provider value={ctx}>
      {children}
      {view && <Lightbox items={view.items} start={view.index} onClose={() => setView(null)} />}
    </GalleryCtx.Provider>
  );
}

/**
 * Hook for an image: returns `open()` (gallery-aware) and a `node` the caller
 * must render (only non-null for a stand-alone image outside a GalleryProvider).
 */
export function useLightbox(item: GalleryItem, elRef: React.RefObject<HTMLElement | null>): { open: () => void; node: ReactNode } {
  const ctx = useContext(GalleryCtx);
  const id = useId();
  const [solo, setSolo] = useState(false);
  const { src, download, alt, name } = item;
  useEffect(() => {
    if (!ctx) return;
    return ctx.register({ id, el: elRef.current, src, download, alt, name });
  }, [ctx, id, elRef, src, download, alt, name]);
  const open = useCallback(() => (ctx ? ctx.open(id) : setSolo(true)), [ctx, id]);
  const node = !ctx && solo ? <Lightbox items={[{ src, download, alt, name }]} start={0} onClose={() => setSolo(false)} /> : null;
  return { open, node };
}

function Lightbox({ items, start, onClose }: { items: GalleryItem[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(Math.min(start, items.length - 1));
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ sx: 0, sy: 0, px: 0, py: 0, dist: 0, s0: 1, moved: false });
  const item = items[i] ?? items[0];
  const many = items.length > 1;

  const reset = useCallback(() => {
    setScale(1);
    setPos({ x: 0, y: 0 });
  }, []);
  const go = useCallback(
    (d: number) => {
      setI((c) => (c + d + items.length) % items.length);
      reset();
    },
    [items.length, reset],
  );
  const zoom = useCallback((f: number) => {
    setScale((s) => {
      const n = Math.min(8, Math.max(1, +(s * f).toFixed(3)));
      if (n === 1) setPos({ x: 0, y: 0 });
      return n;
    });
  }, []);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && many) go(-1);
      else if (e.key === 'ArrowRight' && many) go(1);
      else if (e.key === '+' || e.key === '=') zoom(1.25);
      else if (e.key === '-') zoom(0.8);
      else if (e.key === '0') reset();
      else if (e.key === 'Tab') {
        // keep focus inside the dialog
        const els = document.querySelectorAll<HTMLElement>('[data-lightbox] button, [data-lightbox] a[href]');
        if (!els.length) return;
        const first = els[0] as HTMLElement;
        const last = els[els.length - 1] as HTMLElement;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [onClose, go, zoom, reset, many]);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    g.sx = e.clientX;
    g.sy = e.clientY;
    g.px = pos.x;
    g.py = pos.y;
    g.moved = false;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      g.dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      g.s0 = scale;
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      setScale(Math.min(8, Math.max(1, g.s0 * (d / g.dist))));
      g.moved = true;
      return;
    }
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) g.moved = true;
    if (scale > 1) setPos({ x: g.px + dx, y: g.py + dy });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const had = pointers.current.delete(e.pointerId);
    setDragging(false);
    const g = gesture.current;
    if (!had || pointers.current.size > 0) return;
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (scale <= 1.02 && many && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1); // swipe
    else if (scale <= 1.02 && Math.abs(dy) > 120 && Math.abs(dy) > Math.abs(dx) * 1.5) onClose(); // swipe down/up closes
  };

  if (typeof document === 'undefined' || !item) return null;
  return createPortal(
    <div
      data-lightbox
      role="dialog"
      aria-modal="true"
      aria-label={ht('hermes.lb.view', { name: item.name })}
      className="fixed inset-0 z-[100] flex flex-col bg-black/90 text-white"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 truncate font-medium" title={item.name}>
          {item.name}
          {many && <span className="ml-2 text-xs text-neutral-300">{i + 1} / {items.length}</span>}
        </span>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button type="button" className="btn-outline btn-sm !bg-white/10 !text-white" onClick={() => zoom(0.8)} aria-label={ht('hermes.lb.zoom_out')}>
            −
          </button>
          <button type="button" className="btn-outline btn-sm !bg-white/10 !text-white" onClick={() => zoom(1.25)} aria-label={ht('hermes.lb.zoom_in')}>
            +
          </button>
          <button type="button" className="btn-outline btn-sm !bg-white/10 !text-white" onClick={reset} aria-label={ht('hermes.lb.reset')}>
            1:1
          </button>
          {!item.src.startsWith('data:') && (
            <a href={item.src} target="_blank" rel="noopener noreferrer" className="btn-outline btn-sm !bg-white/10 !text-white">
              {ht('hermes.lb.open')}
            </a>
          )}
          <a href={item.download} download={item.name} className="btn-outline btn-sm !bg-white/10 !text-white">
            {ht('hermes.lb.dl')}
          </a>
          <button ref={closeRef} type="button" className="btn-outline btn-sm !bg-white/10 !text-white" onClick={onClose} aria-label={ht('hermes.lb.close_esc')}>
            {ht('hermes.lb.close')}
          </button>
        </div>
      </div>
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        style={{ touchAction: 'none', cursor: scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={(e) => zoom(e.deltaY < 0 ? 1.15 : 0.87)}
        onDoubleClick={() => (scale > 1 ? reset() : setScale(2.5))}
        onClick={(e) => {
          if (e.target === e.currentTarget && !gesture.current.moved) onClose();
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.src}
          alt={item.alt}
          draggable={false}
          className="max-h-full max-w-full select-none object-contain"
          style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})`, transition: dragging ? 'none' : 'transform 0.12s ease-out' }}
        />
        {many && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                go(-1);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute top-1/2 left-2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-xl hover:bg-black/80"
              aria-label={ht('hermes.lb.prev')}
            >
              <IconChevronLeft size={22} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                go(1);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute top-1/2 right-2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-xl hover:bg-black/80"
              aria-label={ht('hermes.lb.next')}
            >
              <IconChevronRight size={22} />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

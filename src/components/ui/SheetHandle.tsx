'use client';

import { useRef } from 'react';

/**
 * Drag handle for a hand-rolled bottom sheet (phones). Dragging down moves the nearest `[data-sheet-root]`
 * and closes it past a threshold. Hidden from lg up (docked layout).
 */
export function SheetHandle({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    const root = ref.current?.closest<HTMLElement>('[data-sheet-root]');
    if (!root) return;
    const y0 = e.clientY;
    let dy = 0;
    root.style.transition = 'none';
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      root.style.transform = `translateY(${dy}px)`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      root.style.transition = '';
      root.style.transform = '';
      if (dy > 100) onClose();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <div ref={ref} className="flex h-5 shrink-0 cursor-grab touch-none items-center justify-center lg:hidden" onPointerDown={start} aria-hidden="true">
      <span className="h-1 w-9 rounded-full bg-line-strong" />
    </div>
  );
}

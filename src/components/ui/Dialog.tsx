'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { cn } from './cn';
import { IconButton } from './Button';
import { IconX } from './icons';

export interface DialogProps {
  open?: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  /** `sheet` (default) = centered dialog on desktop, bottom sheet with drag handle on phones. */
  variant?: 'sheet' | 'center';
  size?: 'md' | 'lg' | 'palette';
  /** Hide the header (palette). A visually hidden title is still required via `ariaLabel`. */
  bare?: boolean;
  ariaLabel?: string;
  /** Block backdrop/Esc closing while busy. */
  dismissable?: boolean;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Modal built on the native <dialog>: top layer, inert background, focus trap and Esc come from the browser;
 * backdrop click closes; on phones it becomes a bottom sheet that can be dragged down to dismiss.
 */
export function Dialog({ open = true, onClose, title, description, variant = 'sheet', size = 'md', bare, ariaLabel, dismissable = true, footer, children, className }: DialogProps) {
  const t = useT();
  const ref = useRef<HTMLDialogElement | null>(null);
  const closeRef = useRef(onClose);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  closeRef.current = onClose;
  const okRef = useRef(dismissable);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  okRef.current = dismissable;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onCancel = (e: Event) => {
      e.preventDefault(); // we decide (busy forms must not lose state)
      if (okRef.current) closeRef.current();
    };
    const onNativeClose = () => {
      // closed by other means (form method=dialog); keep React state in sync
      if (open) closeRef.current();
    };
    d.addEventListener('cancel', onCancel);
    d.addEventListener('close', onNativeClose);
    return () => {
      d.removeEventListener('cancel', onCancel);
      d.removeEventListener('close', onNativeClose);
    };
  }, [open]);

  // Drag-to-dismiss from the handle (touch/pen/mouse). Only active in bottom-sheet layout.
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = ref.current;
    if (!d || !dismissable) return;
    const y0 = e.clientY;
    let dy = 0;
    d.dataset.dragging = 'true';
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      d.style.setProperty('--drag-y', `${dy}px`);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      delete d.dataset.dragging;
      d.style.removeProperty('--drag-y');
      if (dy > 90) closeRef.current();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <dialog
      ref={ref}
      className={cn('ui-dialog', className)}
      data-sheet={variant === 'sheet' ? 'true' : undefined}
      data-size={size === 'md' ? undefined : size}
      aria-label={bare ? ariaLabel : undefined}
      aria-labelledby={!bare && title ? 'ui-dialog-title' : undefined}
      onMouseDown={(e) => {
        // light dismiss: only when the press starts on the backdrop (the dialog element itself)
        if (e.target === e.currentTarget && dismissable) onClose();
      }}
    >
      <div className="flex max-h-[inherit] min-h-0 flex-col">
        {variant === 'sheet' && !bare && (
          <div className="flex h-5 shrink-0 cursor-grab touch-none items-center justify-center sm:hidden" onPointerDown={startDrag} aria-hidden="true">
            <span className="h-1 w-9 rounded-full bg-line-strong" />
          </div>
        )}
        {!bare && (title || description) && (
          <header className="flex shrink-0 items-start gap-3 px-5 pt-3 pb-3 sm:pt-5">
            <div className="min-w-0 flex-1">
              {title && (
                <h2 id="ui-dialog-title" className="text-base font-semibold tracking-tight text-fg">
                  {title}
                </h2>
              )}
              {description && <p className="mt-1 text-sm text-pretty text-fg-muted">{description}</p>}
            </div>
            <IconButton aria-label={t('misc.close')} icon={<IconX />} size="sm" onClick={onClose} disabled={!dismissable} tooltip={false} className="-mt-1 -mr-2" />
          </header>
        )}
        <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', !bare && 'px-5 pb-5')}>{children}</div>
        {footer && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-sunken px-5 py-3">{footer}</footer>}
      </div>
    </dialog>
  );
}

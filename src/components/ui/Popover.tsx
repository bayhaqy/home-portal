'use client';

import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { IconCheck } from './icons';

export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

export interface TriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  'aria-haspopup': 'menu' | 'listbox' | 'dialog';
  'aria-expanded': boolean;
  'aria-controls': string;
}

/**
 * Popover on the native Popover API (top layer, light dismiss, Esc, no z-index wars). Position is computed
 * from the trigger (with flip when there is no room) so it works in every engine, with or without CSS anchor positioning.
 */
export function Popover({
  trigger,
  children,
  placement = 'bottom-start',
  role = 'menu',
  label,
  className,
  onOpenChange,
  matchWidth,
}: {
  trigger: (p: TriggerProps, open: boolean) => ReactNode;
  children: (api: { close: () => void }) => ReactNode;
  placement?: PopoverPlacement;
  role?: 'menu' | 'listbox' | 'dialog';
  label?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  matchWidth?: boolean;
}) {
  const id = useId();
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  const place = useCallback(() => {
    const b = btn.current;
    const p = pop.current;
    if (!b || !p) return;
    const r = b.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = p.offsetWidth;
    const h = p.offsetHeight;
    const wantTop = placement.startsWith('top');
    const roomBelow = vh - r.bottom - 8;
    const roomAbove = r.top - 8;
    const top = wantTop ? roomAbove >= Math.min(h, 200) || roomAbove > roomBelow : !(roomBelow >= Math.min(h, 200) || roomBelow > roomAbove);
    const end = placement.endsWith('end');
    let left = end ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, vw - w - 8));
    const y = top ? Math.max(8, r.top - h - 6) : Math.min(r.bottom + 6, vh - h - 8);
    p.style.left = `${left}px`;
    p.style.top = `${y}px`;
    p.style.setProperty('--pop-shift', top ? '4px' : '-4px');
    p.style.setProperty('--pop-origin', `${top ? 'bottom' : 'top'} ${end ? 'right' : 'left'}`);
    if (matchWidth) p.style.minWidth = `${r.width}px`;
  }, [placement, matchWidth]);

  useEffect(() => {
    const p = pop.current;
    if (!p) return;
    const onToggle = (e: Event) => {
      const o = (e as ToggleEvent).newState === 'open';
      setOpen(o);
      onOpenChange?.(o);
      if (o) {
        place();
        requestAnimationFrame(() => {
          place();
          const first = p.querySelector<HTMLElement>('[role=menuitem],[role=menuitemradio],[role=option][aria-selected=true],[role=option],input,button');
          first?.focus();
        });
      }
    };
    p.addEventListener('toggle', onToggle);
    return () => p.removeEventListener('toggle', onToggle);
  }, [place, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const re = () => place();
    window.addEventListener('resize', re);
    window.addEventListener('scroll', re, true);
    return () => {
      window.removeEventListener('resize', re);
      window.removeEventListener('scroll', re, true);
    };
  }, [open, place]);

  const close = useCallback(() => {
    pop.current?.hidePopover?.();
    btn.current?.focus();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (role === 'dialog') return;
    const items = [...(pop.current?.querySelectorAll<HTMLElement>('[role=menuitem],[role=menuitemradio],[role=option]') ?? [])];
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? items.length - 1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
  };

  return (
    <>
      {trigger(
        {
          ref: btn,
          onClick: () => (open ? pop.current?.hidePopover?.() : pop.current?.showPopover?.()),
          'aria-haspopup': role,
          'aria-expanded': open,
          'aria-controls': id,
        },
        open,
      )}
      <div id={id} ref={pop} popover="auto" role={role} aria-label={label} className={cn('ui-pop', className)} onKeyDown={onKeyDown}>
        {/* eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
        {children({ close })}
      </div>
    </>
  );
}

export function MenuItem({
  icon,
  children,
  hint,
  shortcut,
  danger,
  checked,
  radio,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: ReactNode; hint?: ReactNode; shortcut?: ReactNode; danger?: boolean; checked?: boolean; radio?: boolean }) {
  return (
    <button
      type="button"
      role={radio ? 'menuitemradio' : 'menuitem'}
      aria-checked={radio ? !!checked : undefined}
      className={cn(
        'flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none [@media(pointer:coarse)]:min-h-11',
        'hover:bg-hover focus-visible:bg-hover',
        danger ? 'text-brand-700 hover:bg-brand-50 focus-visible:bg-brand-50' : 'text-fg',
        className,
      )}
      {...rest}
    >
      {icon && <span className="flex size-4 shrink-0 items-center justify-center text-fg-muted">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {hint && <span className="block text-xs text-fg-subtle">{hint}</span>}
      </span>
      {shortcut}
      {radio && checked && <IconCheck size={15} className="shrink-0 text-accent" />}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-line" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{children}</div>;
}

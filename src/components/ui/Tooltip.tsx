'use client';

import type { ReactNode } from 'react';
import { cn } from './cn';
import { Kbd } from './Badge';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

const POS: Record<TooltipPlacement, string> = {
  top: 'bottom-full left-1/2 mb-1.5 -translate-x-1/2',
  bottom: 'top-full left-1/2 mt-1.5 -translate-x-1/2',
  left: 'right-full top-1/2 mr-1.5 -translate-y-1/2',
  right: 'left-full top-1/2 ml-1.5 -translate-y-1/2',
};

/**
 * CSS-only tooltip: shown on hover (fine pointers only, after a short delay) and on keyboard focus.
 * The trigger keeps its own aria-label; the tooltip is decorative (aria-hidden) to avoid double announcements.
 * Note: clipped by overflow-hidden ancestors — use `placement` to point away from the clipping edge.
 */
export function Tooltip({ label, placement = 'top', shortcut, children, className }: { label: string; placement?: TooltipPlacement; shortcut?: string; children: ReactNode; className?: string }) {
  return (
    <span className={cn('group/tip relative inline-flex', className)}>
      {children}
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute z-[70] flex items-center gap-1.5 rounded-md bg-ink-950 px-2 py-1 text-xs font-medium whitespace-nowrap text-white opacity-0 shadow-pop transition-opacity duration-100',
          'group-focus-within/tip:opacity-100 [@media(hover:hover)]:group-hover/tip:opacity-100 [@media(hover:hover)]:group-hover/tip:delay-500',
          POS[placement],
        )}
      >
        {label}
        {shortcut && shortcut.split(' ').map((k, i) => <Kbd key={i} tone="dark">{k}</Kbd>)}
      </span>
    </span>
  );
}

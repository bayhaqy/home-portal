'use client';

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { IconLoader } from './icons';
import { Tooltip, type TooltipPlacement } from './Tooltip';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark';
export type ButtonSize = 'sm' | 'md' | 'lg';

// Heights: 32 / 36 / 40 on desktop; every size reaches a 44px hit area on touch (coarse pointers).
const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 px-2.5 text-[13px] [@media(pointer:coarse)]:h-11',
  md: 'h-9 gap-2 px-3.5 text-sm [@media(pointer:coarse)]:h-11',
  lg: 'h-10 gap-2 px-4 text-sm [@media(pointer:coarse)]:h-11',
};
const ICON_SIZE: Record<ButtonSize, string> = {
  sm: 'size-8 [@media(pointer:coarse)]:size-11',
  md: 'size-9 [@media(pointer:coarse)]:size-11',
  lg: 'size-10 [@media(pointer:coarse)]:size-11',
};
const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-white hover:bg-brand-700 active:bg-brand-800 shadow-[inset_0_1px_0_rgb(255_255_255/0.14)]',
  dark: 'bg-fg text-surface hover:bg-ink-800 shadow-[inset_0_1px_0_rgb(255_255_255/0.1)]',
  secondary: 'border border-line-strong bg-surface text-fg hover:bg-hover active:bg-press',
  ghost: 'text-fg-muted hover:bg-hover hover:text-fg active:bg-press aria-pressed:bg-hover aria-pressed:text-fg',
  danger: 'border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 active:bg-brand-200',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
}

const base =
  'ui-press inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-ctl font-medium disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress';

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, leading, trailing, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={cn(base, SIZE[size], VARIANT[variant], className)} {...rest}>
      {loading ? <IconLoader size={16} className="ui-spin" /> : leading}
      {children}
      {trailing}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, 'leading' | 'trailing' | 'children' | 'aria-label'> {
  /** Required: icon-only buttons need an accessible name (also shown as tooltip). */
  'aria-label': string;
  icon: ReactNode;
  tooltip?: string | false;
  tooltipPlacement?: TooltipPlacement;
  /** Keyboard hint shown in the tooltip, e.g. "Ctrl K". */
  shortcut?: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, variant = 'ghost', size = 'md', loading, className, tooltip, tooltipPlacement = 'bottom', shortcut, disabled, type = 'button', ...rest },
  ref,
) {
  const label = rest['aria-label'];
  const btn = (
    <button ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={cn(base, ICON_SIZE[size], VARIANT[variant], className)} {...rest}>
      {loading ? <IconLoader size={16} className="ui-spin" /> : icon}
    </button>
  );
  if (tooltip === false) return btn;
  return (
    <Tooltip label={tooltip ?? label} placement={tooltipPlacement} shortcut={shortcut}>
      {btn}
    </Tooltip>
  );
});

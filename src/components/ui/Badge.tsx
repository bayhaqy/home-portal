import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'info' | 'dark';

const TONE: Record<Tone, string> = {
  neutral: 'bg-hover text-fg-muted',
  accent: 'bg-accent-soft text-brand-700',
  ok: 'bg-emerald-50 text-emerald-800',
  warn: 'bg-amber-50 text-amber-900',
  info: 'bg-sky-50 text-sky-800',
  dark: 'bg-fg text-surface',
};
const DOT: Record<Tone, string> = {
  neutral: 'bg-neutral-400',
  accent: 'bg-accent',
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  info: 'bg-sky-500',
  dark: 'bg-brand-500',
};

/** Status dot; `live` adds a pulse ring (respects reduced motion). */
export function Dot({ tone = 'neutral', live, className }: { tone?: Tone; live?: boolean; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', DOT[tone], live && 'ui-live', className)} />;
}

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  dot?: boolean;
  live?: boolean;
  icon?: ReactNode;
}

/** Compact status label. Use sparingly: one badge per row at most. */
export function Badge({ tone = 'neutral', dot, live, icon, className, children, ...rest }: BadgeProps) {
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] leading-none font-medium whitespace-nowrap', TONE[tone], className)} {...rest}>
      {dot && <Dot tone={tone} live={live} />}
      {icon}
      {children}
    </span>
  );
}

/** Interactive/quiet chip for filter or status strips. Renders a button when onClick is set. */
export function Chip({
  tone = 'neutral',
  dot,
  live,
  icon,
  onClick,
  title,
  className,
  children,
  pressed,
}: {
  tone?: Tone;
  dot?: boolean;
  live?: boolean;
  icon?: ReactNode;
  onClick?: () => void;
  title?: string;
  className?: string;
  children: ReactNode;
  pressed?: boolean;
}) {
  const cls = cn(
    'ui-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap [@media(pointer:coarse)]:h-9',
    tone === 'accent' ? 'border-transparent bg-accent text-white' : tone === 'dark' ? 'border-transparent bg-fg text-surface' : 'border-line bg-surface text-fg-muted',
    onClick && (tone === 'neutral' ? 'hover:bg-hover hover:text-fg' : 'hover:opacity-90'),
    pressed && 'bg-hover text-fg',
    className,
  );
  const inner = (
    <>
      {dot && <Dot tone={tone === 'accent' || tone === 'dark' ? 'accent' : 'ok'} live={live} className={tone === 'accent' ? 'bg-white' : undefined} />}
      {icon}
      {children}
    </>
  );
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} title={title} aria-pressed={pressed}>
      {inner}
    </button>
  ) : (
    <span className={cls} title={title}>
      {inner}
    </span>
  );
}

export function Kbd({ children, tone = 'light', className }: { children: ReactNode; tone?: 'light' | 'dark'; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border px-1 font-sans text-[10.5px] leading-none font-medium',
        tone === 'dark' ? 'border-white/25 bg-white/10 text-white/80' : 'border-line-strong bg-sunken text-fg-muted',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

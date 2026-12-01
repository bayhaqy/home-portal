'use client';

import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes, type KeyboardEvent } from 'react';
import { cn } from './cn';
import { Dot, type Tone } from './Badge';

// ------------------------------------------------------------------ roving keyboard helper
function rove(e: KeyboardEvent<HTMLElement>, selector: string, orientation: 'horizontal' | 'vertical' = 'horizontal') {
  const next = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  const prev = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  if (![next, prev, 'Home', 'End'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)].filter((el) => !el.hasAttribute('disabled'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const n = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === next ? 1 : -1) + items.length) % items.length;
  items[n]?.focus();
  items[n]?.click();
}

// ------------------------------------------------------------------ SegmentedControl
export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  tone?: Tone;
  title?: string;
}

/** Radio-group style switcher (2-4 mutually exclusive views). */
export function SegmentedControl<T extends string>({ value, onChange, options, label, size = 'md', className }: { value: T; onChange: (v: T) => void; options: SegmentOption<T>[]; label: string; size?: 'sm' | 'md'; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={(e) => rove(e, '[role=radio]')} className={cn('inline-flex rounded-lg bg-hover p-0.5', className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              'ui-press inline-flex items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap',
              size === 'sm' ? 'h-7 [@media(pointer:coarse)]:h-10' : 'h-8 [@media(pointer:coarse)]:h-11',
              on ? 'bg-surface text-fg shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.06)]' : 'text-fg-muted hover:text-fg',
            )}
          >
            {o.tone && <Dot tone={o.tone} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Tabs (underline-free, quiet; hairline + accent marker)
export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
}

export function Tabs<T extends string>({ tabs, value, onChange, label, idPrefix = 'tab', className, onKeyboardActivate }: { tabs: TabItem<T>[]; value: T; onChange: (v: T) => void; label: string; idPrefix?: string; className?: string; onKeyboardActivate?: () => void }) {
  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => {
        rove(e, '[role=tab]');
        onKeyboardActivate?.();
      }}
      className={cn('hide-scrollbar flex items-stretch gap-0.5 overflow-x-auto scroll-smooth [scroll-snap-type:x_proximity]', className)}
    >
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${idPrefix}-${t.id}`}
            aria-selected={on}
            aria-controls={`panel-${t.id}`}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            ref={(el) => {
              if (el && on) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            }}
            className={cn(
              'ui-press relative inline-flex h-10 shrink-0 [scroll-snap-align:start] items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap [@media(pointer:coarse)]:h-11',
              on ? 'text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
              "after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent after:transition-transform after:duration-200 after:content-[''] after:[transition-timing-function:var(--ease-out)]",
              on ? 'after:scale-x-100' : 'after:scale-x-0',
            )}
          >
            {t.icon}
            {t.label}
            {t.badge}
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Switch
export function Switch({ checked, onChange, label, description, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean; id?: string }) {
  const uid = useId();
  const sid = id ?? uid;
  return (
    <div className="flex items-start gap-3">
      <button
        id={sid}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? `${sid}-d` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'ui-press relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full disabled:opacity-50 [@media(pointer:coarse)]:h-6 [@media(pointer:coarse)]:w-11',
          checked ? 'bg-accent' : 'bg-line-strong',
        )}
      >
        <span aria-hidden="true" className={cn('inline-block size-4 rounded-full bg-white shadow transition-transform duration-200 [transition-timing-function:var(--ease-spring)] [@media(pointer:coarse)]:size-5', checked ? 'translate-x-[18px] [@media(pointer:coarse)]:translate-x-[22px]' : 'translate-x-0.5')} />
      </button>
      <label htmlFor={sid} className="min-w-0 flex-1 cursor-pointer text-sm text-fg">
        {label}
        {description && (
          <span id={`${sid}-d`} className="mt-0.5 block text-xs text-pretty text-fg-muted">
            {description}
          </span>
        )}
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ Input / Textarea
const field =
  'block w-full rounded-ctl border border-line-strong bg-surface text-fg placeholder:text-fg-subtle transition-[border-color,box-shadow] duration-150 focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_18%,transparent)] focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-sunken disabled:opacity-60 aria-[invalid=true]:border-accent';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { leading?: ReactNode; inputSize?: 'sm' | 'md' }>(function Input({ className, leading, inputSize = 'md', ...rest }, ref) {
  const h = inputSize === 'sm' ? 'h-8 text-[13px]' : 'h-9 text-sm';
  const input = <input ref={ref} className={cn(field, h, 'px-3 text-base sm:text-sm [@media(pointer:coarse)]:h-11', !!leading && 'pl-9', className)} {...rest} />;
  if (!leading) return input;
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-subtle">{leading}</span>
      {input}
    </div>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn(field, 'min-h-20 resize-y px-3 py-2 text-base sm:text-sm', className)} {...rest} />;
});

export function Field({ label, hint, error, htmlFor, children }: { label: string; hint?: ReactNode; error?: string | null; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[13px] font-medium text-fg">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-brand-700">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-pretty text-fg-muted">{hint}</p>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Skeleton / EmptyState
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('ui-skel h-4 w-full', className)} />;
}

export function EmptyState({ icon, title, children, action, className }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto flex max-w-xs flex-col items-center px-4 py-10 text-center', className)}>
      {icon && <div className="mb-3 flex size-10 items-center justify-center rounded-full border border-line bg-sunken text-fg-muted">{icon}</div>}
      <h3 className="text-sm font-semibold text-fg text-balance">{title}</h3>
      {children && <p className="mt-1 text-[13px] leading-relaxed text-pretty text-fg-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

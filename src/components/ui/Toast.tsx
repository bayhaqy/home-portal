'use client';

import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { cn } from './cn';
import { IconAlert, IconCheckCircle, IconInfo, IconX } from './icons';

export type ToastTone = 'ok' | 'error' | 'info';
export interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  body?: string;
  action?: { label: string; onClick: () => void };
}

let seq = 0;
let items: ToastItem[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Imperative toast API usable from any client code: toast.ok('Tersalin'), toast.error(...). */
export const toast = {
  show(t: Omit<ToastItem, 'id'>, ms = 4200): number {
    const id = ++seq;
    items = [...items.slice(-3), { ...t, id }];
    emit();
    if (ms > 0) setTimeout(() => toast.dismiss(id), ms);
    return id;
  },
  ok: (title: string, body?: string) => toast.show({ tone: 'ok', title, body }),
  error: (title: string, body?: string) => toast.show({ tone: 'error', title, body }, 7000),
  info: (title: string, body?: string) => toast.show({ tone: 'info', title, body }),
  dismiss(id: number) {
    items = items.filter((x) => x.id !== id);
    emit();
  },
};

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const snapshot = () => items;
const server: ToastItem[] = [];

const ICON: Record<ToastTone, ReactNode> = {
  ok: <IconCheckCircle size={18} className="text-emerald-600" />,
  error: <IconAlert size={18} className="text-accent" />,
  info: <IconInfo size={18} className="text-fg-muted" />,
};

/** Mount once near the app root. Bottom-center on phones (above the composer), bottom-right on desktop. */
export function Toaster() {
  const tr = useT();
  const list = useSyncExternalStore(subscribe, snapshot, () => server);
  useEffect(() => () => void 0, []);
  if (!list.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-[max(5rem,env(safe-area-inset-bottom))] z-[80] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:items-end" role="region" aria-label="Notifikasi">
      {list.map((t) => (
        <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} className={cn('ui-toast pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl bg-surface py-2.5 pr-1.5 pl-3 shadow-pop')}>
          <span className="mt-0.5 shrink-0">{ICON[t.tone]}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">{t.title}</p>
            {t.body && <p className="mt-0.5 text-xs text-pretty text-fg-muted">{t.body}</p>}
            {t.action && (
              <button type="button" className="mt-1 text-xs font-semibold text-accent hover:underline" onClick={() => { t.action?.onClick(); toast.dismiss(t.id); }}>
                {t.action.label}
              </button>
            )}
          </div>
          <button type="button" aria-label={tr('misc.close_notice')} onClick={() => toast.dismiss(t.id)} className="ui-press flex size-8 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg [@media(pointer:coarse)]:size-11">
            <IconX size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}

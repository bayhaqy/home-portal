'use client';

import { IconAlert, IconBell, IconCheckCircle, IconX, cn } from '@/components/ui';
import { dismissToast, openSessionEvent, useHermesToasts } from './useHermesFeed';
import { ht } from './i18n-helper';

const ICON: Record<string, React.ReactNode> = {
  done: <IconCheckCircle size={18} className="text-emerald-600" />,
  failed: <IconAlert size={18} className="text-accent" />,
  approval: <IconBell size={18} className="text-amber-600" />,
  input: <IconBell size={18} className="text-amber-600" />,
};

/** Mount once (HermesClient). In-app toasts for runs finishing / needing attention in other sessions. */
export default function HermesToasts() {
  const toasts = useHermesToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-3 bottom-24 left-3 z-[60] flex flex-col items-end gap-2 sm:bottom-4" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cn('ui-toast pointer-events-auto flex w-full max-w-sm items-stretch rounded-xl bg-surface shadow-pop')}>
          <button
            type="button"
            className="flex min-h-11 min-w-0 flex-1 items-start gap-2.5 rounded-l-xl py-2.5 pr-2 pl-3 text-left hover:bg-hover"
            onClick={() => {
              openSessionEvent(t.sessionId);
              dismissToast(t.id);
            }}
          >
            <span className="mt-0.5 shrink-0">{ICON[t.kind] ?? <IconBell size={18} />}</span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-fg">{t.title}</span>
              <span className="block truncate text-xs text-fg-muted">{t.body}</span>
            </span>
          </button>
          <button type="button" className="ui-press flex w-11 shrink-0 items-center justify-center rounded-r-xl text-fg-subtle hover:bg-hover hover:text-fg" aria-label={ht('hermes.ht.close')} onClick={() => dismissToast(t.id)}>
            <IconX size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}

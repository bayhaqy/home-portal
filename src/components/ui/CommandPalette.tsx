'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/lib/i18n/client';
import { cn } from './cn';
import { Dialog } from './Dialog';
import { Kbd } from './Badge';
import { IconSearch } from './icons';

export interface Command {
  id: string;
  label: string;
  group: string;
  icon?: ReactNode;
  /** e.g. "Ctrl Shift O" — rendered as keycaps */
  shortcut?: string;
  keywords?: string;
  hint?: string;
  run: () => void;
}

function score(c: Command, q: string): number {
  if (!q) return 1;
  const hay = `${c.label} ${c.group} ${c.keywords ?? ''}`.toLowerCase();
  const needle = q.toLowerCase().trim();
  if (hay.includes(needle)) return 100 - hay.indexOf(needle) * 0.1 + (c.label.toLowerCase().startsWith(needle) ? 20 : 0);
  // subsequence fallback
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i++;
  return i === needle.length ? 10 : 0;
}

export function CommandPalette({ open, onClose, commands, placeholder }: { open: boolean; onClose: () => void; commands: Command[]; placeholder?: string }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      setQ('');
      setIdx(0);
    }
  }, [open]);

  const results = useMemo(() => {
    const scored = commands.map((c) => ({ c, s: score(c, q) })).filter((x) => x.s > 0);
    if (q) scored.sort((a, b) => b.s - a.s);
    return scored.map((x) => x.c);
  }, [commands, q]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
  useEffect(() => setIdx(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${idx}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [idx]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    // let the dialog return focus first, then act
    setTimeout(c.run, 0);
  };

  let lastGroup = '';
  return (
    <Dialog open={open} onClose={onClose} bare size="palette" ariaLabel="Palet perintah" variant="sheet">
      <div className="flex items-center gap-2.5 border-b border-line px-4">
        <IconSearch size={17} className="shrink-0 text-fg-subtle" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label="Cari perintah"
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdk-list"
          aria-activedescendant={results[idx] ? `cmdk-${results[idx].id}` : undefined}
          className="h-12 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-subtle sm:text-sm"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIdx((i) => Math.min(results.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              run(results[idx]);
            }
          }}
        />
        <Kbd>Esc</Kbd>
      </div>
      <ul id="cmdk-list" ref={listRef} role="listbox" aria-label="Perintah" className="max-h-[min(50dvh,24rem)] overflow-y-auto p-1.5 scroll-thin">
        {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-fg-muted">{t('misc.cmd_empty')}</li>}
        {results.map((c, i) => {
          const header = c.group !== lastGroup ? c.group : null;
          // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
          lastGroup = c.group;
          return (
            <li key={c.id} role="presentation">
              {header && !q && <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{header}</div>}
              <button
                type="button"
                role="option"
                id={`cmdk-${c.id}`}
                data-i={i}
                aria-selected={i === idx}
                tabIndex={-1}
                onMouseMove={() => setIdx(i)}
                onClick={() => run(c)}
                className={cn('flex min-h-10 w-full items-center gap-3 rounded-lg px-2.5 text-left text-sm [@media(pointer:coarse)]:min-h-12', i === idx ? 'bg-hover' : '')}
              >
                <span className="flex size-5 shrink-0 items-center justify-center text-fg-muted">{c.icon}</span>
                <span className="min-w-0 flex-1 truncate text-fg">{c.label}</span>
                {c.hint && <span className="hidden truncate text-xs text-fg-subtle sm:block">{c.hint}</span>}
                {c.shortcut && (
                  <span className="hidden shrink-0 gap-1 sm:flex">
                    {c.shortcut.split(' ').map((k, j) => (
                      <Kbd key={j}>{k}</Kbd>
                    ))}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="hidden items-center gap-3 border-t border-line bg-sunken px-4 py-2 text-xs text-fg-subtle sm:flex">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('misc.cmd_select')}</span>
        <span className="flex items-center gap-1"><Kbd>Enter</Kbd> {t('misc.cmd_run')}</span>
      </div>
    </Dialog>
  );
}

'use client';

import { Button, Dialog, IconButton, IconChevronDown, IconChevronUp, SegmentedControl } from '@/components/ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';

/** Per-device layout preferences for the Trading page (kept in this browser only). */
export const SECTIONS: { id: string; label: MessageKey }[] = [
  { id: 'kpi', label: 'trprefs.sec.kpi' },
  { id: 'charts', label: 'trprefs.sec.charts' },
  { id: 'info', label: 'trprefs.sec.info' },
  { id: 'positions', label: 'trprefs.sec.positions' },
  { id: 'decisions', label: 'trprefs.sec.decisions' },
  { id: 'scanner', label: 'trprefs.sec.scanner' },
  { id: 'trades', label: 'trprefs.sec.trades' },
  { id: 'logic', label: 'trprefs.sec.logic' },
];

interface Prefs {
  hidden: string[];
  order: string[];
  refreshSec: number; // 0 = manual only
  compact: boolean;
  privacy: boolean;
}
const DEFAULTS: Prefs = { hidden: [], order: SECTIONS.map((s) => s.id), refreshSec: 30, compact: false, privacy: false };
const KEY = 'trading-prefs-v1';

interface Ctx {
  prefs: Prefs;
  set: (p: Partial<Prefs>) => void;
}
const PrefsCtx = createContext<Ctx>({ prefs: DEFAULTS, set: () => undefined });
export const usePrefs = () => useContext(PrefsCtx);

function clean(raw: unknown): Prefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Prefs>;
  const ids = SECTIONS.map((s) => s.id);
  const order = [...(Array.isArray(r.order) ? r.order.filter((x) => ids.includes(x)) : []), ...ids].filter((x, i, a) => a.indexOf(x) === i);
  return {
    hidden: Array.isArray(r.hidden) ? r.hidden.filter((x) => ids.includes(x)) : [],
    order,
    refreshSec: [0, 10, 30, 60, 120].includes(Number(r.refreshSec)) ? Number(r.refreshSec) : 30,
    compact: r.compact === true,
    privacy: r.privacy === true,
  };
}

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  useEffect(() => {
    try {
      const v = localStorage.getItem(KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      if (v) setPrefs(clean(JSON.parse(v)));
    } catch {
      /* storage unavailable: defaults */
    }
  }, []);
  const set = useCallback((p: Partial<Prefs>) => {
    setPrefs((cur) => {
      const next = clean({ ...cur, ...p });
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* optional */
      }
      return next;
    });
  }, []);
  const value = useMemo(() => ({ prefs, set }), [prefs, set]);
  const cls = ['mx-auto flex max-w-6xl flex-col', prefs.compact ? 'gap-3 [&_.card]:!p-3' : 'gap-6', prefs.privacy ? '[&_.text-2xl]:blur-[6px] [&_td]:blur-[5px] [&_.text-2xl:hover]:blur-none [&_td:hover]:blur-none' : ''].join(' ');
  return (
    <PrefsCtx.Provider value={value}>
      <div className={cls}>{children}</div>
    </PrefsCtx.Provider>
  );
}

/** A movable / hideable block of the page. */
export function Slot({ id, children }: { id: string; children: React.ReactNode }) {
  const { prefs } = usePrefs();
  if (prefs.hidden.includes(id)) return null;
  const order = prefs.order.indexOf(id);
  return <div style={{ order: order < 0 ? 99 : order + 1 }}>{children}</div>;
}

export function CustomizeButton() {
  const t = useT();
  const { prefs, set } = usePrefs();
  const [open, setOpen] = useState(false);
  const move = (id: string, d: -1 | 1) => {
    const o = [...prefs.order];
    const i = o.indexOf(id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    set({ order: o });
  };
  const toggle = (id: string) => set({ hidden: prefs.hidden.includes(id) ? prefs.hidden.filter((x) => x !== id) : [...prefs.hidden, id] });
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-outline btn-sm">
        {t('trprefs.customize')}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('trprefs.title')}
        description={t('trprefs.desc')}
        footer={
          <>
            <Button variant="secondary" onClick={() => set({ hidden: DEFAULTS.hidden, order: DEFAULTS.order, refreshSec: DEFAULTS.refreshSec, compact: false, privacy: false })}>
              {t('trprefs.reset')}
            </Button>
            <Button onClick={() => setOpen(false)}>{t('trprefs.done')}</Button>
          </>
        }
      >
        <div className="space-y-4 text-sm">
          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('trprefs.sections')}</div>
            <ul className="space-y-1">
              {prefs.order.map((id, i) => {
                const s = SECTIONS.find((x) => x.id === id);
                if (!s) return null;
                return (
                  <li key={id} className="flex items-center gap-2 rounded-lg border border-line px-2 py-1">
                    <label className="flex min-w-0 flex-1 items-center gap-2">
                      <input type="checkbox" checked={!prefs.hidden.includes(id)} onChange={() => toggle(id)} />
                      <span className="truncate">{t(s.label)}</span>
                    </label>
                    <IconButton size="sm" variant="ghost" aria-label={t('trprefs.move_up', { label: t(s.label) })} icon={<IconChevronUp size={16} />} disabled={i === 0} onClick={() => move(id, -1)} />
                    <IconButton size="sm" variant="ghost" aria-label={t('trprefs.move_down', { label: t(s.label) })} icon={<IconChevronDown size={16} />} disabled={i === prefs.order.length - 1} onClick={() => move(id, 1)} />
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t('trprefs.auto_refresh')}</span>
            <SegmentedControl size="sm" label={t('trprefs.interval')} value={String(prefs.refreshSec)} onChange={(v) => set({ refreshSec: Number(v) })} options={[{ value: '0', label: t('trprefs.manual') }, { value: '10', label: t('trprefs.s10') }, { value: '30', label: t('trprefs.s30') }, { value: '60', label: t('trprefs.m1') }, { value: '120', label: t('trprefs.m2') }]} />
          </div>
          <label className="flex items-center justify-between gap-2">
            <span>{t('trprefs.compact')}</span>
            <input type="checkbox" checked={prefs.compact} onChange={(e) => set({ compact: e.target.checked })} />
          </label>
          <label className="flex items-center justify-between gap-2">
            <span>
              {t('trprefs.privacy')} <span className="text-xs text-fg-subtle">{t('trprefs.privacy_hint')}</span>
            </span>
            <input type="checkbox" checked={prefs.privacy} onChange={(e) => set({ privacy: e.target.checked })} />
          </label>
        </div>
      </Dialog>
    </>
  );
}

'use client';
import { IconArrowRight, IconX, Switch } from '@/components/ui';

// "Pengaturan Workspace": proactive agent schedule, quiet hours, daily cap, camera alerts, categories.
import { useCallback, useEffect, useState } from 'react';
import MediaCleanupSection from './MediaCleanupSection';
import ShareSection from './ShareSection';
import { fmtClock, fmtIn, ws, type WorkspaceSettings, type WorkspaceStatus } from './workspace-api';

import { useT } from '@/lib/i18n/client';
import { ht } from './i18n-helper';

const INTERVALS = [15, 30, 60, 120, 240, 480];

function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <div className="py-3">
      <Switch checked={on} onChange={onChange} label={<span className="font-medium">{label}</span>} description={hint} />
    </div>
  );
}

/** Media-cleanup keys are saved immediately by MediaCleanupSection; never overwrite them from this form's copy. */
function withoutMedia(s: WorkspaceSettings) {
  const o: Partial<WorkspaceSettings> = { ...s };
  delete o.mediaCleanupEnabled;
  delete o.mediaRetentionDays;
  delete o.mediaMaxMb;
  return o;
}

export default function WorkspaceSettingsPanel({ status, onSaved, onRefresh }: { status: WorkspaceStatus | null; onSaved: () => void; onRefresh: () => void }) {
  const tr = useT();
  const [saved, setSaved] = useState<WorkspaceSettings | null>(null);
  const [s, setS] = useState<WorkspaceSettings | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [newCat, setNewCat] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await ws<{ settings: WorkspaceSettings }>('/settings');
      setSaved(r.settings);
      setS(r.settings);
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.ws.load_fail'));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load();
  }, [load]);

  if (!s || !saved) return <div className="p-3 text-sm text-fg-muted">{err || tr('hermes.ws.loading')}</div>;
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const set = <K extends keyof WorkspaceSettings>(k: K, v: WorkspaceSettings[K]) => setS({ ...s, [k]: v });
  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(''), 4000);
  };

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await ws<{ settings: WorkspaceSettings }>('/settings', { method: 'PUT', body: withoutMedia(s) });
      setSaved(r.settings);
      setS(r.settings);
      flash('Tersimpan');
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : tr('hermes.ws.save_fail'));
    } finally {
      setBusy(false);
    }
  };
  const wakeNow = async () => {
    setBusy(true);
    setErr('');
    try {
      await ws('/wake', { method: 'POST', body: {} });
      flash(tr('hermes.ws.woke'));
      onRefresh();
    } catch (e) {
      flash(e instanceof Error && e.message !== ht('hermes.wa.req_fail') ? e.message : tr('hermes.ws.wake_fail'));
    } finally {
      setBusy(false);
    }
  };
  const addCat = () => {
    const c = newCat.trim();
    if (!c || s.categories.some((x) => x.toLowerCase() === c.toLowerCase())) return setNewCat('');
    set('categories', [...s.categories.filter((x) => x !== 'Lainnya'), c, 'Lainnya']);
    setNewCat('');
  };

  return (
    <div className="h-full overflow-y-auto p-3 pb-24 sm:p-4">
      <section className="rounded-xl bg-ink-950 p-4 text-white">
        <h3 className="text-sm font-semibold">{tr('hermes.ws.proactive')}</h3>
        <p className="mt-1 text-xs text-neutral-300">
          {status?.proactiveEnabled
            ? status.nextWakeAt
              ? tr('hermes.ws.next', { time: fmtClock(status.nextWakeAt), rel: fmtIn(status.nextWakeAt), n: status.dayCount, cap: status.dailyCap })
              : tr('hermes.ws.active')
            : tr('hermes.ws.off')}
          {status?.quietNow ? tr('hermes.ws.quiet_now') : ''}
        </p>
        <button type="button" className="mt-3 min-h-10 rounded-xl bg-surface px-4 text-xs font-semibold text-fg hover:bg-press disabled:opacity-50" onClick={() => void wakeNow()} disabled={busy}>
          {tr('hermes.ws.check_now')}
        </button>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label={tr('hermes.ws.schedule')}>
        <Toggle on={s.proactiveEnabled} onChange={(v) => set('proactiveEnabled', v)} label={tr('hermes.ws.wake_label')} hint={tr('hermes.ws.wake_hint')} />
        <label className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm font-semibold">
          {tr('hermes.ws.every')}
          <select className="input !w-auto" value={s.intervalMin} onChange={(e) => set('intervalMin', Number(e.target.value))} disabled={!s.proactiveEnabled}>
            {[...new Set([...INTERVALS, s.intervalMin])].sort((a, b) => a - b).map((m) => (
              <option key={m} value={m}>{m >= 60 ? tr('hermes.ws.hours', { n: m / 60 }) : tr('hermes.ws.minutes', { n: m })}</option>
            ))}
          </select>
        </label>
        <label className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm font-semibold">
          <span>
            {tr('hermes.ws.cap')}
            <span className="block text-xs font-normal text-fg-muted">{tr('hermes.ws.cap_hint')}</span>
          </span>
          <input type="number" min={0} max={50} className="input !w-24 text-center" value={s.dailyCap} onChange={(e) => set('dailyCap', Math.max(0, Math.min(50, Number(e.target.value) || 0)))} />
        </label>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label={tr('hermes.ws.news')}>
        <Toggle on={s.eventAlerts} onChange={(v) => set('eventAlerts', v)} label={tr('hermes.ws.alerts_l')} hint={tr('hermes.ws.alerts_h')} />
        <Toggle on={s.briefingEnabled} onChange={(v) => set('briefingEnabled', v)} label={tr('hermes.ws.brief_l')} hint={tr('hermes.ws.brief_h')} />
        <div className="flex items-center gap-3 py-3">
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            {tr('hermes.ws.morning')}
            <input type="time" className="input mt-1" value={s.briefingMorning} disabled={!s.briefingEnabled} onChange={(e) => e.target.value && set('briefingMorning', e.target.value)} />
          </label>
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            {tr('hermes.ws.evening')}
            <input type="time" className="input mt-1" value={s.briefingEvening} disabled={!s.briefingEnabled} onChange={(e) => e.target.value && set('briefingEvening', e.target.value)} />
          </label>
        </div>
        <Toggle on={s.pushEnabled} onChange={(v) => set('pushEnabled', v)} label={tr('hermes.ws.push_l')} hint={tr('hermes.ws.push_h')} />
        <Toggle on={s.pushPreview} onChange={(v) => set('pushPreview', v)} label={tr('hermes.ws.prev_l')} hint={tr('hermes.ws.prev_h')} />
        <div className="py-3">
          <button type="button" className="min-h-10 rounded-xl border border-line px-4 text-xs font-semibold hover:bg-hover disabled:opacity-50" disabled={busy} onClick={() => void ws<{ sent: number }>('/push/test', { method: 'POST', body: {} }).then((r) => flash(r.sent ? tr('hermes.ws.test_sent') : tr('hermes.ws.test_none'))).catch(() => flash(tr('hermes.ws.test_fail')))}>
            {tr('hermes.ws.test_btn')}
          </button>
        </div>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label={tr('hermes.ws.quiet')}>
        <Toggle on={s.quietEnabled} onChange={(v) => set('quietEnabled', v)} label={tr('hermes.ws.quiet')} hint={tr('hermes.ws.quiet_h')} />
        <div className="flex items-center gap-3 py-3">
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            {tr('hermes.ws.start')}
            <input type="time" className="input mt-1" value={s.quietStart} disabled={!s.quietEnabled} onChange={(e) => e.target.value && set('quietStart', e.target.value)} />
          </label>
          <IconArrowRight size={16} className="mt-5 text-fg-subtle" />
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            {tr('hermes.ws.end')}
            <input type="time" className="input mt-1" value={s.quietEnd} disabled={!s.quietEnabled} onChange={(e) => e.target.value && set('quietEnd', e.target.value)} />
          </label>
        </div>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label={tr('hermes.ws.cam')}>
        <Toggle on={s.cameraAlerts} onChange={(v) => set('cameraAlerts', v)} label={tr('hermes.ws.cam_l')} hint={status?.camera.available ? tr('hermes.ws.cam_h_on') : tr('hermes.ws.cam_h_off')} />
        <Toggle on={s.cameraAlertsInQuiet} onChange={(v) => set('cameraAlertsInQuiet', v)} label={tr('hermes.ws.cam_q_l')} hint={tr('hermes.ws.cam_q_h')} />
      </section>

      <section className="mt-4 rounded-xl border border-line bg-surface p-4" aria-label={tr('hermes.ws.cats')}>
        <h3 className="text-sm font-semibold">{tr('hermes.ws.cats')}</h3>
        <p className="text-xs text-fg-muted">{tr('hermes.ws.cats_h')}</p>
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {s.categories.map((c) => (
            <li key={c} className="flex items-center gap-1 rounded-full bg-hover py-1 pr-1 pl-3 text-xs font-medium">
              {c}
              {c !== 'Lainnya' ? (
                <button type="button" className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted hover:bg-press hover:text-brand-700" onClick={() => set('categories', s.categories.filter((x) => x !== c))} aria-label={tr('hermes.ws.del_cat', { c })}>
                  <IconX size={14} />
                </button>
              ) : (
                <span className="w-2" />
              )}
            </li>
          ))}
        </ul>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addCat();
          }}
        >
          <input className="input" placeholder={tr('hermes.ws.new_cat')} value={newCat} maxLength={30} onChange={(e) => setNewCat(e.target.value)} aria-label={tr('hermes.ws.new_cat')} />
          <button type="submit" className="btn-outline" disabled={!newCat.trim()}>
            {tr('hermes.ws.add')}
          </button>
        </form>
      </section>

      <MediaCleanupSection />

      <ShareSection />

      {err && <p className="mt-3 text-xs text-brand-700" role="alert">{err}</p>}
      {msg && <p className="mt-3 text-xs font-semibold text-emerald-700" role="status">{msg}</p>}
      <div className="sticky bottom-0 -mx-3 mt-4 flex items-center gap-2 border-t border-line bg-surface/95 p-3 backdrop-blur sm:-mx-4 sm:px-4">
        <button type="button" className="btn-primary min-h-11 flex-1 justify-center" onClick={() => void save()} disabled={!dirty || busy}>
          {dirty ? tr('hermes.ws.save') : tr('hermes.ws.saved')}
        </button>
        {dirty && (
          <button type="button" className="btn-ghost min-h-11" onClick={() => setS(saved)}>
            {tr('hermes.ws.revert')}
          </button>
        )}
      </div>
    </div>
  );
}

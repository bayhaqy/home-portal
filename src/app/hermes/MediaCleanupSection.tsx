'use client';

// "Pembersihan otomatis": daily deletion of old Hermes media (server/hermes-media-cleanup.js), usage,
// "Bersihkan sekarang" (dry-run count first) and the camera library's retention. Each control saves
// immediately (partial PUT), so it never depends on the parent form's Save button.
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, SegmentedControl, Switch, toast } from '@/components/ui';
import { fmtMb, deleteWarning } from './media-delete';
import { ht } from './i18n-helper';

import { fmtRel, ws, type StorageInfo, type WorkspaceSettings } from './workspace-api';

const DAYS = [7, 14, 30, 60, 90];
const SIZES = [
  { v: 0, get l() { return ht('hermes.mc.unlimited'); } },
  { v: 1024, l: '1 GB' },
  { v: 2048, l: '2 GB' },
  { v: 5120, l: '5 GB' },
  { v: 10240, l: '10 GB' },
  { v: 20480, l: '20 GB' },
];

const daysOptions = (cur: number) =>
  [...new Set([...DAYS, cur])]
    .sort((a, b) => a - b)
    .map((d) => ({ value: String(d), label: ht('hermes.mc.days', { n: d }) }));

/** One-line summary for the Galeri header. */
export function usageLine(st: StorageInfo): string {
  const total = st.hermesMediaMb + (st.camera?.mb ?? 0);
  return st.enabled ? ht('hermes.mc.usage_on', { size: fmtMb(total), days: st.retentionDays }) : ht('hermes.mc.usage_off', { size: fmtMb(total) });
}

export default function MediaCleanupSection({ onChanged }: { onChanged?: () => void }) {
  const [st, setSt] = useState<StorageInfo | null>(null);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ n: number; mb: number } | null>(null);

  const load = useCallback(async () => {
    try {
      setSt(await ws<StorageInfo>('/storage'));
      setErr(false);
    } catch {
      setErr(true);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const save = async (patch: Partial<WorkspaceSettings>) => {
    try {
      await ws('/settings', { method: 'PUT', body: patch });
      toast.ok('Tersimpan');
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(ht('hermes.mc.save_fail'), e instanceof Error ? e.message : undefined);
    }
  };
  const saveCamera = async (days: number) => {
    try {
      const res = await fetch('/api/camera/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retentionDays: days }) });
      if (!res.ok) throw new Error(ht('hermes.mc.cam_refused'));
      toast.ok(ht('hermes.mc.cam_changed'));
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(ht('hermes.mc.save_fail'), e instanceof Error ? e.message : undefined);
    }
  };
  const dry = async () => {
    setBusy(true);
    try {
      const r = await ws<{ wouldDelete?: number; wouldFreeMb?: number }>('/cleanup', { method: 'POST', body: { dryRun: true } });
      if (!r.wouldDelete) toast.info(ht('hermes.mc.nothing'), ht('hermes.mc.nothing_sub', { days: st?.retentionDays ?? 30 }));
      else setPreview({ n: r.wouldDelete, mb: r.wouldFreeMb ?? 0 });
    } catch (e) {
      toast.error(ht('hermes.mc.check_fail'), e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    setBusy(true);
    try {
      const r = await ws<{ deleted: number; freedMb: number }>('/cleanup', { method: 'POST', body: {} });
      toast.ok(ht('hermes.mc.deleted', { n: r.deleted }), ht('hermes.mc.freed', { size: fmtMb(r.freedMb) }));
      setPreview(null);
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(ht('hermes.mc.clean_fail'), e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  if (!st) return <p className="py-4 text-xs text-fg-muted">{err ? ht('hermes.mc.no_info') : ht('hermes.mc.loading')}</p>;
  const sizeOpts = SIZES.some((s) => s.v === st.maxMb) ? SIZES : [...SIZES, { v: st.maxMb, l: `${st.maxMb} MB` }];

  return (
    <section className="border-b border-line py-4" aria-labelledby="mc-h">
      <h3 id="mc-h" className="text-sm font-semibold text-fg">
        {ht('hermes.mc.auto')}
      </h3>
      <p className="tnum mt-1 text-xs text-fg-muted">
        {ht('hermes.mc.hermes_media', { size: fmtMb(st.hermesMediaMb), n: st.hermesMediaCount })}
        {st.camera ? ht('hermes.mc.cam_part', { size: fmtMb(st.camera.mb), n: st.camera.count }) : ''}
      </p>
      <div className="mt-3 space-y-3">
        <Switch checked={st.enabled} onChange={(v) => void save({ mediaCleanupEnabled: v })} label={<span className="font-medium">{ht('hermes.mc.sw_label')}</span>} description={ht('hermes.mc.sw_desc')} />
        <div className={st.enabled ? '' : 'pointer-events-none opacity-50'}>
          <div className="mb-1 text-xs font-medium text-fg-muted">{ht('hermes.mc.older')}</div>
          <div className="overflow-x-auto">
            <SegmentedControl label={ht('hermes.mc.seg_media')} value={String(st.retentionDays)} onChange={(v) => void save({ mediaRetentionDays: Number(v) })} options={daysOptions(st.retentionDays)} />
          </div>
          <label className="mt-3 flex min-h-11 items-center justify-between gap-3 text-xs font-medium text-fg-muted">
            {ht('hermes.mc.max')}
            <select className="input !w-auto" value={st.maxMb} onChange={(e) => void save({ mediaMaxMb: Number(e.target.value) })}>
              {sizeOpts.map((s) => (
                <option key={s.v} value={s.v}>
                  {s.l}
                </option>
              ))}
            </select>
          </label>
        </div>
        {st.camera && (
          <div>
            <div className="mb-1 text-xs font-medium text-fg-muted">{ht('hermes.mc.cam_keep')}</div>
            <div className="overflow-x-auto">
              <SegmentedControl label={ht('hermes.mc.seg_cam')} value={String(st.camera.retentionDays ?? 14)} onChange={(v) => void saveCamera(Number(v))} options={daysOptions(st.camera.retentionDays ?? 14)} />
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void dry()} loading={busy && !preview}>
            {ht('hermes.mc.clean_now')}
          </Button>
          <span className="text-xs text-fg-subtle">{st.lastCleanupAt ? ht('hermes.mc.last', { rel: fmtRel(st.lastCleanupAt), size: fmtMb(st.lastFreedMb) }) : ht('hermes.mc.never')}</span>
        </div>
      </div>
      <Dialog
        open={!!preview}
        onClose={() => !busy && setPreview(null)}
        dismissable={!busy}
        title={ht('hermes.mc.del_q', { n: preview?.n ?? 0 })}
        description={deleteWarning()}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPreview(null)} disabled={busy}>
              {ht('hermes.mc.cancel')}
            </Button>
            <Button variant="danger" onClick={() => void run()} loading={busy}>
              {ht('hermes.mc.del_perm')}
            </Button>
          </>
        }
      >
        <p className="tnum text-sm text-fg-muted">
          {ht('hermes.mc.about', { size: fmtMb(preview?.mb ?? 0), days: st.retentionDays, extra: st.maxMb ? ht('hermes.mc.about_extra', { size: fmtMb(st.maxMb) }) : '' })}
        </p>
      </Dialog>
    </section>
  );
}

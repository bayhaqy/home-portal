'use client';

// "Pembersihan otomatis": daily deletion of old Hermes media (server/hermes-media-cleanup.js), usage,
// "Bersihkan sekarang" (dry-run count first) and the camera library's retention. Each control saves
// immediately (partial PUT), so it never depends on the parent form's Save button.
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, SegmentedControl, Switch, toast } from '@/components/ui';
import { fmtMb } from './media-delete';
import { fmtRel, ws, type StorageInfo, type WorkspaceSettings } from './workspace-api';

const DAYS = [7, 14, 30, 60, 90];
const SIZES = [
  { v: 0, l: 'Tanpa batas' },
  { v: 1024, l: '1 GB' },
  { v: 2048, l: '2 GB' },
  { v: 5120, l: '5 GB' },
  { v: 10240, l: '10 GB' },
  { v: 20480, l: '20 GB' },
];

const daysOptions = (cur: number) =>
  [...new Set([...DAYS, cur])]
    .sort((a, b) => a - b)
    .map((d) => ({ value: String(d), label: `${d} hr` }));

/** One-line summary for the Galeri header. */
export function usageLine(st: StorageInfo): string {
  const total = st.hermesMediaMb + (st.camera?.mb ?? 0);
  return `Terpakai ${fmtMb(total)} · ${st.enabled ? `otomatis hapus > ${st.retentionDays} hari` : 'pembersihan otomatis mati'}`;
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
      toast.error('Gagal menyimpan', e instanceof Error ? e.message : undefined);
    }
  };
  const saveCamera = async (days: number) => {
    try {
      const res = await fetch('/api/camera/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retentionDays: days }) });
      if (!res.ok) throw new Error('Kamera menolak pengaturan');
      toast.ok('Masa simpan rekaman kamera diubah');
      await load();
      onChanged?.();
    } catch (e) {
      toast.error('Gagal menyimpan', e instanceof Error ? e.message : undefined);
    }
  };
  const dry = async () => {
    setBusy(true);
    try {
      const r = await ws<{ wouldDelete?: number; wouldFreeMb?: number }>('/cleanup', { method: 'POST', body: { dryRun: true } });
      if (!r.wouldDelete) toast.info('Tidak ada yang perlu dibersihkan', `Belum ada media Hermes yang lebih tua dari ${st?.retentionDays ?? 30} hari.`);
      else setPreview({ n: r.wouldDelete, mb: r.wouldFreeMb ?? 0 });
    } catch (e) {
      toast.error('Gagal memeriksa', e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    setBusy(true);
    try {
      const r = await ws<{ deleted: number; freedMb: number }>('/cleanup', { method: 'POST', body: {} });
      toast.ok(`${r.deleted} berkas dihapus`, `${fmtMb(r.freedMb)} dibebaskan di laptop server.`);
      setPreview(null);
      await load();
      onChanged?.();
    } catch (e) {
      toast.error('Gagal membersihkan', e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  if (!st) return <p className="py-4 text-xs text-fg-muted">{err ? 'Info penyimpanan belum bisa dimuat.' : 'Memuat…'}</p>;
  const sizeOpts = SIZES.some((s) => s.v === st.maxMb) ? SIZES : [...SIZES, { v: st.maxMb, l: `${st.maxMb} MB` }];

  return (
    <section className="border-b border-line py-4" aria-labelledby="mc-h">
      <h3 id="mc-h" className="text-sm font-semibold text-fg">
        Pembersihan otomatis
      </h3>
      <p className="tnum mt-1 text-xs text-fg-muted">
        Media Hermes: {fmtMb(st.hermesMediaMb)} ({st.hermesMediaCount} berkas)
        {st.camera ? ` · Kamera: ${fmtMb(st.camera.mb)} (${st.camera.count} rekaman)` : ''}
      </p>
      <div className="mt-3 space-y-3">
        <Switch checked={st.enabled} onChange={(v) => void save({ mediaCleanupEnabled: v })} label={<span className="font-medium">Hapus media lama otomatis</span>} description="Dicek tiap beberapa jam. Hanya gambar, audio, video, dan berkas hasil Hermes di folder cache-nya; berkas baru (kurang dari 10 menit) tidak disentuh." />
        <div className={st.enabled ? '' : 'pointer-events-none opacity-50'}>
          <div className="mb-1 text-xs font-medium text-fg-muted">Hapus yang lebih tua dari</div>
          <div className="overflow-x-auto">
            <SegmentedControl label="Masa simpan media Hermes" value={String(st.retentionDays)} onChange={(v) => void save({ mediaRetentionDays: Number(v) })} options={daysOptions(st.retentionDays)} />
          </div>
          <label className="mt-3 flex min-h-11 items-center justify-between gap-3 text-xs font-medium text-fg-muted">
            Batas total ukuran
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
            <div className="mb-1 text-xs font-medium text-fg-muted">Rekaman kamera disimpan selama</div>
            <div className="overflow-x-auto">
              <SegmentedControl label="Masa simpan rekaman kamera" value={String(st.camera.retentionDays ?? 14)} onChange={(v) => void saveCamera(Number(v))} options={daysOptions(st.camera.retentionDays ?? 14)} />
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void dry()} loading={busy && !preview}>
            Bersihkan sekarang
          </Button>
          <span className="text-xs text-fg-subtle">{st.lastCleanupAt ? `Terakhir ${fmtRel(st.lastCleanupAt)} · ${fmtMb(st.lastFreedMb)} dibebaskan` : 'Belum pernah berjalan'}</span>
        </div>
      </div>
      <Dialog
        open={!!preview}
        onClose={() => !busy && setPreview(null)}
        dismissable={!busy}
        title={`Hapus ${preview?.n ?? 0} berkas lama?`}
        description="Berkas dihapus dari laptop server dan tidak bisa dikembalikan."
        footer={
          <>
            <Button variant="secondary" onClick={() => setPreview(null)} disabled={busy}>
              Batal
            </Button>
            <Button variant="danger" onClick={() => void run()} loading={busy}>
              Hapus permanen
            </Button>
          </>
        }
      >
        <p className="tnum text-sm text-fg-muted">
          Sekitar {fmtMb(preview?.mb ?? 0)} akan dibebaskan (lebih tua dari {st.retentionDays} hari{st.maxMb ? `, atau melewati batas ${fmtMb(st.maxMb)}` : ''}).
        </p>
      </Dialog>
    </section>
  );
}

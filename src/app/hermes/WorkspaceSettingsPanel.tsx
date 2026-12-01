'use client';
import { IconArrowRight, IconX, Switch } from '@/components/ui';

// "Pengaturan Workspace": proactive agent schedule, quiet hours, daily cap, camera alerts, categories.
import { useCallback, useEffect, useState } from 'react';
import MediaCleanupSection from './MediaCleanupSection';
import ShareSection from './ShareSection';
import { fmtClock, fmtIn, ws, type WorkspaceSettings, type WorkspaceStatus } from './workspace-api';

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
      setErr(e instanceof Error ? e.message : 'Gagal memuat');
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load();
  }, [load]);

  if (!s || !saved) return <div className="p-3 text-sm text-fg-muted">{err || 'Memuat…'}</div>;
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
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan');
    } finally {
      setBusy(false);
    }
  };
  const wakeNow = async () => {
    setBusy(true);
    setErr('');
    try {
      await ws('/wake', { method: 'POST', body: {} });
      flash('Hermes dibangunkan — lihat di Main.');
      onRefresh();
    } catch (e) {
      flash(e instanceof Error && e.message !== 'Permintaan gagal' ? e.message : 'Belum bisa: Main sedang sibuk atau Hermes tidak terjangkau.');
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
        <h3 className="text-sm font-semibold">Hermes proaktif</h3>
        <p className="mt-1 text-xs text-neutral-300">
          {status?.proactiveEnabled
            ? status.nextWakeAt
              ? `Cek berikutnya ${fmtClock(status.nextWakeAt)} WIB (${fmtIn(status.nextWakeAt)}) · hari ini ${status.dayCount}/${status.dailyCap}`
              : 'Aktif.'
            : 'Dimatikan. Hanya peringatan kamera (jika diizinkan) yang membangunkan Hermes.'}
          {status?.quietNow ? ' · sekarang jam tenang' : ''}
        </p>
        <button type="button" className="mt-3 min-h-10 rounded-xl bg-surface px-4 text-xs font-semibold text-fg hover:bg-press disabled:opacity-50" onClick={() => void wakeNow()} disabled={busy}>
          Cek sekarang
        </button>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label="Jadwal">
        <Toggle on={s.proactiveEnabled} onChange={(v) => set('proactiveEnabled', v)} label="Bangunkan Hermes berkala" hint="Hermes melihat ringkasan goal, ide, dan kamera lalu hanya bicara bila perlu." />
        <label className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm font-semibold">
          Setiap
          <select className="input !w-auto" value={s.intervalMin} onChange={(e) => set('intervalMin', Number(e.target.value))} disabled={!s.proactiveEnabled}>
            {[...new Set([...INTERVALS, s.intervalMin])].sort((a, b) => a - b).map((m) => (
              <option key={m} value={m}>{m >= 60 ? `${m / 60} jam` : `${m} menit`}</option>
            ))}
          </select>
        </label>
        <label className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm font-semibold">
          <span>
            Batas harian
            <span className="block text-xs font-normal text-fg-muted">Maksimal bangun otomatis per hari</span>
          </span>
          <input type="number" min={0} max={50} className="input !w-24 text-center" value={s.dailyCap} onChange={(e) => set('dailyCap', Math.max(0, Math.min(50, Number(e.target.value) || 0)))} />
        </label>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label="Kabar dan notifikasi">
        <Toggle on={s.eventAlerts} onChange={(v) => set('eventAlerts', v)} label="Kabari kejadian penting" hint="Tugas panjang selesai/gagal, tugas terjadwal, disk hampir penuh, Hermes tidak terjangkau." />
        <Toggle on={s.briefingEnabled} onChange={(v) => set('briefingEnabled', v)} label="Ringkasan pagi dan malam" hint="Hermes menyapa duluan dengan rangkuman hari ini dan penutup malam." />
        <div className="flex items-center gap-3 py-3">
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            Pagi
            <input type="time" className="input mt-1" value={s.briefingMorning} disabled={!s.briefingEnabled} onChange={(e) => e.target.value && set('briefingMorning', e.target.value)} />
          </label>
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            Malam
            <input type="time" className="input mt-1" value={s.briefingEvening} disabled={!s.briefingEnabled} onChange={(e) => e.target.value && set('briefingEvening', e.target.value)} />
          </label>
        </div>
        <Toggle on={s.pushEnabled} onChange={(v) => set('pushEnabled', v)} label="Push ke perangkat" hint="Pesan Hermes, tugas selesai, dan permintaan persetujuan masuk sebagai notifikasi walau portal ditutup. Aktifkan per perangkat lewat 'Notifikasi tugas' di daftar chat." />
        <Toggle on={s.pushPreview} onChange={(v) => set('pushPreview', v)} label="Tampilkan isi pesan di notifikasi" hint="Dimatikan: notifikasi hanya bilang ada pesan baru." />
        <div className="py-3">
          <button type="button" className="min-h-10 rounded-xl border border-line px-4 text-xs font-semibold hover:bg-hover disabled:opacity-50" disabled={busy} onClick={() => void ws<{ sent: number }>('/push/test', { method: 'POST', body: {} }).then((r) => flash(r.sent ? 'Notifikasi tes dikirim' : 'Belum ada perangkat yang berlangganan push')).catch(() => flash('Gagal mengirim tes'))}>
            Kirim notifikasi tes
          </button>
        </div>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label="Jam tenang">
        <Toggle on={s.quietEnabled} onChange={(v) => set('quietEnabled', v)} label="Jam tenang" hint="Tidak ada pesan proaktif di rentang ini (zona WIB)." />
        <div className="flex items-center gap-3 py-3">
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            Mulai
            <input type="time" className="input mt-1" value={s.quietStart} disabled={!s.quietEnabled} onChange={(e) => e.target.value && set('quietStart', e.target.value)} />
          </label>
          <IconArrowRight size={16} className="mt-5 text-fg-subtle" />
          <label className="flex-1 text-xs font-semibold text-fg-muted">
            Selesai
            <input type="time" className="input mt-1" value={s.quietEnd} disabled={!s.quietEnabled} onChange={(e) => e.target.value && set('quietEnd', e.target.value)} />
          </label>
        </div>
      </section>

      <section className="mt-4 divide-y divide-line rounded-xl border border-line bg-surface px-4" aria-label="Kamera">
        <Toggle on={s.cameraAlerts} onChange={(v) => set('cameraAlerts', v)} label="Peringatan kamera ke Main" hint={status?.camera.available ? 'Gerakan terdeteksi membangunkan Hermes (jeda minimal 10 menit).' : 'Fitur Kamera belum aktif di portal ini.'} />
        <Toggle on={s.cameraAlertsInQuiet} onChange={(v) => set('cameraAlertsInQuiet', v)} label="Tetap kabari saat jam tenang" hint="Hanya untuk peringatan kamera." />
      </section>

      <section className="mt-4 rounded-xl border border-line bg-surface p-4" aria-label="Kategori">
        <h3 className="text-sm font-semibold">Kategori</h3>
        <p className="text-xs text-fg-muted">Dipakai untuk Goals dan Ide. Hermes memilihnya otomatis bila kosong.</p>
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {s.categories.map((c) => (
            <li key={c} className="flex items-center gap-1 rounded-full bg-hover py-1 pr-1 pl-3 text-xs font-medium">
              {c}
              {c !== 'Lainnya' ? (
                <button type="button" className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted hover:bg-press hover:text-brand-700" onClick={() => set('categories', s.categories.filter((x) => x !== c))} aria-label={`Hapus kategori ${c}`}>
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
          <input className="input" placeholder="Kategori baru" value={newCat} maxLength={30} onChange={(e) => setNewCat(e.target.value)} aria-label="Kategori baru" />
          <button type="submit" className="btn-outline" disabled={!newCat.trim()}>
            Tambah
          </button>
        </form>
      </section>

      <MediaCleanupSection />

      <ShareSection />

      {err && <p className="mt-3 text-xs text-brand-700" role="alert">{err}</p>}
      {msg && <p className="mt-3 text-xs font-semibold text-emerald-700" role="status">{msg}</p>}
      <div className="sticky bottom-0 -mx-3 mt-4 flex items-center gap-2 border-t border-line bg-surface/95 p-3 backdrop-blur sm:-mx-4 sm:px-4">
        <button type="button" className="btn-primary min-h-11 flex-1 justify-center" onClick={() => void save()} disabled={!dirty || busy}>
          {dirty ? 'Simpan perubahan' : 'Tersimpan'}
        </button>
        {dirty && (
          <button type="button" className="btn-ghost min-h-11" onClick={() => setS(saved)}>
            Batalkan
          </button>
        )}
      </div>
    </div>
  );
}

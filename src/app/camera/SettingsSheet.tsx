'use client';

// Bottom sheet (full dialog on desktop) with the camera settings. Applies on "Simpan".
import { useEffect, useState } from 'react';
import { api, fmtBytes, type CameraSettings, type CameraStatus } from './client';
import { Ic } from './Ic';

function Slider({ label, hint, value, min, max, step = 1, unit, onChange }: { label: string; hint?: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-sm font-medium text-neutral-800">
        {label}
        <span className="text-xs font-semibold text-brand-700 tabular-nums">
          {value}
          {unit}
        </span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mt-1 h-8 w-full accent-brand-600" />
      {hint && <span className="block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

export default function SettingsSheet({ status, onClose, onSaved, onZones }: { status: CameraStatus; onClose: () => void; onSaved: (s: CameraStatus) => void; onZones: () => void }) {
  const [d, setD] = useState<CameraSettings>(status.settings);
  const [devices, setDevices] = useState<string[]>([]);
  const [mics, setMics] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = <K extends keyof CameraSettings>(k: K, v: CameraSettings[K]) => setD((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    api.status(true).then((s) => { setDevices(s.devices ?? []); setMics(s.audioDevices ?? []); }).catch(() => {});
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const { zones: _z, armed: _a, ...rest } = d;
      void _z;
      void _a;
      onSaved(await api.settings(rest));
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan');
    } finally {
      setBusy(false);
    }
  };

  const st = status.storage;
  const pct = st.maxBytes ? Math.min(100, Math.round((st.bytes / st.maxBytes) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Pengaturan kamera" onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink-950">Pengaturan kamera</h2>
          <button type="button" onClick={onClose} aria-label="Tutup" className="flex h-10 w-10 items-center justify-center rounded-xl text-neutral-500 hover:bg-neutral-100">
            <Ic name="close" />
          </button>
        </div>

        <div className="space-y-4">
          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Deteksi gerakan</h3>
            <Slider label="Sensitivitas" value={d.sensitivity} min={1} max={100} unit="%" onChange={(v) => set('sensitivity', v)} hint="Lebih tinggi = perubahan kecil pun dianggap gerakan." />
            <Slider label="Luas minimum" value={d.minArea} min={0.2} max={10} step={0.1} unit="%" onChange={(v) => set('minArea', v)} hint="Bagian gambar yang harus berubah agar terhitung gerakan." />
            <button type="button" className="btn-outline w-full" onClick={onZones}>
              <Ic name="zone" className="h-4 w-4" /> Atur zona ({d.zones.length})
            </button>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Perekaman</h3>
            <Slider label="Pra-rekam (sebelum gerakan)" value={d.preRollSec} min={0} max={16} unit=" dtk" onChange={(v) => set('preRollSec', v)} />
            <Slider label="Pasca-rekam (setelah gerakan berhenti)" value={d.postRollSec} min={2} max={60} unit=" dtk" onChange={(v) => set('postRollSec', v)} />
            <Slider label="Panjang klip maksimum" value={d.maxClipSec} min={10} max={600} step={10} unit=" dtk" onChange={(v) => set('maxClipSec', v)} />
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Siaran langsung</h3>
            <Slider label="Frame per detik" value={d.liveFps} min={4} max={15} unit=" fps" onChange={(v) => set('liveFps', v)} hint="Lebih rendah = lebih hemat CPU dan kuota." />
            <label className="block text-sm font-medium text-neutral-800">
              Lebar gambar
              <select className="input mt-1" value={d.liveWidth} onChange={(e) => set('liveWidth', Number(e.target.value))}>
                {[480, 640, 800, 960].map((w) => (
                  <option key={w} value={w}>
                    {w} px
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-neutral-800">
              Kamera
              <select className="input mt-1" value={d.device} onChange={(e) => set('device', e.target.value)}>
                <option value="">Otomatis (webcam bawaan)</option>
                {devices.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Suara (mikrofon laptop server)</h3>
            <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
              <span>
                Rekam suara
                <span className="block text-xs font-normal text-neutral-500">Mati secara bawaan. Bila aktif, mikrofon terbuka bersama kamera dan klip baru membawa suara. Setiap perubahan dicatat di log audit.</span>
              </span>
              <input type="checkbox" checked={d.audio} onChange={(e) => set('audio', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
            </label>
            {d.audio && (
              <>
                <label className="block text-sm font-medium text-neutral-800">
                  Mikrofon
                  <select className="input mt-1" value={d.audioDevice} onChange={(e) => set('audioDevice', e.target.value)}>
                    <option value="">Otomatis (mikrofon bawaan)</option>
                    {mics.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium text-neutral-800">
                  Peredam bising server
                  <select className="input mt-1" value={d.audioFilter} onChange={(e) => set('audioFilter', e.target.value as typeof d.audioFilter)}>
                    <option value="off">Mati (hemat CPU, bawaan)</option>
                    <option value="light">Ringan (filter bawah + peredam FFT)</option>
                    <option value="strong">Kuat (+ model RNN dan gerbang suara)</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-neutral-500">Berlaku untuk klip, meter, pemicu suara, dan Dengarkan langsung. Satu proses ffmpeg; Ringan sekitar 1 persen dan Kuat sekitar 4 persen satu inti CPU. Kamera server dimulai ulang sebentar saat diubah.</span>
                </label>
                <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
                  <span>
                    Suara sebagai pemicu
                    <span className="block text-xs font-normal text-neutral-500">Saat Siaga, suara keras juga memulai rekaman (selain gerakan).</span>
                  </span>
                  <input type="checkbox" checked={d.soundTrigger} onChange={(e) => set('soundTrigger', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
                </label>
                {d.soundTrigger && (
                  <>
                    <Slider label="Ambang suara" value={d.soundThresholdDb} min={-70} max={-10} unit=" dB" onChange={(v) => set('soundThresholdDb', v)} hint="Lebih tinggi (mendekati -10) = hanya suara yang sangat keras. Ukur dulu dengan meter di bawah layar." />
                    <Slider label="Jeda antar pemicu suara" value={d.soundCooldownSec} min={5} max={300} step={5} unit=" dtk" onChange={(v) => set('soundCooldownSec', v)} hint="Setelah rekaman karena suara selesai, suara tidak memicu lagi selama jeda ini." />
                  </>
                )}
              </>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Bicara ke laptop (interkom)</h3>
            <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
              <span>
                Izinkan bicara ke laptop
                <span className="block text-xs font-normal text-neutral-500">Mati secara bawaan. Bila aktif, admin dengan MFA bisa mengirim suara mikrofon HP/laptop ini ke speaker laptop rumah (satu pembicara, maksimal 10 menit per sesi). Tidak direkam; mulai/berhenti dicatat di log audit.</span>
              </span>
              <input type="checkbox" checked={d.talk} onChange={(e) => set('talk', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
            </label>
            {d.talk && (
              <>
                <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
                  <span>
                    Bunyi tanda di laptop
                    <span className="block text-xs font-normal text-neutral-500">Nada pendek saat seseorang mulai bicara, agar orang di rumah tahu suara itu datang dari interkom. Sebaiknya tetap aktif.</span>
                  </span>
                  <input type="checkbox" checked={d.talkChime} onChange={(e) => set('talkChime', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
                </label>
                <Slider label="Volume di laptop" value={d.talkVolume} min={0} max={100} step={5} unit=" %" onChange={(v) => set('talkVolume', v)} hint="Batas atas 100 persen volume sistem laptop; sesi berikutnya memakai nilai baru. Keluaran suara mengikuti perangkat bawaan Windows." />
              </>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Penyimpanan</h3>
            <Slider label="Simpan rekaman selama" value={d.retentionDays} min={1} max={90} unit=" hari" onChange={(v) => set('retentionDays', v)} />
            <Slider label="Batas ruang disk" value={d.maxDiskGb} min={0.5} max={20} step={0.5} unit=" GB" onChange={(v) => set('maxDiskGb', v)} hint="Rekaman terlama dihapus otomatis bila melewati batas." />
            <div>
              <div className="h-2 overflow-hidden rounded-full bg-neutral-100">
                <div className={`h-full rounded-full ${pct > 85 ? 'bg-brand-600' : 'bg-ink-950'}`} style={{ width: `${pct}%` }} />
              </div>
              <p className="mt-1 text-xs text-neutral-500">
                Terpakai {fmtBytes(st.bytes)} dari batas {fmtBytes(st.maxBytes)} · {st.count} berkas
                {st.freeBytes !== null ? ` · sisa disk ${fmtBytes(st.freeBytes)}` : ''}
              </p>
              {st.lowDisk && <p className="mt-1 rounded-lg bg-brand-50 p-2 text-xs font-semibold text-brand-800">Ruang disk laptop hampir habis: perekaman baru dihentikan.</p>}
            </div>
          </section>

          <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
            <span>
              Siaga otomatis saat server menyala
              <span className="block text-xs font-normal text-neutral-500">Bila mati, mode Siaga tidak pulih sendiri setelah restart.</span>
            </span>
            <input type="checkbox" checked={d.armOnBoot} onChange={(e) => set('armOnBoot', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
          </label>
        </div>

        {err && <p className="mt-3 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            Batal
          </button>
          <button type="button" className="btn-primary flex-1" onClick={save} disabled={busy}>
            {busy ? 'Menyimpan…' : 'Simpan'}
          </button>
        </div>
      </div>
    </div>
  );
}

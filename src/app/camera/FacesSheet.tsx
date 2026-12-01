'use client';

// "Wajah": face-recognition settings + the whitelist (people). Enrollment captures 3-5 samples from the
// live camera (guided) or uploaded photos. Images are analysed in memory by the server and dropped:
// only a 128-number embedding and one 96 px thumbnail per person are kept (never shown, never exported).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CameraPerson, type CameraStatus, type EnrollResult } from './client';
import { Ic } from './Ic';

type Source = 'server' | 'device';

const STEPS = [
  'Hadap lurus ke kamera',
  'Tengok sedikit ke satu sisi',
  'Tengok sedikit ke sisi sebaliknya',
  'Hadap lurus lagi, boleh tersenyum',
  'Hadap lurus dari jarak sedikit lebih jauh',
];

function Switch({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`flex min-h-12 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800 ${disabled ? 'opacity-50' : ''}`}>
      <span>
        {label}
        {hint && <span className="block text-xs font-normal text-neutral-500">{hint}</span>}
      </span>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
    </label>
  );
}

async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Gambar tidak bisa diproses'))), 'image/jpeg', 0.9));
}

function Avatar({ p, size = 'h-12 w-12' }: { p: CameraPerson; size?: string }) {
  return p.hasThumb ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`/api/camera/people/${p.id}/thumb?v=${p.samples}`} alt="" className={`${size} shrink-0 rounded-full bg-neutral-200 object-cover ring-2 ring-white`} />
  ) : (
    <span className={`${size} flex shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-400`}>
      <Ic name="face" />
    </span>
  );
}

function Capture({ person, source, deviceVideo, onDone, onPerson }: { person: CameraPerson; source: Source; deviceVideo: HTMLVideoElement | null; onDone: () => void; onPerson: (p: CameraPerson) => void }) {
  const [mode, setMode] = useState<'cam' | 'upload'>('cam');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ ok: boolean; msg: string }[]>([]);
  const [count, setCount] = useState(person.samples);
  const vid = useRef<HTMLVideoElement>(null);
  const live = source === 'server' || !!deviceVideo?.srcObject;

  useEffect(() => {
    if (source === 'device' && vid.current && deviceVideo?.srcObject) {
      vid.current.srcObject = deviceVideo.srcObject;
      void vid.current.play().catch(() => {});
    }
  }, [source, deviceVideo]);

  const record = (r: EnrollResult, label?: string) => {
    if (r.ok && r.person) {
      setCount(r.person.samples);
      onPerson(r.person);
      setLog((l) => [{ ok: true, msg: `${label ? label + ': ' : ''}Contoh tersimpan (${r.person!.samples}).` }, ...l].slice(0, 6));
    } else {
      setLog((l) => [{ ok: false, msg: `${label ? label + ': ' : ''}${(r.messages && r.messages[0]) || r.error || 'Ditolak.'}` }, ...l].slice(0, 6));
    }
  };

  const shoot = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (source === 'server') record(await api.addSample(person.id, 'server'));
      else {
        const v = vid.current;
        if (!v || v.videoWidth < 16) throw new Error('Kamera belum siap.');
        const c = document.createElement('canvas');
        const k = Math.min(1, 1280 / v.videoWidth);
        c.width = Math.round(v.videoWidth * k);
        c.height = Math.round(v.videoHeight * k);
        c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
        const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.9));
        if (!blob) throw new Error('Gagal mengambil gambar.');
        record(await api.addSample(person.id, blob));
      }
    } catch (e) {
      setLog((l) => [{ ok: false, msg: e instanceof Error ? e.message : 'Gagal' }, ...l].slice(0, 6));
    } finally {
      setBusy(false);
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files || busy) return;
    setBusy(true);
    try {
      for (const f of Array.from(files).slice(0, 6)) {
        try {
          record(await api.addSample(person.id, await shrink(f)), f.name.slice(0, 24));
        } catch (e) {
          setLog((l) => [{ ok: false, msg: `${f.name.slice(0, 24)}: ${e instanceof Error ? e.message : 'Gagal'}` }, ...l].slice(0, 6));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-brand-200 bg-brand-50/40 p-3">
      <div className="flex items-center gap-3">
        <Avatar p={person} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-ink-950">{person.name}</p>
          <p className="text-xs text-neutral-600">
            {count} contoh · butuh minimal 3, ideal 5
          </p>
        </div>
        <div className="flex gap-0.5" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className={`h-2 w-4 rounded-full ${i < count ? 'bg-brand-600' : 'bg-neutral-200'}`} />
          ))}
        </div>
      </div>

      <div className="flex rounded-xl bg-neutral-100 p-1 text-xs font-semibold" role="group" aria-label="Cara mengambil contoh">
        {(
          [
            ['cam', 'Dari kamera', 'face'],
            ['upload', 'Unggah foto', 'upload'],
          ] as const
        ).map(([id, label, icon]) => (
          <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)} className={`inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-lg ${mode === id ? 'bg-white text-ink-950 shadow-sm' : 'text-neutral-500'}`}>
            <Ic name={icon} className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {mode === 'cam' ? (
        <>
          <div className="relative aspect-video overflow-hidden rounded-xl bg-ink-950">
            {source === 'server' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src="/api/camera/stream" alt="Pratinjau kamera server" className="h-full w-full object-contain" />
            ) : live ? (
              <video ref={vid} playsInline muted autoPlay className="h-full w-full object-contain" />
            ) : (
              <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-neutral-300">Nyalakan kamera perangkat di halaman utama dulu, lalu buka lagi panel ini.</p>
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="h-[72%] w-[34%] rounded-[50%] border-2 border-dashed border-white/60" />
            </div>
            <p className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-2 pt-6 text-center text-xs font-semibold text-white">{STEPS[Math.min(count, STEPS.length - 1)]}</p>
          </div>
          <button type="button" className="btn-primary w-full" onClick={shoot} disabled={busy || !live}>
            <Ic name="face" className="h-4 w-4" /> {busy ? 'Memeriksa…' : `Ambil contoh ${Math.min(count + 1, 10)}`}
          </button>
        </>
      ) : (
        <label className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-neutral-300 bg-white p-4 text-center text-xs text-neutral-600 hover:border-brand-400">
          <Ic name="upload" className="h-6 w-6 text-brand-600" />
          <span className="font-semibold text-ink-950">{busy ? 'Memeriksa…' : 'Pilih 1-6 foto wajah'}</span>
          <span>Satu orang per foto, wajah jelas dan menghadap depan. Foto tidak disimpan.</span>
          <input type="file" accept="image/*" multiple className="sr-only" disabled={busy} onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
        </label>
      )}

      {log.length > 0 && (
        <ul className="space-y-1 text-xs" aria-live="polite">
          {log.map((l, i) => (
            <li key={i} className={`flex items-start gap-1.5 rounded-lg px-2 py-1.5 ${l.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-brand-50 text-brand-800'}`}>
              <Ic name={l.ok ? 'check' : 'close'} className="mt-px h-3.5 w-3.5 shrink-0" />
              {l.msg}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={count >= 3 ? 'btn-dark w-full' : 'btn-outline w-full'} onClick={onDone}>
        {count >= 3 ? 'Selesai' : count === 0 ? 'Batal' : 'Selesai nanti'}
      </button>
    </div>
  );
}

export default function FacesSheet({ status, source, deviceVideo, onClose, onSaved, onToast }: { status: CameraStatus; source: Source; deviceVideo: HTMLVideoElement | null; onClose: () => void; onSaved: (s: CameraStatus) => void; onToast: (m: string, err?: boolean) => void }) {
  const s = status.settings;
  const [people, setPeople] = useState<CameraPerson[]>([]);
  const [limits, setLimits] = useState({ MAX_PEOPLE: 20, MAX_SAMPLES: 10 });
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [enroll, setEnroll] = useState<CameraPerson | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [thr, setThr] = useState(s.faceThreshold);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.people().then((r) => { setPeople(r.people); setLimits(r.limits); setErr(''); }).catch((e) => setErr(e instanceof Error ? e.message : 'Gagal memuat')).finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !enroll && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, enroll]);

  const save = async (patch: Partial<typeof s>) => {
    try {
      onSaved(await api.settings(patch));
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Gagal menyimpan', true);
    }
  };

  const createPerson = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api.addPerson(name, note);
      setPeople((p) => [...p, r.person].sort((a, b) => a.name.localeCompare(b.name)));
      setAdding(false);
      setName('');
      setNote('');
      setEnroll(r.person);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah');
    } finally {
      setBusy(false);
    }
  };

  const finishEnroll = async () => {
    const p = enroll;
    setEnroll(null);
    if (p && p.samples === 0) {
      // nothing captured: do not leave an empty entry behind
      const cur = people.find((x) => x.id === p.id);
      if (!cur || cur.samples === 0) await api.removePerson(p.id).catch(() => {});
    }
    load();
    api.status().then(onSaved).catch(() => {});
  };

  const rename = async (p: CameraPerson) => {
    try {
      const r = await api.editPerson(p.id, { name: editName });
      setPeople((l) => l.map((x) => (x.id === p.id ? r.person : x)));
      setEditId(null);
      onToast('Nama diperbarui.');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Gagal mengganti nama', true);
    }
  };

  const remove = async (p: CameraPerson) => {
    try {
      await api.removePerson(p.id);
      setPeople((l) => l.filter((x) => x.id !== p.id));
      setConfirmId(null);
      onToast(`${p.name} dihapus beserta data wajahnya.`);
      api.status().then(onSaved).catch(() => {});
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Gagal menghapus', true);
    }
  };

  const off = !s.faces;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Pengenalan wajah" onClick={() => !enroll && onClose()}>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-bold text-ink-950">
            <Ic name="face" className="h-5 w-5 text-brand-600" /> Pengenalan wajah
          </h2>
          <button type="button" onClick={onClose} aria-label="Tutup" className="flex h-10 w-10 items-center justify-center rounded-xl text-neutral-500 hover:bg-neutral-100">
            <Ic name="close" />
          </button>
        </div>

        {!status.faces.available && <p className="mb-3 rounded-xl bg-brand-50 p-3 text-xs text-brand-800">Model wajah belum terpasang di server. Jalankan <code className="font-semibold">node scripts/install-face-models.js</code> lalu muat ulang.</p>}

        <div className="space-y-2">
          <Switch on={s.faces} onChange={(v) => void save({ faces: v })} label="Kenali wajah" hint="Berjalan hanya saat tombol Wajah menyala, atau Siaga aktif dan ada gerakan. Semua diproses di laptop ini." disabled={!status.faces.available} />
          <Switch on={s.faceAlertUnknown} onChange={(v) => void save({ faceAlertUnknown: v })} label="Tandai orang tak dikenal saat Siaga" hint="Kejadian diberi label dan Hermes diberi tahu (hanya nama, tanpa gambar)." disabled={off} />
          <div className={`rounded-xl border border-neutral-200 p-3 ${off ? 'opacity-50' : ''}`}>
            <label className="block">
              <span className="flex items-baseline justify-between text-sm font-medium text-neutral-800">
                Ketelitian
                <span className="text-xs font-semibold text-brand-700 tabular-nums">{thr.toFixed(2)}</span>
              </span>
              <input type="range" min={0.3} max={0.7} step={0.01} value={thr} disabled={off} onChange={(e) => setThr(Number(e.target.value))} onPointerUp={() => void save({ faceThreshold: thr })} onKeyUp={() => void save({ faceThreshold: thr })} onBlur={() => thr !== s.faceThreshold && void save({ faceThreshold: thr })} className="mt-1 h-8 w-full accent-brand-600" />
              <span className="flex justify-between text-xs text-neutral-500">
                <span>Longgar: lebih mudah dikenali, risiko salah nama</span>
                <span>Ketat</span>
              </span>
            </label>
          </div>
        </div>

        <div className="mt-5 mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">
            Daftar orang ({people.length}/{limits.MAX_PEOPLE})
          </h3>
          {!adding && !enroll && (
            <button type="button" className="btn-outline btn-sm" onClick={() => setAdding(true)} disabled={people.length >= limits.MAX_PEOPLE || !status.faces.available}>
              <Ic name="userplus" className="h-4 w-4" /> Tambah orang
            </button>
          )}
        </div>

        {adding && (
          <form
            className="mb-3 space-y-2 rounded-2xl border border-neutral-200 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void createPerson();
            }}
          >
            <label className="block text-sm font-medium text-neutral-800">
              Nama
              <input className="input mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="mis. Ibu, Budi" autoFocus required />
            </label>
            <label className="block text-sm font-medium text-neutral-800">
              Catatan <span className="font-normal text-neutral-500">(opsional)</span>
              <input className="input mt-1" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="mis. keluarga, tukang kebun" />
            </label>
            <div className="flex gap-2">
              <button type="button" className="btn-outline flex-1" onClick={() => setAdding(false)}>
                Batal
              </button>
              <button type="submit" className="btn-primary flex-1" disabled={busy || !name.trim()}>
                Lanjut: ambil contoh
              </button>
            </div>
          </form>
        )}

        {enroll && <Capture person={enroll} source={source} deviceVideo={deviceVideo} onPerson={(p) => { setEnroll(p); setPeople((l) => l.map((x) => (x.id === p.id ? p : x))); }} onDone={() => void finishEnroll()} />}

        {err && <p className="mb-2 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{err}</p>}
        {loading && <div className="h-16 animate-pulse rounded-xl bg-neutral-100" aria-busy="true" />}
        {!loading && !people.length && !adding && !enroll && (
          <div className="rounded-xl border border-dashed border-neutral-300 p-5 text-center">
            <Ic name="face" className="mx-auto h-8 w-8 text-neutral-400" />
            <p className="mt-2 text-sm font-semibold text-ink-950">Belum ada orang di daftar</p>
            <p className="mt-1 text-xs text-neutral-500">Tambahkan orang yang boleh ada di rumah. Selain mereka akan tampil sebagai &quot;Tidak dikenal&quot; (tanpa peringatan sampai daftar terisi).</p>
          </div>
        )}
        <ul className="space-y-2">
          {people.filter((p) => p.id !== enroll?.id).map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-xl border border-neutral-200 p-2.5">
              <Avatar p={p} />
              <div className="min-w-0 flex-1">
                {editId === p.id ? (
                  <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); void rename(p); }}>
                    <input className="input min-h-9! py-1!" value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={40} autoFocus aria-label="Nama baru" />
                    <button type="submit" aria-label="Simpan nama" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
                      <Ic name="check" className="h-4 w-4" />
                    </button>
                  </form>
                ) : (
                  <>
                    <p className="truncate text-sm font-semibold text-ink-950">{p.name}</p>
                    <p className="truncate text-xs text-neutral-500">
                      {p.samples} contoh{p.samples < 3 ? ' (kurang, tambah lagi)' : ''}
                      {p.note ? ` · ${p.note}` : ''}
                    </p>
                  </>
                )}
              </div>
              {editId !== p.id && (
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" aria-label={`Tambah contoh ${p.name}`} title="Tambah contoh" onClick={() => { setAdding(false); setEnroll(p); }} disabled={p.samples >= limits.MAX_SAMPLES} className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 disabled:opacity-40">
                    <Ic name="userplus" className="h-[18px] w-[18px]" />
                  </button>
                  <button type="button" aria-label={`Ganti nama ${p.name}`} title="Ganti nama" onClick={() => { setEditId(p.id); setEditName(p.name); }} className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100">
                    <Ic name="edit" className="h-[18px] w-[18px]" />
                  </button>
                  <button type="button" aria-label={`Hapus ${p.name}`} title="Hapus" onClick={() => (confirmId === p.id ? void remove(p) : setConfirmId(p.id))} onBlur={() => setConfirmId((c) => (c === p.id ? null : c))} className={`flex h-9 items-center justify-center rounded-lg px-2 text-xs font-semibold ${confirmId === p.id ? 'bg-brand-600 text-white' : 'w-9 text-neutral-600 hover:bg-neutral-100'}`}>
                    {confirmId === p.id ? 'Yakin?' : <Ic name="trash" className="h-[18px] w-[18px]" />}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>

        <p className="mt-4 rounded-xl bg-neutral-50 p-3 text-xs leading-relaxed text-neutral-600">
          Hanya pengenalan, bukan bukti identitas. Foto atau layar yang menampilkan wajah bisa mengecoh, dan akurasi turun di tempat gelap atau mode inframerah. Data wajah (angka, bukan gambar) hanya disimpan di laptop ini dan dihapus permanen saat orangnya dihapus.
        </p>
      </div>
    </div>
  );
}

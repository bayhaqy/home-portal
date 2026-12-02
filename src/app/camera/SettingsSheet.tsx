'use client';

// Bottom sheet (full dialog on desktop) with the camera settings. Applies on "Save".
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/client';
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
  const t = useT();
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
      setErr(e instanceof Error ? e.message : t('camera.set.save_failed'));
    } finally {
      setBusy(false);
    }
  };

  const st = status.storage;
  const pct = st.maxBytes ? Math.min(100, Math.round((st.bytes / st.maxBytes) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={t('camera.set.title')} onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink-950">{t('camera.set.title')}</h2>
          <button type="button" onClick={onClose} aria-label={t('camera.set.close')} className="flex h-10 w-10 items-center justify-center rounded-xl text-neutral-500 hover:bg-neutral-100">
            <Ic name="close" />
          </button>
        </div>

        <div className="space-y-4">
          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.motion')}</h3>
            <Slider label={t('camera.set.sensitivity')} value={d.sensitivity} min={1} max={100} unit="%" onChange={(v) => set('sensitivity', v)} hint={t('camera.set.sensitivity_h')} />
            <Slider label={t('camera.set.min_area')} value={d.minArea} min={0.2} max={10} step={0.1} unit="%" onChange={(v) => set('minArea', v)} hint={t('camera.set.min_area_h')} />
            <button type="button" className="btn-outline w-full" onClick={onZones}>
              <Ic name="zone" className="h-4 w-4" /> {t('camera.set.zones', { n: d.zones.length })}
            </button>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.recording')}</h3>
            <Slider label={t('camera.set.pre')} value={d.preRollSec} min={0} max={16} unit={t('camera.set.unit_s')} onChange={(v) => set('preRollSec', v)} />
            <Slider label={t('camera.set.post')} value={d.postRollSec} min={2} max={60} unit={t('camera.set.unit_s')} onChange={(v) => set('postRollSec', v)} />
            <Slider label={t('camera.set.max_clip')} value={d.maxClipSec} min={10} max={600} step={10} unit={t('camera.set.unit_s')} onChange={(v) => set('maxClipSec', v)} />
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.live')}</h3>
            <Slider label={t('camera.set.fps')} value={d.liveFps} min={4} max={15} unit=" fps" onChange={(v) => set('liveFps', v)} hint={t('camera.set.fps_h')} />
            <label className="block text-sm font-medium text-neutral-800">
              {t('camera.set.width')}
              <select className="input mt-1" value={d.liveWidth} onChange={(e) => set('liveWidth', Number(e.target.value))}>
                {[480, 640, 800, 960].map((w) => (
                  <option key={w} value={w}>
                    {w} px
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-neutral-800">
              {t('camera.set.camera')}
              <select className="input mt-1" value={d.device} onChange={(e) => set('device', e.target.value)}>
                <option value="">{t('camera.set.auto_cam')}</option>
                {devices.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.audio_title')}</h3>
            <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
              <span>
                {t('camera.set.rec_audio')}
                <span className="block text-xs font-normal text-neutral-500">{t('camera.set.rec_audio_h')}</span>
              </span>
              <input type="checkbox" checked={d.audio} onChange={(e) => set('audio', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
            </label>
            {d.audio && (
              <>
                <label className="block text-sm font-medium text-neutral-800">
                  {t('camera.set.mic')}
                  <select className="input mt-1" value={d.audioDevice} onChange={(e) => set('audioDevice', e.target.value)}>
                    <option value="">{t('camera.set.auto_mic')}</option>
                    {mics.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium text-neutral-800">
                  {t('camera.set.denoise')}
                  <select className="input mt-1" value={d.audioFilter} onChange={(e) => set('audioFilter', e.target.value as typeof d.audioFilter)}>
                    <option value="off">{t('camera.set.dn_off')}</option>
                    <option value="light">{t('camera.set.dn_light')}</option>
                    <option value="strong">{t('camera.set.dn_strong')}</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-neutral-500">{t('camera.set.dn_h')}</span>
                </label>
                <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
                  <span>
                    {t('camera.set.sound_trig')}
                    <span className="block text-xs font-normal text-neutral-500">{t('camera.set.sound_trig_h')}</span>
                  </span>
                  <input type="checkbox" checked={d.soundTrigger} onChange={(e) => set('soundTrigger', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
                </label>
                {d.soundTrigger && (
                  <>
                    <Slider label={t('camera.set.threshold')} value={d.soundThresholdDb} min={-70} max={-10} unit=" dB" onChange={(v) => set('soundThresholdDb', v)} hint={t('camera.set.threshold_h')} />
                    <Slider label={t('camera.set.cooldown')} value={d.soundCooldownSec} min={5} max={300} step={5} unit={t('camera.set.unit_s')} onChange={(v) => set('soundCooldownSec', v)} hint={t('camera.set.cooldown_h')} />
                  </>
                )}
              </>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.talk_title')}</h3>
            <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
              <span>
                {t('camera.set.talk_allow')}
                <span className="block text-xs font-normal text-neutral-500">{t('camera.set.talk_allow_h')}</span>
              </span>
              <input type="checkbox" checked={d.talk} onChange={(e) => set('talk', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
            </label>
            {d.talk && (
              <>
                <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
                  <span>
                    {t('camera.set.chime')}
                    <span className="block text-xs font-normal text-neutral-500">{t('camera.set.chime_h')}</span>
                  </span>
                  <input type="checkbox" checked={d.talkChime} onChange={(e) => set('talkChime', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
                </label>
                <Slider label={t('camera.set.volume')} value={d.talkVolume} min={0} max={100} step={5} unit=" %" onChange={(v) => set('talkVolume', v)} hint={t('camera.set.volume_h')} />
              </>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{t('camera.set.storage')}</h3>
            <Slider label={t('camera.set.retention')} value={d.retentionDays} min={1} max={90} unit={t('camera.set.unit_days')} onChange={(v) => set('retentionDays', v)} />
            <Slider label={t('camera.set.max_disk')} value={d.maxDiskGb} min={0.5} max={20} step={0.5} unit=" GB" onChange={(v) => set('maxDiskGb', v)} hint={t('camera.set.max_disk_h')} />
            <div>
              <div className="h-2 overflow-hidden rounded-full bg-neutral-100">
                <div className={`h-full rounded-full ${pct > 85 ? 'bg-brand-600' : 'bg-ink-950'}`} style={{ width: `${pct}%` }} />
              </div>
              <p className="mt-1 text-xs text-neutral-500">
                {t('camera.set.used', { used: fmtBytes(st.bytes), max: fmtBytes(st.maxBytes), n: st.count })}
                {st.freeBytes !== null ? t('camera.set.free', { free: fmtBytes(st.freeBytes) }) : ''}
              </p>
              {st.lowDisk && <p className="mt-1 rounded-lg bg-brand-50 p-2 text-xs font-semibold text-brand-800">{t('camera.set.low_disk')}</p>}
            </div>
          </section>

          <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm font-medium text-neutral-800">
            <span>
              {t('camera.set.arm_boot')}
              <span className="block text-xs font-normal text-neutral-500">{t('camera.set.arm_boot_h')}</span>
            </span>
            <input type="checkbox" checked={d.armOnBoot} onChange={(e) => set('armOnBoot', e.target.checked)} className="h-5 w-5 shrink-0 accent-brand-600" />
          </label>
        </div>

        {err && <p className="mt-3 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            {t('camera.set.cancel')}
          </button>
          <button type="button" className="btn-primary flex-1" onClick={save} disabled={busy}>
            {busy ? t('camera.set.saving') : t('camera.set.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

'use client';

// Microphone UI for /camera: a round button + level meter for the stage, the "MIC AKTIF" chip, and a
// panel under the stage that always shows what the mic is doing for the selected source.
import { Ic } from './Ic';
import type { CameraAudioStatus } from './client';
import { DenoiseSelect } from './TalkPanel';
import type { DenoiseMode } from '@/lib/audio/denoise';

/** Segmented level bar. `level` is 0..1. */
export function LevelBar({ level, active, className = '' }: { level: number; active: boolean; className?: string }) {
  const lit = active ? Math.round(level * 16) : 0;
  return (
    <span className={`flex h-3 items-end gap-[2px] ${className}`} role="img" aria-label={active ? `Tingkat suara ${Math.round(level * 100)} persen` : 'Mikrofon mati'}>
      {Array.from({ length: 16 }, (_, i) => (
        <span key={i} style={{ height: `${35 + (i / 15) * 65}%` }} className={`w-[3px] rounded-sm transition-colors duration-100 ${i < lit ? (i > 12 ? 'bg-brand-500' : i > 8 ? 'bg-brand-300' : 'bg-emerald-400') : 'bg-neutral-300/70'}`} />
      ))}
    </span>
  );
}

/** Round mic button for the stage controls (same look as the other round buttons). */
export function MicStageButton({ on, level, onClick, disabled }: { on: boolean; level: number; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={on ? 'Matikan mikrofon' : 'Nyalakan mikrofon'} aria-pressed={on} title={on ? 'Matikan mikrofon' : 'Nyalakan mikrofon'} disabled={disabled} onClick={onClick} className="group flex min-w-12 flex-col items-center gap-1 disabled:opacity-40">
      <span className={`relative flex h-11 w-11 items-center justify-center rounded-full text-white backdrop-blur-md transition active:scale-90 ${on ? 'bg-brand-600 shadow-lg shadow-brand-600/40' : 'bg-white/15 group-hover:bg-white/25'}`}>
        {on && <span className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-white/70 transition-transform duration-100" style={{ transform: `scale(${1 + level * 0.28})`, opacity: 0.25 + level * 0.75 }} />}
        <Ic name={on ? 'mic' : 'micoff'} />
      </span>
      <span className="text-[10px] font-semibold text-white/85">{on ? 'Suara' : 'Mic mati'}</span>
    </button>
  );
}

/** Red chip shown whenever any microphone is open. */
export function MicChip({ label = 'MIC AKTIF', level }: { label?: string; level: number }) {
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-brand-600/90 px-2.5 py-1" role="status">
      <Ic name="mic" className="h-3.5 w-3.5" />
      {label}
      <span className="h-1.5 w-8 overflow-hidden rounded-full bg-white/30" aria-hidden="true">
        <span className="block h-full rounded-full bg-white transition-[width] duration-100" style={{ width: `${Math.round(level * 100)}%` }} />
      </span>
    </span>
  );
}

export interface DeviceMicView {
  on: boolean;
  level: number;
  rawLevel: number | null;
  note: string;
  effective: DenoiseMode;
  error: string;
  monitor: boolean;
  start: () => Promise<unknown>;
  stop: () => void;
  setMonitor: (v: boolean) => void;
}
export interface ListenView {
  on: boolean;
  busy: boolean;
  level: number;
  error: string;
  start: () => Promise<void>;
  stop: () => void;
}

export function MicPanel({ source, dev, listen, audio, onServerToggle, serverBusy, denoise, onDenoise }: { source: 'server' | 'device'; dev: DeviceMicView; listen: ListenView; audio: CameraAudioStatus | undefined; onServerToggle: () => void; serverBusy: boolean; denoise: DenoiseMode; onDenoise: (m: DenoiseMode) => void }) {
  if (source === 'device') {
    return (
      <section className="card p-3! sm:p-4!" aria-label="Mikrofon perangkat ini">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => (dev.on ? dev.stop() : void dev.start())} aria-pressed={dev.on} className={dev.on ? 'btn-primary' : 'btn-outline'}>
            <Ic name={dev.on ? 'mic' : 'micoff'} className="h-4 w-4" /> {dev.on ? 'Matikan mikrofon' : 'Nyalakan mikrofon'}
          </button>
          <LevelBar level={dev.level} active={dev.on} />
          <span className="text-xs text-neutral-600">{dev.on ? 'Mikrofon perangkat ini aktif. Suara ikut di rekaman; tidak dikirim ke mana pun selain saat Anda merekam.' : 'Mati. Suara tidak direkam.'}</span>
        </div>
        {dev.on && (
          <label className="mt-2 flex min-h-9 items-center gap-2 text-xs text-neutral-700">
            <input type="checkbox" checked={dev.monitor} onChange={(e) => dev.setMonitor(e.target.checked)} className="h-4 w-4 accent-brand-600" />
            Dengarkan suara sendiri (pakai headset agar tidak berdengung)
          </label>
        )}
        <DenoiseSelect mode={denoise} onChange={onDenoise} effective={dev.on ? dev.effective : undefined} rawLevel={dev.rawLevel} level={dev.level} note={dev.note} />
        {dev.error && <p className="mt-2 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{dev.error}</p>}
      </section>
    );
  }

  const enabled = !!audio?.enabled;
  return (
    <section className="card p-3! sm:p-4!" aria-label="Mikrofon server">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onServerToggle} disabled={serverBusy || !audio} aria-pressed={enabled} className={enabled ? 'btn-primary' : 'btn-outline'}>
          <Ic name={enabled ? 'mic' : 'micoff'} className="h-4 w-4" /> {enabled ? 'Matikan suara server' : 'Aktifkan suara server'}
        </button>
        {enabled && (
          <button type="button" onClick={() => (listen.on ? listen.stop() : void listen.start())} disabled={listen.busy} aria-pressed={listen.on} className={listen.on ? 'btn-primary' : 'btn-outline'}>
            <Ic name="headphones" className="h-4 w-4" /> {listen.busy ? 'Menyambung…' : listen.on ? 'Berhenti mendengar' : 'Dengarkan langsung'}
          </button>
        )}
        <LevelBar level={listen.on && !audio?.live ? listen.level : audio?.live ? Math.min(1, Math.max(0, ((audio.level ?? -90) + 60) / 60)) : 0} active={!!audio?.live} />
      </div>
      <p className="mt-2 text-xs text-neutral-600">
        {!enabled
          ? 'Mati. Mikrofon laptop rumah tidak pernah dibuka dan klip tidak membawa suara.'
          : audio?.live
            ? `Mikrofon laptop rumah terbuka${audio.device ? ` (${audio.device})` : ''}. Klip baru membawa suara${audio.trigger ? '; suara keras juga memicu rekaman saat Siaga' : ''}.`
            : 'Aktif. Mikrofon baru terbuka saat kamera server menyala (menonton, Siaga, atau merekam).'}
        {audio && audio.listeners > 0 ? ` ${audio.listeners} pendengar langsung.` : ''}
      </p>
      {(audio?.error || listen.error) && <p className="mt-2 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{listen.error || audio?.error}</p>}
    </section>
  );
}

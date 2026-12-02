'use client';

// Intercom + noise-suppression UI for /camera: the "Noise suppression" selector (Off / Standard / Strong),
// the "Talk to the laptop" panel (push-to-talk or hold-open) and the stage chip shown while this device is talking.
import { useT } from '@/lib/i18n/client';
import { Ic } from './Ic';
import { LevelBar, MicChip } from './MicControl';
import type { CameraTalkStatus } from './client';
import type { TalkPhase } from './mic-hooks';
import { DENOISE_MODES, type DenoiseMode } from '@/lib/audio/denoise';

/** Off / Standard (browser) / Strong (RNNoise). Shows before/after meters when RNNoise runs. */
export function DenoiseSelect({ mode, onChange, effective, rawLevel, level, note }: { mode: DenoiseMode; onChange: (m: DenoiseMode) => void; effective?: DenoiseMode; rawLevel?: number | null; level?: number; note?: string }) {
  const t = useT();
  const hintKey = DENOISE_MODES.find((m) => m.id === mode)?.hint;
  const hint = hintKey ? t(hintKey) : '';
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-neutral-700">{t('camera.talk.denoise')}</span>
        <span className="inline-flex rounded-lg border border-neutral-200 p-0.5" role="radiogroup" aria-label={t('camera.talk.denoise')}>
          {DENOISE_MODES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} onClick={() => onChange(m.id)} className={`min-h-8 rounded-md px-2.5 text-xs font-semibold transition ${mode === m.id ? 'bg-brand-600 text-white' : 'text-neutral-700 hover:bg-neutral-100'}`}>
              {t(m.label)}
            </button>
          ))}
        </span>
      </div>
      <p className="mt-1 text-xs text-neutral-500">{hint}</p>
      {effective === 'strong' && rawLevel !== null && rawLevel !== undefined && (
        <div className="mt-1 grid max-w-xs grid-cols-[4.5rem_1fr] items-center gap-x-2 gap-y-1 text-[11px] text-neutral-600">
          <span>{t('camera.talk.before')}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-neutral-200" aria-hidden="true">
            <span className="block h-full rounded-full bg-neutral-500 transition-[width] duration-100" style={{ width: `${Math.round(rawLevel * 100)}%` }} />
          </span>
          <span>{t('camera.talk.after')}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-neutral-200" aria-hidden="true">
            <span className="block h-full rounded-full bg-emerald-500 transition-[width] duration-100" style={{ width: `${Math.round((level ?? 0) * 100)}%` }} />
          </span>
        </div>
      )}
      {note && <p className="mt-1 text-xs text-brand-800">{note}</p>}
    </div>
  );
}

export interface TalkView {
  phase: TalkPhase;
  transmitting: boolean;
  level: number;
  error: string;
  note: string;
  expiring: number;
  start: () => Promise<void>;
  stop: () => void;
  setTransmit: (v: boolean) => void;
  renew: () => void;
}

/** Chip on the stage whenever this device's microphone is open for the intercom (red while it is sending). */
export function TalkChip({ transmitting, level }: { transmitting: boolean; level: number }) {
  const t = useT();
  if (transmitting) return <MicChip label={t('camera.talk.chip_tx')} level={level} />;
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-amber-400 px-2.5 py-1 text-black" role="status">
      <Ic name="mic" className="h-3.5 w-3.5" /> {t('camera.talk.chip_ready')}
    </span>
  );
}

/** "Talk to the laptop": push-to-talk (hold) or hold-open, played on the home laptop's speakers. */
export function TalkPanel({ talk, status, denoise, onDenoise, holdOpen, onHoldOpen }: { talk: TalkView; status: CameraTalkStatus | undefined; denoise: DenoiseMode; onDenoise: (m: DenoiseMode) => void; holdOpen: boolean; onHoldOpen: (v: boolean) => void }) {
  const t = useT();
  const enabled = !!status?.enabled;
  const available = status?.available !== false;
  const open = talk.phase !== 'idle';
  const other = !!status?.active && !open;
  const press = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (holdOpen) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    talk.setTransmit(true);
  };
  const release = () => {
    if (!holdOpen) talk.setTransmit(false);
  };
  const label = holdOpen ? (talk.transmitting ? t('camera.talk.lbl_hold_tx') : t('camera.talk.lbl_hold')) : talk.transmitting ? t('camera.talk.lbl_tx') : t('camera.talk.lbl_ptt');
  const info = !status
    ? t('camera.talk.loading')
    : !available
      ? t('camera.talk.no_ffplay')
      : !enabled
        ? t('camera.talk.off_note')
        : other
          ? t('camera.talk.other', { who: status.by ?? t('camera.talk.someone') })
          : open
            ? t('camera.talk.open_note')
            : t('camera.talk.idle_note');
  return (
    <section className="card p-3! sm:p-4!" aria-label={t('camera.talk.aria')}>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => (open ? talk.stop() : void talk.start())} disabled={!enabled || !available || talk.phase === 'connecting' || other} aria-pressed={open} className={open ? 'btn-primary' : 'btn-outline'}>
          <Ic name="mic" className="h-4 w-4" /> {talk.phase === 'connecting' ? t('camera.mic.connecting') : open ? t('camera.talk.close') : t('camera.talk.open')}
        </button>
        {talk.phase === 'ready' && (
          <>
            <button
              type="button"
              onPointerDown={press}
              onPointerUp={release}
              onPointerCancel={release}
              onPointerLeave={release}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !holdOpen) {
                  e.preventDefault();
                  talk.setTransmit(true);
                }
              }}
              onKeyUp={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !holdOpen) talk.setTransmit(false);
              }}
              onClick={() => {
                if (holdOpen) talk.setTransmit(!talk.transmitting);
              }}
              aria-pressed={talk.transmitting}
              className={`min-h-12 touch-none rounded-xl px-5 text-sm font-bold select-none ${talk.transmitting ? 'bg-brand-600 text-white shadow-lg shadow-brand-600/40' : 'border border-neutral-300 bg-white text-neutral-900'}`}
            >
              {label}
            </button>
            <LevelBar level={talk.level} active={talk.transmitting} />
          </>
        )}
      </div>
      {open && (
        <label className="mt-2 flex min-h-9 items-center gap-2 text-xs text-neutral-700">
          <input
            type="checkbox"
            checked={holdOpen}
            onChange={(e) => {
              onHoldOpen(e.target.checked);
              talk.setTransmit(false);
            }}
            className="h-4 w-4 accent-brand-600"
          />
          {t('camera.talk.keep_open')}
        </label>
      )}
      <DenoiseSelect mode={denoise} onChange={onDenoise} note={talk.note} />
      <p className="mt-2 text-xs text-neutral-600">
        {info}
        {talk.expiring > 0 && t('camera.talk.expiring')}
      </p>
      {talk.expiring > 0 && (
        <button type="button" onClick={talk.renew} className="btn-outline mt-2">
          {t('camera.talk.renew')}
        </button>
      )}
      {talk.error && <p className="mt-2 rounded-lg bg-brand-50 p-2 text-sm text-brand-800">{talk.error}</p>}
    </section>
  );
}

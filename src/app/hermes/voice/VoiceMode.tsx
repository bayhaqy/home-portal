'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconCamera, IconMic, IconX, cn } from '@/components/ui';
import { IconCameraOff, IconFlip, IconKeyboard, IconMicOff, IconPhoneOff, IconSettings } from './icons';
import { formatClock, formatUsd } from './live-protocol';
import { initialState, phaseLabel, type VoiceState } from './machine';
import { Orb } from './Orb';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type VoiceSettings } from './settings';
import { useLiveVoice } from './useLiveVoice';
import { useVoiceCamera } from './useVoiceCamera';
import { useVoiceSession } from './useVoiceSession';
import { VoiceSettingsDialog } from './VoiceSettingsDialog';

export interface VoiceModeProps {
  open: boolean;
  onClose: () => void;
  /** The CURRENT Hermes session; every voice turn becomes a normal message in it. */
  sessionId: string | null;
}

function Round({ label, onClick, active, danger, big, children, ...rest }: { label: string; onClick?: () => void; active?: boolean; danger?: boolean; big?: boolean; children: ReactNode } & Record<string, unknown>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'ui-press inline-flex shrink-0 select-none items-center justify-center rounded-full outline-offset-2 transition-colors touch-manipulation',
        big ? 'size-20' : 'size-14',
        danger ? 'bg-brand-600 text-white hover:bg-brand-700' : active ? 'bg-white text-ink-950' : 'bg-white/10 text-white hover:bg-white/20',
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/**
 * Mode Suara — full-screen live conversation with Hermes (voice, optionally with a camera).
 * Self-contained: it posts its turns to /api/hermes/voice/runs and follows the run itself; the run shows up
 * in the chat through the normal feed, so the history stays in the session.
 */
export function VoiceMode({ open, onClose, sessionId }: VoiceModeProps) {
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [reduced, setReduced] = useState(false);
  const cam = useVoiceCamera();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pttHeld = useRef(false);

  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- one-time sync from localStorage / matchMedia when the overlay opens */
    setSettings(loadSettings());
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const f = () => setReduced(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [open]);

  const update = useCallback((s: VoiceSettings) => {
    setSettings(s);
    saveSettings(s);
  }, []);

  const isLive = settings.engine === 'live';
  const chained = useVoiceSession({ open: open && !isLive, sessionId, settings, grabFrame: cam.grab, cameraOn: cam.on });
  const live = useLiveVoice({ open: open && isLive, sessionId, settings, grabFrame: cam.grab, cameraOn: cam.on });
  const liveOn = live.status !== 'off';
  // one view for the shared UI: the chained session, or the GPT-Live one (never both active)
  const state: VoiceState = isLive ? { ...initialState, phase: liveOn ? live.phase : 'idle', muted: live.muted } : chained.state;
  const session = isLive
    ? { ...chained, hint: live.hint, problem: live.problem, notice: live.notice, level: live.level, captions: { user: live.captions.user, userInterim: false, assistant: live.captions.assistant }, setMuted: live.setMuted, interrupt: () => {}, pttDown: () => {}, pttUp: () => {}, sendText: () => {}, retry: live.start }
    : chained;

  // camera off whenever the overlay closes (LED must not stay on)
  useEffect(() => {
    if (!open) cam.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => () => cam.stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // keyboard: Esc close, M mute, C camera, K keyboard, Space (hold) push-to-talk
  useEffect(() => {
    if (!open) return;
    const typingNow = () => {
      const a = document.activeElement;
      return a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement;
    };
    const down = (e: KeyboardEvent) => {
      if (showSettings) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (typingNow() || e.ctrlKey || e.metaKey || e.altKey) return;
      else if (e.key === 'm' || e.key === 'M') session.setMuted(!state.muted);
      else if (e.key === 'c' || e.key === 'C') toggleCamera();
      else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setTyping((t) => !t);
      } else if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        if (!pttHeld.current) {
          pttHeld.current = true;
          session.pttDown();
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space' && pttHeld.current) {
        pttHeld.current = false;
        session.pttUp();
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showSettings, state.muted, cam.on, settings.cameraSource, settings.facing]);

  useEffect(() => {
    if (typing) inputRef.current?.focus();
  }, [typing]);

  function toggleCamera() {
    if (cam.on) cam.stop();
    else void cam.start(settings.cameraSource, settings.facing);
  }
  function switchSource() {
    const next = settings.cameraSource === 'device' ? 'server' : 'device';
    update({ ...settings, cameraSource: next });
    if (cam.on) void cam.start(next, settings.facing);
  }
  function submitText(e: React.FormEvent) {
    e.preventDefault();
    session.sendText(draft);
    setDraft('');
  }

  if (!open) return null;

  const busy = state.phase === 'thinking';
  const status = isLive ? (live.status === 'connecting' ? 'Menyambungkan Mode Live…' : live.status === 'closing' ? 'Mengakhiri…' : liveOn ? phaseLabel(state) : 'Mode Live siap') : phaseLabel(state);
  const dot = state.muted ? 'bg-white/40' : state.phase === 'speaking' ? 'bg-brand-400' : state.phase === 'thinking' ? 'bg-amber-400' : state.hearing ? 'bg-brand-500' : 'bg-emerald-400';

  return (
    <div role="dialog" aria-modal="true" aria-label="Mode Suara" className="fixed inset-0 z-[90] flex flex-col bg-ink-950 text-white" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {/* top bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-3 sm:px-5">
        <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-sm" role="status">
          <span className={cn('size-2 rounded-full', dot, !reduced && (state.phase === 'listening' || state.phase === 'speaking') && 'animate-pulse')} />
          {status}
        </div>
        {isLive && liveOn ? (
          <div className="inline-flex items-center gap-2 rounded-full bg-brand-600 px-3 py-1.5 text-xs font-semibold tracking-wide tabular-nums" role="timer" aria-label="Durasi dan perkiraan biaya Mode Live">
            LIVE {formatClock(live.elapsedMs)} · ± $0,05/menit · {formatUsd(live.costUsd)}
          </div>
        ) : null}
        {cam.on ? (
          <div className="inline-flex items-center gap-2 rounded-full bg-brand-600 px-3 py-1.5 text-xs font-semibold tracking-wide" role="status">
            <span className="size-2 rounded-full bg-white" />
            KAMERA AKTIF · {cam.source === 'server' ? 'webcam rumah' : 'perangkat ini'}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5">
          <Round label="Pengaturan" onClick={() => setShowSettings(true)}>
            <IconSettings />
          </Round>
          <Round label="Tutup Mode Suara (Esc)" onClick={onClose}>
            <IconX size={20} />
          </Round>
        </div>
      </div>

      {/* stage */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4">
        <button type="button" onClick={session.interrupt} aria-label="Hentikan suara Hermes" className="relative aspect-square w-[min(68vw,42vh)] max-w-[420px] cursor-pointer rounded-full outline-offset-4">
          <Orb level={session.level} phase={state.phase} muted={state.muted} hearing={state.hearing} reducedMotion={reduced} className="absolute inset-0 size-full" />
        </button>

        <div className="min-h-6 text-center text-sm text-white/60" aria-live="polite">
          {session.hint ? `Hermes sedang ${session.hint}…` : busy ? 'Hermes sedang berpikir…' : isLive ? (liveOn && state.phase === 'listening' && !state.muted ? 'Silakan bicara — suara dua arah, potong kapan saja' : '') : state.phase === 'listening' && !state.muted && !state.hearing && !session.problem ? 'Silakan bicara — tahan Spasi untuk bicara manual' : ''}
        </div>

        {settings.captions ? (
          <div className="flex w-full max-w-2xl flex-col gap-2 text-center" aria-live="polite" aria-atomic="false">
            {session.captions.user ? <p className={cn('text-base text-white/60 sm:text-lg', session.captions.userInterim && 'italic')}>{session.captions.user}</p> : null}
            {session.captions.assistant ? <p className="max-h-[26vh] overflow-y-auto text-lg font-medium leading-snug text-white sm:text-xl">{session.captions.assistant}</p> : null}
          </div>
        ) : null}

        {isLive && !liveOn && !live.problem ? (
          <div className="max-w-md rounded-2xl border border-white/20 bg-white/10 px-4 py-3 text-center text-sm text-white/90">
            <p className="font-medium">Mode Live (GPT-Live)</p>
            <p className="mt-1 text-white/70">Percakapan dua arah seperti di webapp Hermes: suara dari model GPT-Live, semua permintaan dikerjakan Hermes di sesi chat ini. Sesi live berbayar sekitar $0,05 per menit (ditagih ke kunci OpenAI di Hermes), berhenti otomatis setelah 2 menit hening atau 15 menit.</p>
            <button type="button" onClick={live.start} disabled={!sessionId} className="mt-3 rounded-full bg-brand-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-40">
              Mulai Live
            </button>
          </div>
        ) : null}
        {isLive && live.confirm ? (
          <div role="alertdialog" aria-label="Lanjutkan Mode Live?" className="max-w-md rounded-2xl border border-amber-400/50 bg-amber-900/40 px-4 py-3 text-center text-sm text-amber-50">
            {live.confirm === 'max' ? 'Sesi live hampir mencapai batas 15 menit. Lanjutkan 15 menit lagi (tetap berbayar)?' : 'Tidak ada percakapan beberapa saat. Sesi akan berhenti otomatis untuk menghemat biaya.'}
            <div className="mt-2 flex justify-center gap-2">
              <button type="button" onClick={live.continueSession} className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-ink-950 hover:bg-white/90">
                Lanjutkan
              </button>
              <button type="button" onClick={live.stop} className="rounded-lg bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20">
                Akhiri sekarang
              </button>
            </div>
          </div>
        ) : null}
        {session.problem ? (
          <div role="alert" className="max-w-xl rounded-xl border border-brand-400/40 bg-brand-900/50 px-4 py-3 text-center text-sm text-brand-100">
            {session.problem}
            <div className="mt-2 flex justify-center gap-2">
              <button type="button" onClick={session.retry} className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-ink-950 hover:bg-white/90">
                {isLive ? 'Mulai Live lagi' : 'Coba lagi'}
              </button>
              {isLive ? null : (
                <button type="button" onClick={() => setTyping(true)} className="rounded-lg bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20">
                  Ketik saja
                </button>
              )}
            </div>
          </div>
        ) : null}
        {cam.error ? (
          <div role="alert" className="max-w-xl rounded-xl bg-white/10 px-4 py-2 text-center text-sm text-white/90">
            {cam.error}
          </div>
        ) : null}
        {session.notice ? (
          <div role="status" className="max-w-xl rounded-full bg-white/15 px-4 py-1.5 text-center text-sm">
            {session.notice}
          </div>
        ) : null}

        {/* self-view */}
        {cam.on ? (
          <div className="absolute right-3 top-1 w-28 overflow-hidden rounded-2xl border-2 border-brand-600 bg-black shadow-lg sm:w-40">
            <div className="relative aspect-[3/4] sm:aspect-video">
              {cam.source === 'device' ? (
                <video ref={cam.videoRef} muted playsInline autoPlay className={cn('size-full object-cover', cam.facing === 'user' && '-scale-x-100')} />
              ) : (
                // MJPEG of the home webcam: keeps the server camera open while shown, closes when hidden
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/api/camera/stream" alt="Webcam rumah" className="size-full object-cover" />
              )}
            </div>
            <div className="flex items-center justify-between gap-1 bg-black/70 px-1.5 py-1">
              <button type="button" onClick={switchSource} className="truncate text-[11px] text-white/80 hover:text-white" title="Ganti sumber kamera">
                {cam.source === 'server' ? 'Webcam rumah' : 'Perangkat ini'} ⇄
              </button>
              {cam.source === 'device' && cam.canFlip ? (
                <button type="button" aria-label="Balik kamera depan/belakang" onClick={() => void cam.flip().then(() => update({ ...settings, facing: cam.facing === 'user' ? 'environment' : 'user' }))} className="text-white/80 hover:text-white">
                  <IconFlip size={16} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* text fallback */}
      {typing && !isLive ? (
        <form onSubmit={submitText} className="mx-auto flex w-full max-w-xl gap-2 px-4 pb-2">
          <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ketik pesan ke Hermes…" aria-label="Ketik pesan ke Hermes" className="min-h-11 flex-1 rounded-full border border-white/20 bg-white/10 px-4 text-base text-white placeholder:text-white/40 focus:border-brand-400 focus:outline-none" maxLength={4000} />
          <button type="submit" disabled={!draft.trim()} className="rounded-full bg-brand-600 px-5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">
            Kirim
          </button>
        </form>
      ) : null}

      {/* controls */}
      <div className="flex items-center justify-center gap-3 px-3 pb-5 pt-2 sm:gap-5">
        <Round label={state.muted ? 'Nyalakan mikrofon (M)' : 'Matikan mikrofon (M)'} active={state.muted} onClick={() => session.setMuted(!state.muted)}>
          {state.muted ? <IconMicOff /> : <IconMic size={20} />}
        </Round>
        <Round label={cam.on ? 'Matikan kamera (C)' : 'Nyalakan kamera (C)'} active={cam.on} onClick={toggleCamera}>
          {cam.on ? <IconCamera size={20} /> : <IconCameraOff />}
        </Round>
        {isLive ? (
          <Round big label={liveOn ? 'Akhiri sesi live' : 'Mulai Live'} danger={liveOn} onClick={liveOn ? live.stop : live.start} disabled={!liveOn && !sessionId}>
            {liveOn ? <IconPhoneOff /> : <IconMic size={30} />}
          </Round>
        ) : (
        <Round
          big
          label="Tahan untuk bicara (Spasi)"
          onPointerDown={(e: React.PointerEvent) => {
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
            session.pttDown();
          }}
          onPointerUp={() => session.pttUp()}
          onPointerCancel={() => session.pttUp()}
          onContextMenu={(e: React.MouseEvent) => e.preventDefault()}
          style={{ touchAction: 'none' }}
        >
          <IconMic size={30} />
        </Round>
        )}
        {isLive ? null : (
          <Round label="Ketik pesan (K)" active={typing} onClick={() => setTyping((t) => !t)}>
            <IconKeyboard />
          </Round>
        )}
        <Round label="Akhiri percakapan suara" danger onClick={onClose}>
          <IconPhoneOff />
        </Round>
      </div>

      <VoiceSettingsDialog open={showSettings} onClose={() => setShowSettings(false)} settings={settings} onChange={update} />
    </div>
  );
}

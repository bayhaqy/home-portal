// Turn state machine for Mode Suara (pure, no imports; unit-tested).
//
// idle -> listening -> thinking -> speaking -> listening ...
// The reducer only tracks WHAT phase the call is in; side effects (start STT, cancel TTS, POST run) live in
// useVoiceSession and are derived from transitions + the helpers below.

export type Phase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface VoiceState {
  phase: Phase;
  muted: boolean;
  /** A run started by this call is still active on the server. */
  runActive: boolean;
  /** The owner is currently talking (interim speech seen / level above threshold). */
  hearing: boolean;
}

export type VoiceEvent =
  | { type: 'START' }
  | { type: 'STOP' }
  | { type: 'ERROR' }
  | { type: 'MUTE'; on: boolean }
  | { type: 'HEARING'; on: boolean }
  | { type: 'UTTERANCE_SENT' } // a turn was posted (run active)
  | { type: 'SPEAK_START' }
  | { type: 'SPEAK_IDLE' } // TTS queue drained
  | { type: 'RUN_END' }
  | { type: 'BARGE_IN' };

export const initialState: VoiceState = { phase: 'idle', muted: false, runActive: false, hearing: false };

export function reduce(s: VoiceState, e: VoiceEvent): VoiceState {
  switch (e.type) {
    case 'START':
      return s.phase === 'idle' || s.phase === 'error' ? { ...initialState, muted: s.muted, phase: 'listening' } : s;
    case 'STOP':
      return { ...initialState, muted: s.muted };
    case 'ERROR':
      return { ...s, phase: 'error', hearing: false };
    case 'MUTE':
      return { ...s, muted: e.on, hearing: e.on ? false : s.hearing };
    case 'HEARING':
      return s.phase === 'idle' || s.phase === 'error' ? s : { ...s, hearing: e.on };
    case 'UTTERANCE_SENT':
      return s.phase === 'idle' || s.phase === 'error' ? s : { ...s, phase: 'thinking', runActive: true, hearing: false };
    case 'SPEAK_START':
      return s.phase === 'idle' || s.phase === 'error' ? s : { ...s, phase: 'speaking' };
    case 'SPEAK_IDLE':
      if (s.phase !== 'speaking') return s;
      return { ...s, phase: s.runActive ? 'thinking' : 'listening' };
    case 'RUN_END':
      if (!s.runActive) return s;
      return { ...s, runActive: false, phase: s.phase === 'thinking' ? 'listening' : s.phase };
    case 'BARGE_IN':
      return s.phase === 'speaking' ? { ...s, phase: s.runActive ? 'thinking' : 'listening', hearing: true } : s;
    default:
      return s;
  }
}

export type BargeMode = 'off' | 'level' | 'headphones';

/**
 * Should the speech recognizer be running? While Hermes speaks it is paused (to avoid transcribing the
 * speaker output) unless the owner uses headphones.
 */
export function recognizerShouldRun(s: VoiceState, bargeMode: BargeMode): boolean {
  if (s.muted || s.phase === 'idle' || s.phase === 'error') return false;
  if (s.phase === 'speaking') return bargeMode === 'headphones';
  return true;
}

/** Should the mic level monitor trigger barge-in (stop TTS when the owner talks over it)? */
export function levelBargeActive(s: VoiceState, bargeMode: BargeMode): boolean {
  return s.phase === 'speaking' && !s.muted && bargeMode === 'level';
}

/**
 * How a finished utterance is sent (SendMode of /api/hermes/runs).
 * - run still streaming its answer (we were speaking) -> interrupt (stop it, start the new turn)
 * - run busy with tools (thinking) -> steer (adds to the work in progress)
 * - nothing active -> auto (a new run)
 */
export function sendModeFor(s: VoiceState): 'auto' | 'steer' | 'interrupt' {
  if (!s.runActive) return 'auto';
  return s.phase === 'speaking' ? 'interrupt' : 'steer';
}

/** UI label per phase (Indonesian). */
export function phaseLabel(s: VoiceState): string {
  if (s.phase === 'error') return 'Bermasalah';
  if (s.phase === 'idle') return 'Siap';
  if (s.muted) return 'Mikrofon dimatikan';
  if (s.phase === 'speaking') return 'Berbicara';
  if (s.phase === 'thinking') return 'Berpikir';
  return s.hearing ? 'Mendengarkan…' : 'Mendengarkan';
}

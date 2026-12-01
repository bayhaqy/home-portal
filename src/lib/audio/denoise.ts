'use client';

/**
 * Reusable microphone noise suppression for the browser.
 *
 *   const mic = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(mode) });
 *   const dn = await createDenoisedStream(mic, { mode });
 *   use(dn.stream);          // MediaStream with the processed audio (recorder, WebRTC, WebSocket PCM, <audio>...)
 *   dn.stop();               // releases the nodes this module created (NOT the tracks of `mic`; the caller owns those)
 *
 * Modes
 *   'off'      no processing at all (echo cancellation + auto gain only, see micConstraints).
 *   'standard' the browser's own noiseSuppression (a constraint, so `createDenoisedStream` returns the input).
 *   'strong'   RNNoise (neural, WASM, vendored in /public/audio) in an AudioWorklet at 48 kHz, 10 ms latency,
 *              roughly 2-4 % of one phone core. If AudioWorklet/WASM is unavailable or fails, it falls back to
 *              'standard' and reports `fallback: true` + `error` (the stream still works).
 *
 * The module only depends on same-origin files (/audio/denoise-worklet.js, /audio/rnnoise.wasm) and needs the
 * CSP `script-src 'wasm-unsafe-eval'`. Not tied to the camera page: the Hermes voice mode can adopt it as is.
 */

export type DenoiseMode = 'off' | 'standard' | 'strong';
export const DENOISE_MODES: { id: DenoiseMode; label: string; hint: string }[] = [
  { id: 'off', label: 'Mati', hint: 'Suara apa adanya.' },
  { id: 'standard', label: 'Standar', hint: 'Peredam bising bawaan browser.' },
  { id: 'strong', label: 'Kuat', hint: 'RNNoise (jaringan saraf, jalan di perangkat ini). Menghapus kipas, ketikan, dan dengung.' },
];

const KEY = 'home.audio.denoise';
const WORKLET_URL = '/audio/denoise-worklet.js?v=1';
const WASM_URL = '/audio/rnnoise.wasm?v=1';
const RNNOISE_RATE = 48000;

export const isDenoiseMode = (v: unknown): v is DenoiseMode => v === 'off' || v === 'standard' || v === 'strong';

/** Remembered choice (localStorage, never throws). Default: 'standard'. */
export function loadDenoiseMode(): DenoiseMode {
  try {
    const v = window.localStorage.getItem(KEY);
    return isDenoiseMode(v) ? v : 'standard';
  } catch {
    return 'standard';
  }
}

export function saveDenoiseMode(m: DenoiseMode): void {
  try {
    window.localStorage.setItem(KEY, m);
  } catch {
    /* private mode / blocked storage: the choice just is not remembered */
  }
}

/** getUserMedia audio constraints for a mode. 'strong' turns the browser's suppressor off so the two do not stack. */
export function micConstraints(mode: DenoiseMode, deviceId?: string): MediaTrackConstraints {
  return {
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: mode === 'standard',
    channelCount: 1,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
}

export interface DenoiseLevels {
  /** 0..1 (-60..0 dBFS) before and after RNNoise; `input` is null when no processing runs. */
  input: number | null;
  output: number;
}

export interface DenoisedStream {
  stream: MediaStream;
  /** the mode that is really running (differs from the request after a fallback) */
  mode: DenoiseMode;
  fallback: boolean;
  error?: string;
  /** level callback for a meter that shows the effect (only fires for 'strong') */
  onLevel(cb: ((l: DenoiseLevels) => void) | null): void;
  stop(): void;
}

type ACtor = typeof AudioContext;
const audioCtor = (): ACtor | null => (typeof window === 'undefined' ? null : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: ACtor }).webkitAudioContext ?? null));
const frac = (db: number) => (Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0);

let wasmBytes: Promise<ArrayBuffer> | null = null;
function loadWasm(): Promise<ArrayBuffer> {
  if (!wasmBytes) {
    wasmBytes = fetch(WASM_URL, { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error(`rnnoise.wasm ${r.status}`);
        return r.arrayBuffer();
      })
      .catch((e) => {
        wasmBytes = null;
        throw e;
      });
  }
  return wasmBytes;
}

/** True when the browser can run the 'strong' mode (AudioWorklet + WebAssembly). */
export function strongSupported(): boolean {
  const AC = audioCtor();
  return !!AC && typeof AudioWorkletNode !== 'undefined' && typeof WebAssembly !== 'undefined' && typeof AC.prototype.createMediaStreamDestination === 'function';
}

/** Falling back from 'strong': the capture had the browser suppressor off, so turn it on again (best effort). */
function enableBrowserSuppression(input: MediaStream): void {
  for (const t of input.getAudioTracks()) void t.applyConstraints({ noiseSuppression: true }).catch(() => {});
}

const passthrough = (input: MediaStream, mode: DenoiseMode, fallback = false, error?: string): DenoisedStream => (fallback && enableBrowserSuppression(input), { stream: input, mode, fallback, error, onLevel() {}, stop() {} });

export async function createDenoisedStream(input: MediaStream, opts: { mode: DenoiseMode }): Promise<DenoisedStream> {
  const want = opts.mode;
  if (want !== 'strong') return passthrough(input, want);
  const AC = audioCtor();
  if (!strongSupported() || !AC) return passthrough(input, 'standard', true, 'Peredam bising Kuat tidak didukung browser ini; memakai Standar.');
  let ctx: AudioContext | null = null;
  try {
    const wasm = await loadWasm();
    ctx = new AC({ sampleRate: RNNOISE_RATE, latencyHint: 'interactive' });
    if (ctx.sampleRate !== RNNOISE_RATE) throw new Error(`sample rate ${ctx.sampleRate}`);
    await ctx.audioWorklet.addModule(WORKLET_URL);
    const src = ctx.createMediaStreamSource(input);
    const node = new AudioWorkletNode(ctx, 'rnnoise-denoise', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { wasm: wasm.slice(0) } });
    const dest = ctx.createMediaStreamDestination();
    let cb: ((l: DenoiseLevels) => void) | null = null;
    let broken = '';
    node.port.onmessage = (e: MessageEvent<{ t: string; i?: number; o?: number; m?: string }>) => {
      const d = e.data;
      if (d?.t === 'lv' && cb) cb({ input: frac(d.i ?? -90), output: frac(d.o ?? -90) });
      else if (d?.t === 'err') broken = d.m || 'rnnoise';
    };
    src.connect(node);
    node.connect(dest);
    await ctx.resume();
    // the worklet reports a WASM start failure right after construction; if so, use the browser's suppressor instead
    await new Promise((r) => setTimeout(r, 60));
    if (broken) throw new Error(broken);
    const c = ctx;
    return {
      stream: dest.stream,
      mode: 'strong',
      fallback: false,
      onLevel(f) {
        cb = f;
      },
      stop() {
        cb = null;
        try {
          src.disconnect();
          node.disconnect();
          node.port.close();
        } catch {
          /* already torn down */
        }
        void c.close().catch(() => {});
      },
    };
  } catch (e) {
    if (ctx) void ctx.close().catch(() => {});
    return passthrough(input, 'standard', true, `Peredam bising Kuat gagal dimulai (${e instanceof Error ? e.message : 'error'}); memakai Standar.`);
  }
}

'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionGate } from '../../../server/camera-motion';
import { api, uploadBlob } from './client';
import type { CameraZone } from '@/lib/camera';
import type { CameraSettings } from './client';
import { useCameraStatus, useDeviceCamera, useWakeLock } from './hooks';
import { type EffectId } from './effects';
import EffectCarousel from './EffectCarousel';
import FacesSheet from './FacesSheet';
import { useDeviceFaces, useServerFaceWatch } from './faces-hooks';
import SettingsSheet from './SettingsSheet';
import Stage, { type Analysis, type FrameEl, type StageHandle } from './Stage';
import Timeline from './Timeline';
import ZoneEditor from './ZoneEditor';
import { Ic } from './Ic';
import { MicChip, MicPanel, MicStageButton } from './MicControl';
import { useDeviceMic, useServerListen, useTalk } from './mic-hooks';
import { TalkChip, TalkPanel } from './TalkPanel';
import { loadDenoiseMode, saveDenoiseMode, type DenoiseMode } from '@/lib/audio/denoise';

type Source = 'server' | 'device';
const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const PREFS = 'camera.prefs.v1';

interface Prefs {
  source: Source;
  effect: EffectId;
  hud: boolean;
  box: boolean;
  heat: boolean;
  bake: boolean;
  faces: boolean;
}
const DEFAULT_PREFS: Prefs = { source: 'server', effect: 'normal', hud: true, box: true, heat: false, bake: true, faces: true };

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS);
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

const RecTimer = memo(function RecTimer({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="tabular-nums">
      {String(Math.floor(s / 60)).padStart(2, '0')}:{String(s % 60).padStart(2, '0')}
    </span>
  );
});

function Meter({ score }: { score: number }) {
  const lit = Math.min(14, Math.ceil(Math.min(1, score / 12) * 14));
  return (
    <div className="pointer-events-none absolute top-14 right-3 z-10 flex h-24 flex-col-reverse gap-[3px]" aria-label={`Tingkat gerakan ${score.toFixed(1)} persen`} role="img">
      {Array.from({ length: 14 }, (_, i) => (
        <span key={i} className={`h-[5px] w-3 rounded-sm transition-colors duration-150 ${i < lit ? (i > 9 ? 'bg-brand-500 shadow-[0_0_6px_rgba(239,68,68,.9)]' : i > 5 ? 'bg-brand-300' : 'bg-white/90') : 'bg-white/15'}`} />
      ))}
    </div>
  );
}

function RoundBtn({ label, caption, on, onClick, children, size = 'md', tone = 'glass', disabled }: { label: string; caption?: string; on?: boolean; onClick: () => void; children: React.ReactNode; size?: 'sm' | 'md'; tone?: 'glass' | 'red'; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="group flex min-w-12 flex-col items-center gap-1 disabled:opacity-40"
    >
      <span
        className={`flex items-center justify-center rounded-full text-white backdrop-blur-md transition active:scale-90 ${size === 'sm' ? 'h-11 w-11' : 'h-12 w-12'} ${on || tone === 'red' ? 'bg-brand-600 shadow-lg shadow-brand-600/40' : 'bg-white/15 group-hover:bg-white/25'}`}
      >
        {children}
      </span>
      {caption && <span className="text-[10px] font-semibold text-white/85">{caption}</span>}
    </button>
  );
}

function Toggle({ on, onClick, icon, children }: { on: boolean; onClick: () => void; icon: string; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${on ? 'bg-brand-600 text-white' : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'}`}>
      <Ic name={icon} className="h-4 w-4" />
      {children}
    </button>
  );
}

export default function CameraClient() {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [hydrated, setHydrated] = useState(false);
  const [status, setStatus] = useCameraStatus();
  const dev = useDeviceCamera();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [watching, setWatching] = useState(false);
  const [denoise, setDenoiseState] = useState<DenoiseMode>('standard');
  const [holdOpen, setHoldOpen] = useState(false);
  const devMic = useDeviceMic(denoise);
  const talk = useTalk(denoise);
  const listen = useServerListen();
  const [micBusy, setMicBusy] = useState(false);
  const [heat, setHeat] = useState<number[] | null>(null);
  const [zoneEdit, setZoneEdit] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [facesOpen, setFacesOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);
  const [eventsKey, setEventsKey] = useState(0);
  const [flash, setFlash] = useState(false);
  const [busy, setBusy] = useState('');
  const [local, setLocal] = useState<{ since: number; kind: 'manual' | 'motion' } | null>(null);
  const [localArmed, setLocalArmed] = useState(false);
  const [localScore, setLocalScore] = useState(0);
  const stage = useRef<StageHandle>(null);
  const shell = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { source, effect } = prefs;
  const setPref = useCallback(<K extends keyof Prefs>(k: K, v: Prefs[K]) => setPrefs((p) => ({ ...p, [k]: v })), []);

  // ----- face recognition (whitelist). Runs only while the overlay is on, or armed with motion. -----
  const facesReady = !!status?.settings.faces && !!status.faces.available;
  useServerFaceWatch(source === 'server' && watching && !!status?.running && prefs.faces && facesReady);
  const devFaces = useDeviceFaces(dev.video, source === 'device' && dev.active && facesReady && (prefs.faces || (localArmed && !!local)), localArmed);
  const faceItems = prefs.faces && facesReady ? (source === 'server' ? (status?.faces.active ? status.faces.items : null) : devFaces.items) : null;

  useEffect(() => {
    // localStorage is only readable in the browser: hydrate after the first paint
    const t = setTimeout(() => {
      setPrefs(loadPrefs());
      setHydrated(true);
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    } catch {
      /* private mode: preferences just are not remembered */
    }
  }, [prefs, hydrated]);

  const say = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), err ? 6000 : 3200);
  }, []);
  const bump = useCallback(() => setEventsKey((k) => k + 1), []);
  const fail = useCallback((e: unknown) => say(e instanceof Error ? e.message : 'Terjadi kesalahan', true), [say]);

  // ----- server feed: the <img> only has a src while the user is watching -----
  // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
  useEffect(() => {
    if (!img) return;
    // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
    if (watching && source === 'server') img.src = `/api/camera/stream?t=${Date.now()}`;
    else img.src = GIF; // swapping the source cancels the stream request, so the server can stop ffmpeg
  }, [img, watching, source]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    if (source !== 'server' && watching) setWatching(false);
    if (source !== 'device' && dev.active) dev.stop();
    if (source !== 'device' && devMic.on) devMic.stop();
    if (source !== 'server' && listen.on) listen.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // drop the stream when the tab has been hidden a while (nobody is watching)
  const hiddenAt = useRef(0);
  useEffect(() => {
    const vis = () => {
      if (document.hidden) hiddenAt.current = Date.now();
      else if (hiddenAt.current && Date.now() - hiddenAt.current > 15000) {
        hiddenAt.current = 0;
        if (watching) {
          setWatching(false);
          say('Siaran dihentikan karena tab tidak aktif.');
        }
      }
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [watching, say]);

  useEffect(() => {
    if (prefs.heat && !heat) api.heatmap(7).then((h) => setHeat(h.grid)).catch(() => {});
  }, [prefs.heat, heat]);

  // ----- derived state -----
  const settings: CameraSettings | undefined = status?.settings;
  const serverRec = status?.recording ?? null;
  const rec = local ?? (serverRec ? { since: serverRec.since, kind: serverRec.kind } : null);
  const armed = source === 'server' ? !!status?.armed : localArmed;
  const live = source === 'server' ? watching && !!status?.running : dev.active;
  const el: FrameEl | null = source === 'server' ? img : dev.video;
  const score = source === 'server' ? (status?.motion.score ?? 0) : localScore;
  const fxOn = effect !== 'normal' || prefs.hud || prefs.heat;
  const bakeNow = source === 'device' || (prefs.bake && fxOn && watching);
  const detect = useMemo(
    () => ({ enabled: source === 'device' && dev.active, sensitivity: settings?.sensitivity ?? 60, minArea: settings?.minArea ?? 0.8, zones: settings?.zones ?? [] }),
    [source, dev.active, settings?.sensitivity, settings?.minArea, settings?.zones],
  );

  // ----- client-side recording (browser source, or the server feed with effects baked in) -----
  const recRef = useRef<{ stop(): Promise<{ blob: Blob; durationSec: number } | null> } | null>(null);
  const peak = useRef(0);
  const localRef = useRef(local);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  localRef.current = local;
  const recAudio = useRef(false);

  const startLocal = useCallback(
    async (kind: 'manual' | 'motion') => {
      if (recRef.current) return;
      // audio comes from the mic the user switched on (device) or the live-listen feed (server); never opened silently here
      const cand = source === 'device' ? devMic.stream.current : listen.stream.current;
      const audio = cand && cand.getAudioTracks().some((t) => t.readyState === 'live') ? cand : null;
      const h = stage.current?.startRecord(audio);
      if (!h) {
        say('Browser ini tidak mendukung perekaman dari kanvas.', true);
        return;
      }
      recAudio.current = !!audio;
      recRef.current = h;
      peak.current = 0;
      devFaces.seen.current.people.clear();
      devFaces.seen.current.unknown.clear();
      setLocal({ since: Date.now(), kind });
    },
    [source, say, devFaces.seen, devMic.stream, listen.stream],
  );

  const stopLocal = useCallback(async () => {
    const h = recRef.current;
    const meta = localRef.current;
    recRef.current = null;
    setLocal(null);
    if (!h) return;
    const r = await h.stop();
    if (!r || r.durationSec < 1) return;
    try {
      say('Mengunggah rekaman…');
      await uploadBlob(r.blob, { kind: 'clip', src: source === 'server' ? 'server' : 'browser', durationSec: r.durationSec, audio: recAudio.current, score: Math.round(peak.current * 10) / 10, mk: meta?.kind ?? 'manual', people: source === 'device' ? [...devFaces.seen.current.people] : undefined, unknown: source === 'device' ? devFaces.seen.current.unknown.size : undefined });
      say('Rekaman tersimpan di linimasa.');
      bump();
    } catch (e) {
      fail(e);
    }
  }, [source, say, bump, fail, devFaces.seen]);

  const fnRef = useRef({ startLocal, stopLocal });
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  fnRef.current = { startLocal, stopLocal };

  // browser-source motion -> auto recording (same gate/detector logic as the server)
  const gate = useRef(new MotionGate({ hitsToStart: 2, postRollMs: 6000 }));
  const armedRef = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
  armedRef.current = localArmed && source === 'device';
  useEffect(() => {
    gate.current.postRollMs = (settings?.postRollSec ?? 6) * 1000;
  }, [settings?.postRollSec]);
  const lastScoreAt = useRef(0);
  const onAnalysis = useCallback((a: Analysis) => {
    const now = Date.now();
    if (now - lastScoreAt.current > 200) {
      lastScoreAt.current = now;
      setLocalScore(a.score);
    }
    if (!armedRef.current) return;
    peak.current = Math.max(peak.current, a.score);
    const ev = gate.current.update(a.hit, now);
    if (ev === 'start' && !recRef.current) void fnRef.current.startLocal('motion');
    else if (ev === 'end' && localRef.current?.kind === 'motion') void fnRef.current.stopLocal();
  }, []);

  useEffect(() => {
    if (!local) return;
    const iv = setInterval(() => {
      const max = (settings?.maxClipSec ?? 180) * 1000;
      if (Date.now() - local.since > max) {
        const again = local.kind === 'motion' && gate.current.active;
        void fnRef.current.stopLocal().then(() => (again ? fnRef.current.startLocal('motion') : undefined));
      }
    }, 4000);
    return () => clearInterval(iv);
  }, [local, settings?.maxClipSec]);

  useWakeLock(localArmed && source === 'device');
  useEffect(() => {
    if (!dev.active) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      setLocalArmed(false);
      if (recRef.current) void fnRef.current.stopLocal();
    }
  }, [dev.active]);
  useEffect(() => {
    if (!watching && source === 'server' && recRef.current) void fnRef.current.stopLocal();
  }, [watching, source]);
  useEffect(
    () => () => {
      void recRef.current?.stop();
    },
    [],
  );

  // a finished server recording shows up a few seconds after REC ends
  const wasRec = useRef(false);
  useEffect(() => {
    const now = !!serverRec;
    if (wasRec.current && !now) {
      const t = setTimeout(bump, 4500);
      wasRec.current = now;
      return () => clearTimeout(t);
    }
    wasRec.current = now;
  }, [serverRec, bump]);

  // ----- actions -----
  const toggleWatch = async () => {
    if (source === 'server') {
      if (!status?.installed && status) return say('ffmpeg belum terpasang di server (node scripts/install-ffmpeg.js).', true);
      setWatching((w) => !w);
    } else if (dev.active) dev.stop();
    else await dev.start();
  };

  const shutter = async () => {
    if (busy) return;
    setBusy('shutter');
    setFlash(true);
    setTimeout(() => setFlash(false), 180);
    try {
      if (source === 'server' && !(watching && fxOn)) {
        await api.snapshot();
      } else {
        const blob = await stage.current?.snapshotBlob();
        if (!blob) throw new Error('Belum ada gambar untuk difoto.');
        await uploadBlob(blob, { kind: 'snapshot', src: source === 'server' ? 'server' : 'browser' });
      }
      say('Foto tersimpan di linimasa.');
      bump();
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };

  const toggleRecord = async () => {
    if (busy) return;
    setBusy('rec');
    try {
      if (local) await stopLocal();
      else if (serverRec) {
        if (serverRec.kind === 'motion') say('Sedang merekam gerakan otomatis; berhenti sendiri setelah gerakan selesai.');
        else {
          const r = await api.record('stop');
          setStatus(r.status);
          say('Rekaman dihentikan, sedang diproses…');
        }
      } else if (bakeNow) {
        if (!live) throw new Error('Nyalakan kamera dulu.');
        await startLocal('manual');
      } else {
        const r = await api.record('start');
        setStatus(r.status);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };

  const toggleArm = async () => {
    if (source === 'server') {
      try {
        const s = await api.arm(!status?.armed);
        setStatus(s);
        say(s.armed ? 'Siaga aktif: gerakan akan direkam otomatis.' : 'Siaga dimatikan.');
      } catch (e) {
        fail(e);
      }
    } else if (!dev.active) {
      say('Nyalakan kamera perangkat dulu.', true);
    } else {
      gate.current.reset();
      setLocalArmed((v) => !v);
      say(!localArmed ? 'Siaga perangkat aktif. Biarkan tab ini terbuka.' : 'Siaga dimatikan.');
    }
  };

  const saveZones = async (zones: CameraZone[]) => {
    try {
      setStatus(await api.settings({ zones }));
      say('Zona tersimpan.');
      setZoneEdit(false);
    } catch (e) {
      fail(e);
    }
  };

  const fullscreen = () => {
    const n = shell.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    if (!n) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (n.requestFullscreen) void n.requestFullscreen().catch(() => {});
    else n.webkitRequestFullscreen?.();
  };

  // ----- microphone -----
  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
  useEffect(() => setDenoiseState(loadDenoiseMode()), []); // remembered per device (localStorage, try/catch inside)
  const setDenoise = (m: DenoiseMode) => {
    setDenoiseState(m);
    saveDenoiseMode(m);
  };
  const talkOpen = talk.phase === 'ready';
  useEffect(() => {
    if (talk.phase !== 'idle' && status && !status.talk.enabled) talk.stop();
  }, [talk, status]);
  const serverAudio = status?.audio;
  useEffect(() => {
    if (listen.on && serverAudio && !serverAudio.enabled) listen.stop();
  }, [listen, serverAudio]);
  const serverMicLevel = serverAudio?.live ? Math.min(1, Math.max(0, (serverAudio.level + 60) / 60)) : 0;
  const micOn = source === 'device' ? devMic.on : !!serverAudio?.live || listen.on;
  const micLevel = source === 'device' ? devMic.level : serverAudio?.live ? serverMicLevel : listen.level;
  const toggleMic = async () => {
    if (source === 'device') {
      if (devMic.on) devMic.stop();
      else if ((await devMic.start()) === null) say('Mikrofon tidak bisa dinyalakan. Lihat keterangan di bawah layar.', true);
      return;
    }
    if (micBusy) return;
    setMicBusy(true);
    try {
      const next = !serverAudio?.enabled;
      setStatus(await api.settings({ audio: next }));
      say(next ? 'Suara server aktif: mikrofon laptop rumah terbuka saat kamera menyala. Dicatat di log audit.' : 'Suara server dimatikan.');
    } catch (e) {
      fail(e);
    } finally {
      setMicBusy(false);
    }
  };

  const errorText = source === 'server' ? status?.error : dev.error;
  const serverPill = status ? (status.recording ? 'Server merekam' : status.armed ? 'Server siaga' : status.running ? 'Server menyala' : 'Server mati') : '…';

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Kamera</h1>
          <p className="page-sub">Lihat langsung, rekam gerakan otomatis, dan mainkan efeknya.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold sm:inline-flex ${status?.armed || status?.recording ? 'bg-brand-100 text-brand-800' : 'bg-neutral-100 text-neutral-600'}`}>
            <span className={`h-2 w-2 rounded-full ${status?.recording ? 'animate-pulse bg-brand-600' : status?.armed ? 'bg-brand-600' : status?.running ? 'bg-emerald-500' : 'bg-neutral-400'}`} />
            {serverPill}
          </span>
          <div role="group" aria-label="Sumber kamera" className="flex rounded-xl bg-neutral-100 p-1">
            {(
              [
                ['server', 'Server (laptop rumah)', 'server'],
                ['device', 'Perangkat ini', 'phone'],
              ] as const
            ).map(([id, label, icon]) => (
              <button key={id} type="button" aria-pressed={source === id} onClick={() => setPref('source', id)} className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all ${source === id ? 'bg-white text-ink-950 shadow-sm' : 'text-neutral-500 hover:text-ink-950'}`}>
                <Ic name={icon} className="h-4 w-4" />
                <span className="hidden min-[420px]:inline">{label}</span>
                <span className="min-[420px]:hidden">{id === 'server' ? 'Server' : 'Perangkat'}</span>
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* hidden frame sources */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={setImg} alt="" aria-hidden="true" onError={() => { if (watching) { setWatching(false); say('Siaran kamera tidak bisa dibuka.', true); } }} className="pointer-events-none fixed top-0 left-0 h-px w-px opacity-0" />
      <video ref={dev.setVideo} playsInline muted autoPlay aria-hidden="true" className="pointer-events-none fixed top-0 left-0 h-px w-px opacity-0" />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          <div ref={shell} className="rounded-2xl bg-ink-950 [&:fullscreen]:flex [&:fullscreen]:items-center [&:fullscreen]:justify-center [&:fullscreen]:rounded-none">
            <Stage
              el={el}
              live={live}
              effect={effect}
              overlays={{ hud: prefs.hud, heat: prefs.heat, box: prefs.box }}
              heat={heat}
              faces={faceItems}
              // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
              label={source === 'server' ? 'Server rumah' : dev.facing === 'user' ? 'Kamera depan' : 'Kamera belakang'}
              armed={armed}
              recording={!!rec}
              recSince={rec?.since ?? null}
              serverScore={status?.motion.score ?? 0}
              serverBox={status?.motion.box ?? null}
              detect={detect}
              onAnalysis={onAnalysis}
              handleRef={stage}
            >
              {/* poster while off */}
              {!live && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(ellipse_at_center,#2e2e2e_0%,#0a0a0a_70%)] p-6 text-center text-white">
                  <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10 ring-1 ring-white/20">
                    <Ic name="power" className="h-8 w-8" />
                  </span>
                  {/* eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
                  <p className="text-base font-semibold">{source === 'server' ? (watching ? 'Menyambungkan ke kamera server…' : 'Kamera server mati') : dev.active ? 'Menyiapkan kamera…' : 'Kamera perangkat mati'}</p>
                  <p className="max-w-sm text-xs text-neutral-300">
                    {errorText
                      ? errorText
                      : source === 'server'
                        ? status?.armed
                          ? 'Mode Siaga aktif: kamera di laptop menyala dan merekam saat ada gerakan. Siaran baru dikirim ke layar ini setelah Anda menyalakannya.'
                          : 'Kamera di laptop rumah hanya menyala saat Anda menonton atau mode Siaga aktif.'
                        : 'Gambar dari kamera perangkat ini tidak dikirim ke mana pun kecuali Anda merekam atau mengambil foto.'}
                  </p>
                  <button type="button" onClick={toggleWatch} className="btn-primary mt-1 px-6">
                    <Ic name="power" className="h-4 w-4" /> Nyalakan kamera
                  </button>
                </div>
              )}

              {!live && (micOn || talkOpen) && (
                <div className="pointer-events-none absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-white">
                  {micOn && <MicChip level={micLevel} />}
                  {talkOpen && <TalkChip transmitting={talk.transmitting} level={talk.level} />}
                </div>
              )}

              {live && (
                <>
                  <div className="pointer-events-none absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-white">
                    <span className="flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 backdrop-blur">
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-500 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-brand-500" />
                      </span>
                      LIVE
                    </span>
                    {micOn && <MicChip level={micLevel} />}
                    {talkOpen && <TalkChip transmitting={talk.transmitting} level={talk.level} />}
                    {armed && (
                      <span className="flex items-center gap-1 rounded-full bg-brand-600/90 px-2.5 py-1">
                        <Ic name="shield" className="h-3.5 w-3.5" /> SIAGA
                      </span>
                    )}
                    {rec && (
                      <span className="flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-brand-500" />
                        REC <RecTimer since={rec.since} />
                      </span>
                    )}
                  </div>
                  <Meter score={score} />
                </>
              )}

              {/* top-right tools */}
              <div className="absolute top-3 right-3 z-10 flex gap-1.5">
                <button type="button" aria-label="Atur zona gerakan" onClick={() => settings && setZoneEdit(true)} className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/65">
                  <Ic name="zone" className="h-[18px] w-[18px]" />
                </button>
                <button type="button" aria-label="Pengenalan wajah" onClick={() => status && setFacesOpen(true)} className={`flex h-10 w-10 items-center justify-center rounded-full text-white backdrop-blur ${facesReady && prefs.faces ? 'bg-brand-600/90 hover:bg-brand-700' : 'bg-black/45 hover:bg-black/65'}`}>
                  <Ic name="face" className="h-[18px] w-[18px]" />
                </button>
                <button type="button" aria-label="Pengaturan kamera" onClick={() => status && setSettingsOpen(true)} className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/65">
                  <Ic name="gear" className="h-[18px] w-[18px]" />
                </button>
              </div>

              {/* bottom controls */}
              <div className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-3 pt-12 pb-3">
                <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                  <div className="flex items-end gap-2">
                    <RoundBtn label={live ? 'Matikan kamera' : 'Nyalakan kamera'} caption={live ? 'Matikan' : 'Nyalakan'} on={live} onClick={toggleWatch} size="sm">
                      <Ic name="power" />
                    </RoundBtn>
                    <MicStageButton on={source === 'device' ? devMic.on : !!serverAudio?.enabled} level={micLevel} onClick={toggleMic} disabled={micBusy || (source === 'server' && !status)} />
                  </div>
                  <div className="flex items-end gap-3 sm:gap-5">
                    <RoundBtn label={armed ? 'Matikan siaga' : 'Aktifkan siaga (rekam otomatis saat ada gerakan)'} caption="Siaga" on={armed} onClick={toggleArm}>
                      <Ic name="shield" />
                    </RoundBtn>
                    <button type="button" aria-label="Ambil foto" onClick={shutter} disabled={busy === 'shutter'} className="group flex flex-col items-center gap-1 disabled:opacity-60">
                      <span className="flex h-16 w-16 items-center justify-center rounded-full border-[3px] border-white p-1 transition active:scale-90">
                        <span className="h-full w-full rounded-full bg-white transition group-hover:bg-neutral-200" />
                      </span>
                      <span className="text-[10px] font-semibold text-white/85">Foto</span>
                    </button>
                    <RoundBtn label={rec ? 'Hentikan rekaman' : 'Mulai rekam'} caption={rec ? 'Stop' : 'Rekam'} tone="red" on={!!rec} onClick={toggleRecord} disabled={busy === 'rec'}>
                      {rec ? <Ic name="stop" /> : <Ic name="rec" className="h-6 w-6" />}
                    </RoundBtn>
                  </div>
                  <div className="flex items-end justify-end gap-2">
                    {/* eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
                    {source === 'device' && dev.multi && (
                      // eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour
                      <RoundBtn label="Balik kamera depan/belakang" caption="Balik" onClick={dev.flip} size="sm">
                        <Ic name="flip" />
                      </RoundBtn>
                    )}
                    <RoundBtn label="Layar penuh" caption="Penuh" onClick={fullscreen} size="sm">
                      <Ic name="full" />
                    </RoundBtn>
                  </div>
                </div>
              </div>

              <div className={`pointer-events-none absolute inset-0 z-20 bg-white transition-opacity ${flash ? 'opacity-80 duration-0' : 'opacity-0 duration-300'}`} />

              {zoneEdit && settings && <ZoneEditor zones={settings.zones} onSave={saveZones} onCancel={() => setZoneEdit(false)} />}
            </Stage>
          </div>

          {errorText && live && <p className="rounded-xl bg-brand-50 p-3 text-sm text-brand-800">{errorText}</p>}
          {source === 'device' && devFaces.error && <p className="rounded-xl bg-brand-50 p-3 text-sm text-brand-800">{devFaces.error}</p>}

          <MicPanel source={source} dev={devMic} listen={listen} audio={serverAudio} onServerToggle={toggleMic} serverBusy={micBusy} denoise={denoise} onDenoise={setDenoise} />
          <TalkPanel talk={talk} status={status?.talk} denoise={denoise} onDenoise={setDenoise} holdOpen={holdOpen} onHoldOpen={setHoldOpen} />

          <div className="card p-3! sm:p-4!">
            <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="Lapisan tampilan">
              <Toggle on={prefs.hud} onClick={() => setPref('hud', !prefs.hud)} icon="hud">HUD</Toggle>
              <Toggle on={prefs.box} onClick={() => setPref('box', !prefs.box)} icon="box">Kotak gerak</Toggle>
              <Toggle on={prefs.faces && facesReady} onClick={() => (facesReady ? setPref('faces', !prefs.faces) : setFacesOpen(true))} icon="face">Wajah</Toggle>
              <Toggle on={prefs.heat} onClick={() => setPref('heat', !prefs.heat)} icon="heat">Peta panas 7 hari</Toggle>
              {source === 'server' && <Toggle on={prefs.bake} onClick={() => setPref('bake', !prefs.bake)} icon="rec">Efek ikut direkam</Toggle>}
            </div>
            <EffectCarousel value={effect} onChange={(id) => setPref('effect', id)} el={el} live={live} />
            {source === 'server' && fxOn && prefs.bake && watching && <p className="mt-1 text-xs text-neutral-500">Rekaman dan foto dari layar ini membawa efek dan HUD (dikirim dari browser, kualitas sama dengan siaran).</p>}
          </div>
        </div>

        <Timeline refreshKey={eventsKey} onChanged={bump} />
      </div>

      {settingsOpen && status && (
        <SettingsSheet
          status={status}
          onClose={() => setSettingsOpen(false)}
          onSaved={setStatus}
          onZones={() => {
            setSettingsOpen(false);
            setZoneEdit(true);
          }}
        />
      )}

      {/* eslint-disable-next-line react-hooks/refs -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
      {facesOpen && status && <FacesSheet status={status} source={source} deviceVideo={dev.video} onClose={() => setFacesOpen(false)} onSaved={setStatus} onToast={say} />}

      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
        {toast && <div className={`pointer-events-auto rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-lg ${toast.err ? 'bg-brand-700' : 'bg-ink-950'}`}>{toast.msg}</div>}
      </div>
    </div>
  );
}

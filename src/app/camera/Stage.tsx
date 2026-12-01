'use client';

// The viewport: draws the live source through the selected effect on a canvas, with HUD / heatmap /
// motion-box overlays baked in (so "record with effects" captures them), crossfades between effects,
// runs the shared motion detector for the browser source and the privacy effect, and exposes
// snapshot + canvas recording to the parent.
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { MotionDetector } from '../../../server/camera-motion';
import type { CameraZone, FaceItem } from '@/lib/camera';
import { createEffect, drawBox, drawFace, drawHeat, drawHud, FaceSmoother, type Effect, type EffectId } from './effects';
import { pickMime } from './client';

export type FrameEl = HTMLImageElement | HTMLVideoElement;

export interface Analysis {
  score: number;
  hit: boolean;
  box: number[] | null;
  cells: Uint8Array;
}

export interface StageHandle {
  snapshotBlob(): Promise<Blob | null>;
  startRecord(audio?: MediaStream | null): { stop(): Promise<{ blob: Blob; durationSec: number } | null> } | null;
}

export interface StageProps {
  el: FrameEl | null;
  live: boolean;
  effect: EffectId;
  overlays: { hud: boolean; heat: boolean; box: boolean };
  heat: number[] | null;
  /** latest face labels (normalised boxes) or null when the overlay is off */
  faces?: FaceItem[] | null;
  label: string;
  armed: boolean;
  recording: boolean;
  recSince: number | null;
  /** score/box reported by the server (used when the client detector is off) */
  serverScore: number;
  serverBox: number[] | null;
  detect: { enabled: boolean; sensitivity: number; minArea: number; zones: CameraZone[] };
  onAnalysis?: (a: Analysis) => void;
  handleRef: Ref<StageHandle>;
  children?: ReactNode;
}

function srcSize(el: FrameEl): { w: number; h: number } {
  return el instanceof HTMLVideoElement ? { w: el.videoWidth, h: el.videoHeight } : { w: el.naturalWidth, h: el.naturalHeight };
}

const ease = (t: number) => t * t * (3 - 2 * t);

export default function Stage(props: StageProps) {
  const P = useRef(props);
  P.current = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState(16 / 9);

  const fx = useRef<{ id: EffectId; cur: Effect | null; prev: Effect | null; fadeAt: number }>({ id: 'normal', cur: null, prev: null, fadeAt: 0 });
  const motion = useRef<{ score: number; box: number[] | null; cells: Uint8Array | null; energy: number }>({ score: 0, box: null, cells: null, energy: 0 });

  useImperativeHandle(
    props.handleRef,
    () => ({
      snapshotBlob: () => new Promise((res) => (canvasRef.current ? canvasRef.current.toBlob((b) => res(b), 'image/jpeg', 0.9) : res(null))),
      startRecord: (audio) => {
        const c = canvasRef.current;
        const mime = pickMime();
        if (!c || !mime || typeof c.captureStream !== 'function') return null;
        const stream = c.captureStream(15);
        audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
        const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000 });
        const chunks: BlobPart[] = [];
        const t0 = Date.now();
        rec.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        rec.start(1000);
        return {
          stop: () =>
            new Promise((resolve) => {
              if (rec.state === 'inactive') return resolve(null);
              rec.onstop = () => {
                stream.getVideoTracks().forEach((t) => t.stop());
                resolve(chunks.length ? { blob: new Blob(chunks, { type: mime.split(';')[0] }), durationSec: (Date.now() - t0) / 1000 } : null);
              };
              rec.stop();
            }),
        };
      },
    }),
    [],
  );

  useEffect(() => {
    const el = props.el;
    const canvas = canvasRef.current;
    if (!el || !canvas || !props.live) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    const tmp = document.createElement('canvas');
    const tctx = tmp.getContext('2d')!;
    const small = document.createElement('canvas');
    small.width = 160;
    small.height = 90;
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const gray = new Uint8Array(160 * 90);
    const det = new MotionDetector({ width: 160, height: 90 });
    let cfgKey = '';
    const reducedMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let last = 0;
    let lastDetect = 0;
    let dims = '';
    const smoother = new FaceSmoother();

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 40) return; // ~24 fps is plenty for an 8 fps feed and saves CPU
      const dt = last ? now - last : 40;
      last = now;
      const p = P.current;
      const s = srcSize(el);
      if (s.w < 16 || s.h < 16) return; // not a real frame yet (1px placeholder)
      const cw = Math.min(960, s.w);
      const ch = Math.round((cw * s.h) / s.w);
      if (`${cw}x${ch}` !== dims) {
        dims = `${cw}x${ch}`;
        canvas.width = tmp.width = cw;
        canvas.height = tmp.height = ch;
        setAspect(clamp(cw / ch, 0.5, 2.4));
      }

      // client-side motion detection (browser source, privacy effect, or the live box overlay)
      const needDetect = p.detect.enabled || p.effect === 'privacy' || p.overlays.box;
      if (needDetect && now - lastDetect > 110) {
        lastDetect = now;
        const key = `${p.detect.sensitivity}|${p.detect.minArea}|${JSON.stringify(p.detect.zones)}`;
        if (key !== cfgKey) {
          cfgKey = key;
          det.configure({ sensitivity: p.detect.sensitivity, minArea: p.detect.minArea, zones: p.detect.zones });
        }
        sctx.drawImage(el, 0, 0, 160, 90);
        const px = sctx.getImageData(0, 0, 160, 90).data;
        for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11;
        const r = det.process(gray);
        motion.current.score = r.score;
        motion.current.box = r.box;
        motion.current.cells = r.cells;
        p.onAnalysis?.({ score: r.score, hit: r.hit, box: r.box, cells: r.cells });
      }
      const score = needDetect && p.detect.enabled ? motion.current.score : p.serverScore;
      motion.current.energy += (Math.min(1, score / 8) - motion.current.energy) * 0.15;

      // effect instances + crossfade
      const f = fx.current;
      const reduced = reducedMQ.matches;
      if (f.id !== p.effect || !f.cur) {
        f.prev = reduced ? null : f.cur;
        f.cur = createEffect(p.effect);
        f.id = p.effect;
        f.fadeAt = now;
      }
      const env = { t: now, dt, energy: motion.current.energy, reduced, cells: motion.current.cells };
      f.cur.draw(ctx, el, cw, ch, env);
      if (f.prev) {
        const k = (now - f.fadeAt) / 380;
        if (k >= 1) f.prev = null;
        else {
          f.prev.draw(tctx, el, cw, ch, env);
          ctx.globalAlpha = 1 - ease(k);
          ctx.drawImage(tmp, 0, 0);
          ctx.globalAlpha = 1;
        }
      }

      // overlays
      if (p.overlays.heat && p.heat) drawHeat(ctx, cw, ch, p.heat);
      const box = p.detect.enabled ? motion.current.box : p.serverBox;
      if (p.overlays.box && box) drawBox(ctx, cw, ch, box, now, reduced);
      if (p.faces && p.faces.length) {
        for (const f of smoother.step(p.faces, now)) drawFace(ctx, cw, ch, f.item, f.alpha);
      } else smoother.step([], now);
      if (p.overlays.hud) {
        drawHud(ctx, cw, ch, {
          recording: p.recording,
          recSec: p.recSince ? (Date.now() - p.recSince) / 1000 : 0,
          label: p.label,
          score,
          armed: p.armed,
          now: new Date(),
          t: now,
          reduced,
        });
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [props.el, props.live]);

  return (
    <div className="relative mx-auto overflow-hidden rounded-2xl bg-ink-950 ring-1 ring-black/10" style={{ aspectRatio: String(aspect), width: `min(100%, calc(72dvh * ${aspect}))` }}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full object-contain" width={640} height={360} />
      {props.children}
    </div>
  );
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

'use client';

import { useEffect, useRef } from 'react';
import type { Phase } from './machine';

interface Props {
  /** Polled every frame: 0..1 (mic level while listening, speech pseudo-level while speaking). */
  level: () => number;
  phase: Phase;
  muted: boolean;
  hearing: boolean;
  reducedMotion: boolean;
  className?: string;
}

const RED = '220,38,38';
const SOFT = '248,113,113';

/**
 * The live visual: a red orb whose glow ring wobbles with the real audio level. Listening = calm breathing,
 * hearing = reacts to the mic, thinking = rotating arc, speaking = ring driven by Hermes' voice.
 * Runs a requestAnimationFrame loop only while mounted (the overlay is unmounted when closed).
 */
export function Orb({ level, phase, muted, hearing, reducedMotion, className }: Props) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const live = useRef({ level, phase, muted, hearing });
  useEffect(() => {
    live.current = { level, phase, muted, hearing };
  });

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let w = 0;
    let h = 0;
    let smooth = 0;
    let rot = 0;
    let last = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fit = () => {
      const r = cv.getBoundingClientRect();
      w = Math.max(1, Math.round(r.width));
      h = Math.max(1, Math.round(r.height));
      cv.width = w * dpr;
      cv.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(cv);

    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (reducedMotion && t - last < 100) return;
      const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
      last = t;
      const { level: lv, phase: ph, muted: mu, hearing: hr } = live.current;
      const raw = mu || ph === 'idle' || ph === 'error' ? 0 : lv();
      smooth += (raw - smooth) * (raw > smooth ? 0.35 : 0.12);
      const R = Math.min(w, h) * 0.5;
      const base = R * 0.46;
      const breathe = reducedMotion ? 0 : Math.sin(t / 900) * 0.025;
      const amp = smooth * (ph === 'speaking' ? 0.34 : 0.26);
      const rad = base * (1 + breathe + amp * 0.5);
      const col = mu ? '150,150,160' : ph === 'speaking' ? SOFT : RED;
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);

      // outer glow
      const glow = ctx.createRadialGradient(0, 0, rad * 0.6, 0, 0, R);
      glow.addColorStop(0, `rgba(${col},${0.32 + smooth * 0.4})`);
      glow.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fill();

      // wobbling ring
      const N = 72;
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const wob = reducedMotion ? 0 : Math.sin(a * 5 + t / 260) * Math.sin(a * 3 - t / 410) * amp * base * 0.55;
        const r = rad * 1.16 + wob + (ph === 'speaking' ? Math.sin(a * 9 + t / 120) * smooth * base * 0.12 : 0);
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${col},${hr || ph === 'speaking' ? 0.9 : 0.5})`;
      ctx.lineWidth = 2;
      ctx.stroke();

      // thinking arc
      if (ph === 'thinking' && !mu) {
        rot += dt * (reducedMotion ? 0 : 2.4);
        ctx.beginPath();
        ctx.arc(0, 0, rad * 1.34, rot, rot + Math.PI * 0.55);
        ctx.strokeStyle = `rgba(${SOFT},0.95)`;
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // core
      const core = ctx.createRadialGradient(-rad * 0.3, -rad * 0.35, rad * 0.1, 0, 0, rad);
      core.addColorStop(0, mu ? '#8a8a94' : '#f87171');
      core.addColorStop(0.55, mu ? '#55555c' : '#dc2626');
      core.addColorStop(1, mu ? '#2e2e33' : '#7f1d1d');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [reducedMotion]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

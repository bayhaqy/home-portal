'use client';

// Horizontal effect picker. Each tile is a live thumbnail of the current frame run through that
// effect (low-res, ~2 fps, so it costs next to nothing). Snap-scrolls on touch.
import { useEffect, useRef } from 'react';
import { useT } from '@/lib/i18n/client';
import { createEffect, EFFECT_LIST, type EffectId } from './effects';
import type { FrameEl } from './Stage';

const TW = 120;
const TH = 68;

function Thumb({ id, el, live }: { id: EffectId; el: FrameEl | null; live: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !el || !live) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const fx = createEffect(id);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let last = performance.now();
    const draw = () => {
      const ready = el instanceof HTMLVideoElement ? el.videoWidth > 0 : el.naturalWidth > 0;
      if (!ready || document.hidden) return;
      const now = performance.now();
      try {
        fx.draw(ctx, el, TW, TH, { t: now, dt: now - last, energy: 0.3, reduced, cells: null });
      } catch {
        /* a frame in flight can briefly be undrawable */
      }
      last = now;
    };
    draw();
    const iv = setInterval(draw, reduced ? 2500 : 450);
    return () => clearInterval(iv);
  }, [id, el, live]);
  return <canvas ref={ref} width={TW} height={TH} className="h-full w-full object-cover" />;
}

export default function EffectCarousel({ value, onChange, el, live }: { value: EffectId; onChange: (id: EffectId) => void; el: FrameEl | null; live: boolean }) {
  const t = useT();
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = rail.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    b?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [value]);
  return (
    <div ref={rail} role="radiogroup" aria-label={t('camera.fx.aria')} className="-mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-1 pt-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {EFFECT_LIST.map((f) => {
        const on = f.id === value;
        return (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={on}
            title={t(f.hint)}
            onClick={() => onChange(f.id)}
            className={`group w-[88px] shrink-0 snap-center text-center transition-transform sm:w-[104px] ${on ? '-translate-y-0.5' : ''}`}
          >
            <span className={`relative block aspect-video overflow-hidden rounded-xl bg-ink-900 ring-2 transition-shadow ${on ? 'shadow-lg shadow-brand-600/30 ring-brand-600' : 'ring-transparent group-hover:ring-neutral-300'}`}>
              {live ? <Thumb id={f.id} el={el} live={live} /> : <span className="absolute inset-0 bg-gradient-to-br from-ink-800 to-ink-950" />}
              {on && <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-brand-500 ring-2 ring-white/80" />}
            </span>
            <span className={`mt-1.5 block text-[11px] font-semibold ${on ? 'text-brand-700' : 'text-neutral-600'}`}>{t(f.label)}</span>
          </button>
        );
      })}
    </div>
  );
}

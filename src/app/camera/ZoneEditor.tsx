'use client';

// Draw rectangles on top of the live view. "Watch" = only these areas count for motion;
// "Ignore" = these areas are ignored (trees, a TV, a fan). Coordinates are normalised 0..1.
import { useRef, useState } from 'react';
import type { CameraZone } from '@/lib/camera';
import { useT } from '@/lib/i18n/client';
import { Ic } from './Ic';

export default function ZoneEditor({ zones, onSave, onCancel }: { zones: CameraZone[]; onSave: (z: CameraZone[]) => void; onCancel: () => void }) {
  const t = useT();
  const [list, setList] = useState<CameraZone[]>(zones);
  const [mode, setMode] = useState<'include' | 'exclude'>('exclude');
  const [draft, setDraft] = useState<CameraZone | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  const pt = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const rect = (a: { x: number; y: number }, b: { x: number; y: number }): CameraZone => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), mode });

  return (
    <div className="absolute inset-0 z-30 bg-black/35">
      <div className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-2 bg-gradient-to-b from-black/70 to-transparent p-2.5 text-white">
        <div role="group" aria-label={t('camera.zone.kind')} className="flex rounded-xl bg-black/50 p-1 text-xs font-semibold">
          {(
            [
              ['exclude', t('camera.zone.ignore')],
              ['include', t('camera.zone.watch')],
            ] as const
          ).map(([m, label]) => (
            <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={mode === m} className={`min-h-9 rounded-lg px-3 transition-colors ${mode === m ? (m === 'exclude' ? 'bg-brand-600' : 'bg-emerald-600') : 'text-neutral-300'}`}>
              {label}
            </button>
          ))}
        </div>
        <span className="hidden text-xs text-neutral-200 sm:inline">{t('camera.zone.hint')}</span>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={() => setList([])} className="btn-sm min-h-9 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white hover:bg-white/25">
            {t('camera.zone.clear')}
          </button>
          <button type="button" onClick={onCancel} className="btn-sm min-h-9 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white hover:bg-white/25">
            {t('camera.zone.cancel')}
          </button>
          <button type="button" onClick={() => onSave(list)} className="btn-sm min-h-9 rounded-lg bg-brand-600 px-3 text-xs font-semibold text-white hover:bg-brand-700">
            {t('camera.zone.save')}
          </button>
        </div>
      </div>
      <div
        ref={box}
        className="absolute inset-0 cursor-crosshair touch-none"
        onPointerDown={(e) => {
          start.current = pt(e);
          e.currentTarget.setPointerCapture(e.pointerId);
          setDraft(rect(start.current, start.current));
        }}
        onPointerMove={(e) => {
          if (start.current) setDraft(rect(start.current, pt(e)));
        }}
        onPointerUp={(e) => {
          if (start.current) {
            const z = rect(start.current, pt(e));
            if (z.w > 0.03 && z.h > 0.03) setList((l) => [...l, z].slice(0, 12));
          }
          start.current = null;
          setDraft(null);
        }}
      >
        {[...list, ...(draft ? [draft] : [])].map((z, i) => (
          <div
            key={i}
            className={`absolute rounded-md border-2 ${z.mode === 'exclude' ? 'border-brand-500 bg-brand-600/25' : 'border-emerald-400 bg-emerald-500/20'}`}
            style={{ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%`, backgroundImage: z.mode === 'exclude' ? 'repeating-linear-gradient(45deg, rgba(255,255,255,.18) 0 4px, transparent 4px 10px)' : undefined }}
          >
            <span className="absolute top-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">{z.mode === 'exclude' ? t('camera.zone.ignore') : t('camera.zone.watch')}</span>
            {i < list.length && (
              <button
                type="button"
                aria-label={t('camera.zone.remove')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setList((l) => l.filter((_, j) => j !== i))}
                className="absolute -top-3 -right-3 flex h-8 w-8 items-center justify-center rounded-full bg-black text-white shadow ring-2 ring-white/70"
              >
                <Ic name="close" className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

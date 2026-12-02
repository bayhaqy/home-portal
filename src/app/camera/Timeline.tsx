'use client';

// Event timeline: filters by day / type / source, thumbnails with scrub preview (drag or hover
// across a thumbnail to flick through the clip), full player dialog, download and delete.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtBytes, fmtDay, fmtDur, fmtTime, mediaUrl, typeLabel, type CameraEvent, type CameraPerson } from './client';
import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import { ctag } from './lang';
import { Ic } from './Ic';

const TYPES: { id: string; label: MessageKey }[] = [
  { id: '', label: 'camera.tl.all' },
  { id: 'motion', label: 'camera.tl.motion' },
  { id: 'manual', label: 'camera.tl.manual' },
  { id: 'snapshot', label: 'camera.tl.photo' },
  { id: 'upload', label: 'camera.tl.device' },
];

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`min-h-9 shrink-0 rounded-full px-3.5 text-xs font-semibold transition-colors ${on ? 'bg-ink-950 text-white' : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'}`}>
      {children}
    </button>
  );
}

/** Who was seen in an event: black chips for known people, a red chip for unknown ones. */
function PeopleChips({ ev, onDark = false }: { ev: CameraEvent; onDark?: boolean }) {
  const t = useT();
  if (!ev.people?.length && !ev.unknown && !ev.audio && !ev.trigger) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {(ev.audio || ev.trigger) && (
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${onDark ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-800'}`}>
          <Ic name="mic" className="h-3 w-3" />
          {ev.trigger === 'sound' ? t('camera.tl.sound_trig') : t('camera.tl.with_sound')}
        </span>
      )}
      {ev.people?.slice(0, 4).map((n) => (
        <span key={n} className={`inline-flex max-w-28 items-center gap-1 truncate rounded-full px-2 py-0.5 text-[10px] font-semibold ${onDark ? 'bg-white/20 text-white' : 'bg-ink-950 text-white'}`}>
          <Ic name="face" className="h-3 w-3 shrink-0" />
          <span className="truncate">{n}</span>
        </span>
      ))}
      {(ev.people?.length ?? 0) > 4 && <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[10px] font-semibold text-neutral-700">+{(ev.people?.length ?? 0) - 4}</span>}
      {!!ev.unknown && (
        <span className="inline-flex items-center gap-1 rounded-full bg-brand-600 px-2 py-0.5 text-[10px] font-semibold text-white">
          <Ic name="face" className="h-3 w-3" />
          {t('camera.tl.unknown_n', { n: ev.unknown })}
        </span>
      )}
    </span>
  );
}

function Scrubber({ ev, onOpen }: { ev: CameraEvent; onOpen: () => void }) {
  const t = useT();
  const vid = useRef<HTMLVideoElement>(null);
  const [armed, setArmed] = useState(false);
  const [frac, setFrac] = useState<number | null>(null);
  const isVideo = ev.mediaType === 'mp4' || ev.mediaType === 'webm';
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isVideo || !ev.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    setArmed(true);
    setFrac(f);
    const v = vid.current;
    if (v && v.readyState >= 1 && Number.isFinite(v.duration)) v.currentTime = f * v.duration;
  };
  return (
    <div
      className="relative aspect-video w-28 shrink-0 cursor-pointer touch-pan-y overflow-hidden rounded-lg bg-ink-900 sm:w-32"
      onPointerMove={move}
      onPointerLeave={() => setFrac(null)}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onOpen()}
      aria-label={t('camera.tl.open', { type: typeLabel(ev.type), time: fmtTime(ev.ts) })}
    >
      {ev.hasThumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={mediaUrl(ev.id, 'thumb')} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-neutral-500">
          <Ic name={ev.type === 'snapshot' ? 'image' : 'play'} className="h-7 w-7" />
        </span>
      )}
      {armed && isVideo && (
        <video ref={vid} src={mediaUrl(ev.id)} preload="metadata" muted playsInline className={`absolute inset-0 h-full w-full object-cover transition-opacity ${frac === null ? 'opacity-0' : 'opacity-100'}`} />
      )}
      {frac !== null && <span className="absolute inset-y-0 w-0.5 bg-brand-500 shadow-[0_0_8px_rgba(239,68,68,.9)]" style={{ left: `${frac * 100}%` }} />}
      {ev.duration !== null && ev.type !== 'snapshot' && <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white tabular-nums">{fmtDur(ev.duration)}</span>}
      {ev.live && (
        <span className="absolute top-1 left-1 flex items-center gap-1 rounded bg-brand-600 px-1.5 text-[10px] font-bold text-white">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
          REC
        </span>
      )}
    </div>
  );
}

function Player({ ev, onClose, onDelete }: { ev: CameraEvent; onClose: () => void; onDelete: () => void }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', k);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  const isVideo = ev.mediaType === 'mp4' || ev.mediaType === 'webm';
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/90 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={t('camera.tl.player')} onClick={onClose}>
      <div className="mb-3 flex items-center gap-3 text-white" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {typeLabel(ev.type)} · {new Date(ev.ts).toLocaleString(ctag(), { dateStyle: 'medium', timeStyle: 'short' })}
          </p>
          <p className="text-xs text-neutral-400">
            {ev.source === 'server' ? t('camera.tl.server_cam') : t('camera.tl.device')} · {fmtBytes(ev.bytes)}
            {ev.duration ? ` · ${fmtDur(ev.duration)}` : ''}
            {ev.score !== null && ev.type === 'motion' ? ` · ${t('camera.tl.peak', { n: ev.score.toFixed(1) })}` : ''}
          </p>
          <PeopleChips ev={ev} onDark />
        </div>
        <a href={mediaUrl(ev.id, 'file', true)} className="btn-sm flex min-h-10 items-center gap-1.5 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white hover:bg-white/25">
          <Ic name="download" className="h-4 w-4" /> {t('camera.tl.download')}
        </a>
        <button
          type="button"
          onClick={() => (confirm ? onDelete() : setConfirm(true))}
          className={`btn-sm flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white ${confirm ? 'bg-brand-600 hover:bg-brand-700' : 'bg-white/15 hover:bg-white/25'}`}
        >
          <Ic name="trash" className="h-4 w-4" /> {confirm ? t('camera.tl.confirm_del') : t('camera.tl.delete')}
        </button>
        <button type="button" onClick={onClose} aria-label={t('camera.tl.close')} className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/15 text-white hover:bg-white/25">
          <Ic name="close" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center" onClick={(e) => e.stopPropagation()}>
        {isVideo ? (
          <video src={mediaUrl(ev.id)} controls autoPlay playsInline className="max-h-full max-w-full rounded-xl bg-black" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mediaUrl(ev.id)} alt={t('camera.tl.photo_alt')} className="max-h-full max-w-full rounded-xl object-contain" />
        )}
      </div>
    </div>
  );
}

export default function Timeline({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const t = useT();
  const [day, setDay] = useState('');
  const [type, setType] = useState('');
  const [source, setSource] = useState('');
  const [person, setPerson] = useState('');
  const [people, setPeople] = useState<CameraPerson[]>([]);
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [days, setDays] = useState<{ day: string; count: number }[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<CameraEvent | null>(null);

  const load = useCallback(
    async (append = false, before?: number) => {
      try {
        const r = await api.events({ day, type, source, person: person === '!' ? undefined : person, unknown: person === '!' ? '1' : undefined, before, limit: 24 });
        setEvents((cur) => (append ? [...cur, ...r.events] : r.events));
        setMore(r.hasMore);
        if (r.days) setDays(r.days);
        setErr('');
      } catch (e) {
        setErr(e instanceof Error ? e.message : t('camera.tl.load_failed'));
      } finally {
        setLoading(false);
      }
    },
    [day, type, source, person, t],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setLoading(true);
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    api.people().then((r) => setPeople(r.people.filter((p) => p.samples > 0))).catch(() => {});
  }, [refreshKey]);

  useEffect(() => {
    const iv = setInterval(() => {
      if (!document.hidden) load();
    }, 20000);
    return () => clearInterval(iv);
  }, [load]);

  const groups: { day: string; items: CameraEvent[] }[] = [];
  for (const e of events) {
    const d = new Date(e.ts);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const g = groups[groups.length - 1];
    if (g && g.day === k) g.items.push(e);
    else groups.push({ day: k, items: [e] });
  }

  return (
    <section aria-label={t('camera.tl.aria')} className="card p-4! sm:p-5!">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="card-title">{t('camera.tl.title')}</h2>
        <div className="flex gap-1.5" role="group" aria-label={t('camera.tl.source')}>
          <Chip on={source === ''} onClick={() => setSource('')}>{t('camera.tl.all')}</Chip>
          <Chip on={source === 'server'} onClick={() => setSource('server')}>{t('camera.tl.server')}</Chip>
          <Chip on={source === 'browser'} onClick={() => setSource('browser')}>{t('camera.tl.device')}</Chip>
        </div>
      </div>
      <div className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label={t('camera.tl.day')}>
        <Chip on={day === ''} onClick={() => setDay('')}>{t('camera.tl.all_days')}</Chip>
        {days.map((d) => (
          <Chip key={d.day} on={day === d.day} onClick={() => setDay(d.day)}>
            {fmtDay(d.day)} <span className="opacity-60">{d.count}</span>
          </Chip>
        ))}
      </div>
      <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label={t('camera.tl.kind')}>
        {TYPES.map((ty) => (
          <Chip key={ty.id} on={type === ty.id} onClick={() => setType(ty.id)}>
            {t(ty.label)}
          </Chip>
        ))}
      </div>

      {(people.length > 0 || person) && (
        <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label={t('camera.tl.person')}>
          <Chip on={person === ''} onClick={() => setPerson('')}>{t('camera.tl.all_people')}</Chip>
          <Chip on={person === '!'} onClick={() => setPerson('!')}>{t('camera.tl.unknown')}</Chip>
          {people.map((p) => (
            <Chip key={p.id} on={person === p.name} onClick={() => setPerson(p.name)}>{p.name}</Chip>
          ))}
        </div>
      )}

      {err && <p className="mb-2 rounded-lg bg-brand-50 p-2 text-xs text-brand-800">{err}</p>}
      {loading && !events.length && (
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[4.5rem] animate-pulse rounded-xl bg-neutral-100" />
          ))}
        </div>
      )}
      {!loading && !events.length && !err && (
        <div className="rounded-xl border border-dashed border-neutral-300 p-6 text-center">
          <Ic name="motion" className="mx-auto h-8 w-8 text-neutral-400" />
          <p className="mt-2 text-sm font-semibold text-ink-950">{t('camera.tl.empty')}</p>
          <p className="mt-1 text-xs text-neutral-500">{t('camera.tl.empty_h')}</p>
        </div>
      )}

      <div className="max-h-[60dvh] space-y-4 overflow-y-auto pr-0.5 lg:max-h-[calc(100dvh-14rem)]">
        {groups.map((g) => (
          <div key={g.day}>
            <p className="sticky top-0 z-10 bg-white/95 py-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase backdrop-blur">{fmtDay(g.day)}</p>
            <ul className="space-y-2">
              {g.items.map((e) => (
                <li key={e.id} className="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-2 transition-colors hover:border-brand-300">
                  <Scrubber ev={e} onOpen={() => setOpen(e)} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-950">
                      <span className={`h-2 w-2 rounded-full ${e.type === 'motion' ? 'bg-brand-600' : e.type === 'snapshot' ? 'bg-neutral-400' : 'bg-ink-950'}`} />
                      {typeLabel(e.type)} <span className="font-normal text-neutral-500 tabular-nums">{fmtTime(e.ts)}</span>
                    </p>
                    <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-neutral-500">
                      <Ic name={e.source === 'server' ? 'server' : 'phone'} className="h-3.5 w-3.5" />
                      {e.source === 'server' ? t('camera.tl.server') : t('camera.tl.device')} · {fmtBytes(e.bytes)}
                    </p>
                    <PeopleChips ev={e} />
                    {e.type === 'motion' && e.score !== null && (
                      <span className="mt-1 block h-1 w-full max-w-24 overflow-hidden rounded-full bg-neutral-100" title={t('camera.tl.peak_title', { n: e.score.toFixed(1) })}>
                        <span className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.min(100, 12 + e.score * 5)}%` }} />
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {more && (
          <button type="button" className="btn-outline w-full" onClick={() => load(true, events[events.length - 1]?.id)}>
            {t('camera.tl.more')}
          </button>
        )}
      </div>

      {open && (
        <Player
          ev={open}
          onClose={() => setOpen(null)}
          onDelete={async () => {
            try {
              await api.remove(open.id);
              setOpen(null);
              onChanged();
            } catch (e) {
              setErr(e instanceof Error ? e.message : t('camera.tl.delete_failed'));
              setOpen(null);
            }
          }}
        />
      )}
    </section>
  );
}

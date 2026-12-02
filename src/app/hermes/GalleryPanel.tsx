'use client';
import { Button, Dialog, EmptyState, IconButton, IconCheck, IconEyeOff, IconFile, IconFileText, IconFilm, IconImage, IconPlay, IconTrash, IconVolume, IconX, toast } from '@/components/ui';

// Hermes Workspace "Galeri": images/videos/files Hermes produced in this chat + the camera library
// (feature-detected: absent until the camera package is installed). Masonry grid, filters, lightbox,
// download and "kirim ke chat".
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collectFiles } from './files-collect';
import type { Item } from './lib';
import { GalleryProvider, useLightbox } from './Lightbox';
import { mediaSrc } from './media';
import { fmtBytes, hermesPathOf, removeItems, useLongPress, useSelection, type DelTarget } from './media-delete';
import MediaCleanupSection, { usageLine } from './MediaCleanupSection';
import { DeleteDialog, SelectBar } from './SelectBar';
import { hw, type MediaIndexItem } from './webapp-api';
import { cameraMediaUrl, fmtRel, ws, type CameraItem, type StorageInfo } from './workspace-api';

interface Entry {
  key: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file';
  src: string | null;
  thumb: string | null;
  download: string | null;
  name: string;
  from: 'Hermes' | 'Kamera';
  ts: number | null;
  sub: string;
  chatText: string;
  /** What DELETE would remove on the server; null = not on this laptop (data: URI / remote link): hide only */
  del: DelTarget | null;
}

interface SelProps {
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onLongPress: () => void;
  onDelete: () => void;
}
type TileProps = { e: Entry; onVideo: (e: Entry) => void; onSend: (t: string) => void; sel: SelProps };

import { useT } from '@/lib/i18n/client';
import type { MessageKey } from '@/lib/i18n/core';
import { ht } from './i18n-helper';

const TYPE_LABEL_KEY: Record<string, MessageKey> = { motion: 'hermes.ga.t.motion', manual: 'hermes.ga.t.manual', snapshot: 'hermes.ga.t.snapshot', upload: 'hermes.ga.t.upload' };
const typeLabel = (t: string): string => (TYPE_LABEL_KEY[t] ? ht(TYPE_LABEL_KEY[t]) : t);
const ICON: Record<Entry['kind'], React.ReactNode> = { image: <IconImage size={26} strokeWidth={1.5} />, video: <IconFilm size={26} strokeWidth={1.5} />, audio: <IconVolume size={26} strokeWidth={1.5} />, pdf: <IconFileText size={26} strokeWidth={1.5} />, file: <IconFile size={26} strokeWidth={1.5} /> };

function fmtDur(s: number | null) {
  if (!s) return '';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}

function toEntries(items: Item[], cams: CameraItem[], idx: MediaIndexItem[]): Entry[] {
  const out: Entry[] = [];
  const byKey = new Map<string, Entry>();
  for (const f of collectFiles(items, 200)) {
    const e: Entry = {
      key: `h:${f.ref.slice(0, 160)}:${f.ref.length}`,
      kind: f.kind === 'image' || f.kind === 'video' || f.kind === 'audio' || f.kind === 'pdf' ? f.kind : 'file',
      src: f.src,
      thumb: f.kind === 'image' ? f.src : null,
      download: f.download ?? f.src,
      name: f.name,
      from: 'Hermes',
      ts: null,
      sub: f.source,
      chatText: f.ref.startsWith('data:') ? ht('hermes.ga.view_file', { name: f.name }) : ht('hermes.ga.view_ref', { ref: f.ref }),
      del: hermesPathOf(f.ref) ? { type: 'hermes', path: hermesPathOf(f.ref)! } : null,
    };
    byKey.set(e.key, e);
    out.push(e);
  }
  // Media from OTHER sessions (cross-session index built by the portal from Hermes' own transcripts).
  for (const m of idx) {
    if (!m.kind) continue;
    const key = `h:${m.ref.slice(0, 160)}:${m.ref.length}`;
    const ts = m.ts ? Math.round(m.ts * 1000) : null;
    const have = byKey.get(key);
    if (have) {
      have.ts = have.ts ?? ts;
      if (m.sessionTitle) have.sub = `${have.sub} · ${m.sessionTitle}`;
      continue;
    }
    const src = mediaSrc(m.ref);
    const e: Entry = {
      key,
      kind: m.kind,
      src,
      thumb: m.kind === 'image' ? src : null,
      download: mediaSrc(m.ref, true) ?? src,
      name: m.name,
      from: 'Hermes',
      ts,
      sub: m.sessionTitle || ht('hermes.ga.other_session'),
      chatText: ht('hermes.ga.view_ref', { ref: m.ref }),
      del: hermesPathOf(m.ref) ? { type: 'hermes', path: hermesPathOf(m.ref)! } : null,
    };
    byKey.set(key, e);
    out.push(e);
  }
  for (const c of cams) {
    const isVideo = c.type === 'motion' || c.type === 'manual' || (c.type === 'upload' && c.duration != null);
    const when = new Date(c.ts).toLocaleString(ht('hermes.loc'), { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    out.push({
      key: `c:${c.id}`,
      kind: isVideo && c.hasFile ? 'video' : 'image',
      src: c.hasFile ? cameraMediaUrl(c.id, isVideo ? 'file' : 'file') : c.hasThumb ? cameraMediaUrl(c.id, 'thumb') : null,
      thumb: c.hasThumb ? cameraMediaUrl(c.id, 'thumb') : c.hasFile && !isVideo ? cameraMediaUrl(c.id, 'file') : null,
      download: c.hasFile ? cameraMediaUrl(c.id, 'file', true) : null,
      name: `${typeLabel(c.type)} ${when}`,
      from: 'Kamera',
      ts: c.ts,
      sub: `${c.source === 'browser' ? ht('hermes.ga.dev') : ht('hermes.ga.server')}${c.duration ? ` · ${fmtDur(c.duration)}` : ''}`,
      chatText: ht('hermes.ga.cam_ask', { type: typeLabel(c.type), when, id: c.id }),
      del: { type: 'camera', id: c.id },
    });
  }
  return out.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
}

function Tile(p: TileProps) {
  // Only real images register with the lightbox (hooks cannot be conditional -> separate component).
  return p.e.kind === 'image' && p.e.src ? <ImageTile {...p} /> : <TileView {...p} lbOpen={null} node={null} />;
}

function ImageTile(p: TileProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lb = useLightbox({ src: p.e.src ?? '', download: p.e.download ?? p.e.src ?? '', alt: p.e.name, name: p.e.name }, ref);
  return <TileView {...p} lbOpen={lb.open} node={lb.node} boxRef={ref} />;
}

function TileView({ e, onVideo, onSend, sel, lbOpen, node, boxRef }: TileProps & { lbOpen: (() => void) | null; node: React.ReactNode; boxRef?: React.RefObject<HTMLDivElement | null> }) {
  const tr = useT();
  const [broken, setBroken] = useState(false);
  const { consumed, ...lp } = useLongPress(sel.onLongPress);
  const media = e.thumb && !broken ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={e.thumb} alt={e.name} loading="lazy" className="block w-full object-cover" onError={() => setBroken(true)} />
  ) : (
    <div className="flex aspect-[4/3] items-center justify-center bg-hover text-3xl" aria-hidden="true">
      {ICON[e.kind]}
    </div>
  );
  const open = () => {
    if (consumed()) return; // the click that ends a long-press
    if (sel.selecting) return sel.onToggle();
    if (e.kind === 'image' && e.src && lbOpen) lbOpen();
    else if ((e.kind === 'video' || e.kind === 'audio') && e.src) onVideo(e);
    else if (e.src) window.open(e.src, '_blank', 'noopener,noreferrer');
  };
  return (
    <li className="mb-2.5 break-inside-avoid">
      <div ref={boxRef} className={`group relative overflow-hidden rounded-xl border bg-surface ${sel.selected ? 'border-accent ring-2 ring-accent' : 'border-line'}`}>
        <button type="button" className="relative block w-full text-left" onClick={open} aria-label={sel.selecting ? `${sel.selected ? tr('hermes.ga.unselect') : tr('hermes.ga.select')} ${e.name}` : tr('hermes.ga.open', { name: e.name })} aria-pressed={sel.selecting ? sel.selected : undefined} {...lp}>
          {media}
          {e.kind === 'video' && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/10" aria-hidden="true">
              <span className="flex size-11 items-center justify-center rounded-full bg-surface/90 pl-0.5 text-fg shadow"><IconPlay size={18} /></span>
            </span>
          )}
          {sel.selecting && (
            <span className={`absolute top-2 right-2 flex size-6 items-center justify-center rounded-full border-2 ${sel.selected ? 'border-accent bg-accent text-white' : 'border-white bg-black/30 text-transparent'}`} aria-hidden="true">
              <IconCheck size={14} />
            </span>
          )}
          <span className={`absolute top-2 left-2 rounded-full px-2 py-0.5 text-[10px] font-semibold ${e.from === 'Kamera' ? 'bg-brand-600 text-white' : 'bg-ink-950 text-white'}`}>{e.from === 'Kamera' ? tr('hermes.ga.cam') : e.from}</span>
        </button>
        <div className="space-y-1.5 p-2">
          <div className="truncate text-xs font-semibold text-fg" title={e.name}>{e.name}</div>
          <div className="truncate text-[11px] text-fg-muted">{e.sub}{e.ts ? ` · ${fmtRel(e.ts)}` : ''}</div>
          {!sel.selecting && (
          <div className="flex items-center gap-1">
            {e.download && (
              <a href={e.download} download={e.name} className="btn-outline btn-sm min-h-9 flex-1 justify-center" aria-label={tr('hermes.ga.dl_n', { name: e.name })}>
                {tr('hermes.ga.dl')}
              </a>
            )}
            <button type="button" className="btn-outline btn-sm min-h-9 flex-1 justify-center" onClick={() => onSend(e.chatText)}>
              {tr('hermes.ga.to_chat')}
            </button>
            <IconButton size="sm" variant="ghost" aria-label={e.del ? tr('hermes.ga.del_n', { name: e.name }) : tr('hermes.ga.hide_n', { name: e.name })} icon={e.del ? <IconTrash size={16} /> : <IconEyeOff size={16} />} onClick={sel.onDelete} className={e.del ? 'text-accent' : ''} />
          </div>
          )}
        </div>
      </div>
      {node}
    </li>
  );
}

function VideoSheet({ e, onClose }: { e: Entry; onClose: () => void }) {
  const tr = useT();
  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', k);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-black/90" role="dialog" aria-modal="true" aria-label={e.name}>
      <div className="flex items-center gap-2 px-3 py-2 text-white">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{e.name}</span>
        {e.download && (
          <a href={e.download} download={e.name} className="btn-sm rounded-lg bg-surface/15 px-3 py-2 text-xs font-semibold hover:bg-surface/25">
            {tr('hermes.ga.dl')}
          </a>
        )}
        <button type="button" className="min-h-11 min-w-11 rounded-lg text-lg hover:bg-surface/15" onClick={onClose} aria-label={tr('hermes.ga.close')} autoFocus>
          <IconX size={14} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-2">
        {e.kind === 'audio' ? (
          <audio controls autoPlay src={e.src ?? undefined} className="w-full max-w-md" />
        ) : (
          <video controls autoPlay playsInline src={e.src ?? undefined} className="max-h-full max-w-full rounded-lg bg-black" />
        )}
      </div>
    </div>
  );
}

export default function GalleryPanel({ items, visible, onSendToChat }: { items: Item[]; visible: boolean; onSendToChat: (text: string) => void }) {
  const tr = useT();
  const [cams, setCams] = useState<CameraItem[]>([]);
  const [camAvail, setCamAvail] = useState<boolean | null>(null);
  const [type, setType] = useState<'semua' | 'gambar' | 'video' | 'lain'>('semua');
  const [from, setFrom] = useState<'semua' | 'Hermes' | 'Kamera'>('semua');
  const [when, setWhen] = useState<'semua' | 'hari' | 'minggu'>('semua');
  const [video, setVideo] = useState<Entry | null>(null);
  const [sent, setSent] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [idx, setIdx] = useState<MediaIndexItem[]>([]);
  const [idxState, setIdxState] = useState<'idle' | 'loading' | 'ok' | 'fail'>('idle');
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<Entry[] | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [cleanOpen, setCleanOpen] = useState(false);
  const sel = useSelection();

  const load = useCallback(async () => {
    try {
      const r = await ws<{ available: boolean; items: CameraItem[] }>('/gallery?limit=80');
      setCamAvail(r.available);
      setNowTs(Date.now());
      setCams(r.items);
    } catch {
      setCamAvail(false);
    }
  }, []);
  const loadIdx = useCallback(async () => {
    setIdxState('loading');
    try {
      const r = await hw<{ items: MediaIndexItem[] }>('/_media-index?sessions=15');
      setIdx(r.items);
      setIdxState('ok');
    } catch {
      setIdxState('fail');
    }
  }, []);
  const loadStorage = useCallback(async () => {
    try {
      setStorage(await ws<StorageInfo>('/storage'));
    } catch {
      setStorage(null);
    }
  }, []);
  useEffect(() => {
     
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      void load();
      void loadIdx();
      void loadStorage();
    }
  }, [visible, load, loadIdx, loadStorage]);

  const all = useMemo(() => toEntries(items, cams, idx).filter((e) => !hidden.has(e.key)), [items, cams, idx, hidden]);
  const shown = useMemo(() => {
    const now = nowTs;
    return all.filter((e) => {
      if (from !== 'semua' && e.from !== from) return false;
      if (type === 'gambar' && e.kind !== 'image') return false;
      if (type === 'video' && e.kind !== 'video') return false;
      if (type === 'lain' && (e.kind === 'image' || e.kind === 'video')) return false;
      if (when !== 'semua') {
        if (e.ts == null) return false;
        if (now - e.ts > (when === 'hari' ? 86400_000 : 7 * 86400_000)) return false;
      }
      return true;
    });
  }, [all, from, type, when, nowTs]);

  const chosen = shown.filter((e) => sel.sel.has(e.key));
  const ask = (list: Entry[]) => list.length && setPending(list);
  const confirmDelete = async () => {
    if (!pending) return;
    setDelBusy(true);
    const r = await removeItems(pending.map((e) => ({ key: e.key, del: e.del })));
    setDelBusy(false);
    setPending(null);
    if (r.removed.length) {
      setHidden((h) => new Set([...h, ...r.removed]));
      sel.drop(r.removed);
      const camIds = new Set(pending.filter((e) => e.del?.type === 'camera' && r.removed.includes(e.key)).map((e) => (e.del as { id: number }).id));
      if (camIds.size) setCams((c) => c.filter((x) => !camIds.has(x.id)));
      void loadStorage();
    }
    if (r.outside) toast.error(tr('hermes.ga.out_n', { n: r.outside }), tr('hermes.ga.out_sub'));
    if (r.failed - r.outside > 0) toast.error(tr('hermes.ga.fail_n', { n: r.failed - r.outside }), tr('hermes.ga.fail_sub'));
    if (r.deleted) toast.ok(tr('hermes.ga.del_n_ok', { n: r.deleted }), r.freed ? tr('hermes.ga.freed', { size: fmtBytes(r.freed) }) : undefined);
    else if (r.hidden && !r.failed) toast.info(`${r.hidden} item disembunyikan`);
    if (sel.on && shown.length - r.removed.length <= 0) sel.exit();
  };
  const nDel = pending ? pending.filter((e) => e.del).length : 0;

  const chip = <T extends string>(cur: T, set: (v: T) => void, v: T, label: string) => (
    <button key={v} type="button" role="radio" aria-checked={cur === v} className={`ui-press h-8 shrink-0 rounded-full px-3 text-xs font-medium [@media(pointer:coarse)]:h-10 ${cur === v ? 'bg-fg text-surface' : 'bg-hover text-fg-muted hover:bg-press'}`} onClick={() => set(v)}>
      {label}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="ui-press min-h-8 min-w-0 truncate text-left text-xs text-fg-muted hover:text-fg [@media(pointer:coarse)]:min-h-11" onClick={() => setCleanOpen(true)} aria-label={tr('hermes.ga.open_clean')}>
            {storage ? usageLine(storage) : tr('hermes.ga.cleanup')} · <span className="font-semibold text-fg underline">{tr('hermes.ga.clean')}</span>
          </button>
          <SelectBar on={sel.on} count={chosen.length} total={shown.length} onEnter={() => sel.enter()} onExit={sel.exit} onAll={() => sel.setAll(shown.map((e) => e.key))} onNone={() => sel.setAll([])} onDelete={() => ask(chosen)} busy={delBusy} />
        </div>
        <div className="flex gap-1.5 overflow-x-auto" role="radiogroup" aria-label={tr('hermes.ga.kind')}>
          {chip(type, setType, 'semua', tr('hermes.ga.all'))}
          {chip(type, setType, 'gambar', tr('hermes.ga.img'))}
          {chip(type, setType, 'video', tr('hermes.ga.vid'))}
          {chip(type, setType, 'lain', tr('hermes.ga.files'))}
        </div>
        <div className="flex gap-1.5 overflow-x-auto" role="radiogroup" aria-label={tr('hermes.ga.src_time')}>
          {chip(from, setFrom, 'semua', tr('hermes.ga.all_src'))}
          {chip(from, setFrom, 'Hermes', tr('hermes.ga.hermes_chat'))}
          {camAvail && chip(from, setFrom, 'Kamera', tr('hermes.ga.cam'))}
          <span className="mx-1 w-px shrink-0 bg-press" aria-hidden="true" />
          {chip(when, setWhen, 'semua', tr('hermes.ga.any_time'))}
          {chip(when, setWhen, 'hari', tr('hermes.ga.24h'))}
          {chip(when, setWhen, 'minggu', tr('hermes.ga.7d'))}
        </div>
        {idxState === 'loading' && <p className="text-[11px] text-fg-subtle">{tr('hermes.ga.idx_loading')}</p>}
        {idxState === 'fail' && <p className="text-[11px] text-fg-subtle">{tr('hermes.ga.idx_fail')}</p>}
        {camAvail === false && <p className="text-[11px] text-fg-subtle">{tr('hermes.ga.cam_off')}</p>}
        {sent && <p className="text-xs font-semibold text-emerald-700" role="status">{tr('hermes.ga.sent')}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {shown.length === 0 ? (
          <EmptyState icon={<IconImage size={18} />} title={tr('hermes.ga.empty')}>
            {tr('hermes.ga.empty_hint')}
          </EmptyState>
        ) : (
          <GalleryProvider>
            <ul className="columns-2 gap-2.5 sm:columns-3">
              {shown.map((e) => (
                <Tile
                  key={e.key}
                  e={e}
                  sel={{ selecting: sel.on, selected: sel.sel.has(e.key), onToggle: () => sel.toggle(e.key), onLongPress: () => sel.enter(e.key), onDelete: () => ask([e]) }}
                  onVideo={setVideo}
                  onSend={(t) => {
                    onSendToChat(t);
                    setSent(true);
                    setTimeout(() => setSent(false), 2500);
                  }}
                />
              ))}
            </ul>
          </GalleryProvider>
        )}
      </div>
      {video && <VideoSheet e={video} onClose={() => setVideo(null)} />}
      <DeleteDialog open={!!pending} deletable={nDel} hideOnly={(pending?.length ?? 0) - nDel} busy={delBusy} onConfirm={() => void confirmDelete()} onClose={() => !delBusy && setPending(null)} />
      <Dialog open={cleanOpen} onClose={() => setCleanOpen(false)} title={tr('hermes.ga.clean_title')} footer={<Button variant="secondary" onClick={() => setCleanOpen(false)}>{tr('hermes.ga.close')}</Button>}>
        <MediaCleanupSection onChanged={() => void loadStorage()} />
      </Dialog>
    </div>
  );
}

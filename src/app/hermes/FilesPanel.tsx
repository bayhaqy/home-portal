'use client';
import { EmptyState, IconButton, IconCheck, IconEyeOff, IconFile, IconFileText, IconFilm, IconFolder, IconImage, IconTrash, IconVolume, toast } from '@/components/ui';

import { useDeferredValue, useMemo, useState } from 'react';
import { collectFiles, type SessionFile } from './files-collect';
import type { Item } from './lib';
import { fmtBytes, hermesPathOf, removeItems, useLongPress, useSelection, type DelItem } from './media-delete';
import { DeleteDialog, SelectBar } from './SelectBar';
import { ht } from './i18n-helper';

const ICON: Record<SessionFile['kind'], React.ReactNode> = { image: <IconImage size={28} strokeWidth={1.5} />, audio: <IconVolume size={28} strokeWidth={1.5} />, video: <IconFilm size={28} strokeWidth={1.5} />, pdf: <IconFileText size={28} strokeWidth={1.5} />, file: <IconFile size={28} strokeWidth={1.5} /> };

const keyOf = (f: SessionFile) => f.ref.slice(0, 200) + f.ref.length;
const delItem = (f: SessionFile): DelItem => {
  const p = hermesPathOf(f.ref);
  return { key: keyOf(f), del: p ? { type: 'hermes', path: p } : null };
};

function FileCard({ f, selecting, selected, onToggle, onLongPress, onDelete }: { f: SessionFile; selecting: boolean; selected: boolean; onToggle: () => void; onLongPress: () => void; onDelete: () => void }) {
  const [broken, setBroken] = useState(false);
  const open = f.src ?? undefined;
  const { consumed, ...lp } = useLongPress(onLongPress);
  const deletable = !!hermesPathOf(f.ref);
  const swallow = (e: React.MouseEvent) => {
    const long = consumed();
    if (long || selecting) {
      e.preventDefault();
      e.stopPropagation();
      if (selecting && !long) onToggle();
    }
  };
  return (
    <li className={`relative overflow-hidden rounded-xl border bg-surface text-xs ${selected ? 'border-accent ring-2 ring-accent' : 'border-line'}`} {...lp} onClickCapture={swallow}>
      {selecting && (
        <span className={`pointer-events-none absolute top-2 right-2 z-10 flex size-6 items-center justify-center rounded-full border-2 ${selected ? 'border-accent bg-accent text-white' : 'border-white bg-black/30 text-transparent'}`} aria-hidden="true">
          <IconCheck size={14} />
        </span>
      )}
      {f.kind === 'image' && f.src && !broken ? (
        <a href={open} target="_blank" rel="noopener noreferrer" className="block aspect-square bg-hover" aria-label={ht('hermes.fp.open_img', { name: f.name })}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={f.src} alt={f.name} loading="lazy" draggable={false} className="h-full w-full object-cover" onError={() => setBroken(true)} />
        </a>
      ) : f.kind === 'audio' && f.src ? (
        <div className="p-2">
          <audio controls preload="none" src={f.src} className="h-9 w-full" aria-label={f.name} />
        </div>
      ) : f.kind === 'video' && f.src ? (
        <video controls preload="metadata" src={f.src} className="aspect-video w-full bg-black" aria-label={f.name} />
      ) : (
        <div className="flex aspect-[4/3] items-center justify-center bg-sunken text-fg-subtle" aria-hidden="true">
          {ICON[f.kind]}
        </div>
      )}
      <div className="p-2">
        <div className="truncate font-semibold text-fg" title={f.name}>
          {f.name}
        </div>
        <div className="truncate text-fg-subtle">{f.source}</div>
        {!selecting && (
          <div className="mt-1.5 flex items-center gap-1.5">
            {open && (
              <a href={open} target="_blank" rel="noopener noreferrer" className="btn-outline btn-sm flex-1 justify-center">
                {ht('hermes.ga.open_btn')}
              </a>
            )}
            {(f.download || f.src) && (
              <a href={f.download ?? f.src ?? undefined} download={f.name} className="btn-outline btn-sm flex-1 justify-center">
                {ht('hermes.ga.dl')}
              </a>
            )}
            <IconButton size="sm" variant="ghost" aria-label={deletable ? ht('hermes.ga.del_n', { name: f.name }) : ht('hermes.ga.hide_n', { name: f.name })} icon={deletable ? <IconTrash size={16} /> : <IconEyeOff size={16} />} onClick={onDelete} className={deletable ? 'text-accent' : ''} />
          </div>
        )}
      </div>
    </li>
  );
}

export default function FilesPanel({ items }: { items: Item[] }) {
  const deferred = useDeferredValue(items);
  const all = useMemo(() => collectFiles(deferred), [deferred]);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<SessionFile[] | null>(null);
  const [busy, setBusy] = useState(false);
  const s = useSelection();
  const files = useMemo(() => all.filter((f) => !hidden.has(keyOf(f))), [all, hidden]);

  const chosen = files.filter((f) => s.sel.has(keyOf(f)));
  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    const r = await removeItems(pending.map(delItem));
    setBusy(false);
    setPending(null);
    if (r.removed.length) {
      setHidden((h) => new Set([...h, ...r.removed]));
      s.drop(r.removed);
    }
    if (r.outside) toast.error(ht('hermes.ga.out_n', { n: r.outside }), ht('hermes.ga.out_sub'));
    if (r.failed - r.outside > 0) toast.error(ht('hermes.ga.fail_n', { n: r.failed - r.outside }), ht('hermes.fp.fail_sub'));
    if (r.deleted) toast.ok(ht('hermes.ga.del_n_ok', { n: r.deleted }), r.freed ? ht('hermes.ga.freed', { size: fmtBytes(r.freed) }) : undefined);
    else if (r.hidden && !r.failed) toast.info(`${r.hidden} item disembunyikan`);
    if (s.on && files.length - r.removed.length === 0) s.exit();
  };
  const ask = (list: SessionFile[]) => list.length && setPending(list);

  if (files.length === 0) {
    return (
      <div className="h-full overflow-y-auto p-3">
        <EmptyState icon={<IconFolder size={18} />} title={ht('hermes.fp.empty')}>
          {ht('hermes.fp.empty_hint')}
        </EmptyState>
      </div>
    );
  }
  const nDel = pending ? pending.filter((f) => hermesPathOf(f.ref)).length : 0;
  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="sticky top-0 z-20 -mx-3 -mt-3 mb-2 flex flex-wrap items-center justify-between gap-2 bg-surface/95 px-3 py-2 backdrop-blur">
        <p className="text-xs text-fg-muted">{ht('hermes.fp.count', { n: files.length })}</p>
        <SelectBar on={s.on} count={chosen.length} total={files.length} onEnter={() => s.enter()} onExit={s.exit} onAll={() => s.setAll(files.map(keyOf))} onNone={() => s.setAll([])} onDelete={() => ask(chosen)} busy={busy} />
      </div>
      <ul className="grid grid-cols-2 gap-2.5 xl:grid-cols-3">
        {files.map((f) => (
          <FileCard key={keyOf(f)} f={f} selecting={s.on} selected={s.sel.has(keyOf(f))} onToggle={() => s.toggle(keyOf(f))} onLongPress={() => s.enter(keyOf(f))} onDelete={() => ask([f])} />
        ))}
      </ul>
      <DeleteDialog open={!!pending} deletable={nDel} hideOnly={(pending?.length ?? 0) - nDel} busy={busy} onConfirm={() => void confirm()} onClose={() => !busy && setPending(null)} />
    </div>
  );
}

'use client';
import { Button, Dialog, EmptyState, IconButton, IconCheck, IconChevronLeft, IconChevronRight, IconFile, IconFileText, IconFilm, IconFolder, IconImage, IconRefresh, IconTrash, IconVolume, SegmentedControl, toast } from '@/components/ui';

// File explorer over Hermes' own media folders: real folders + files from disk, so everything shown
// can really be opened, downloaded and deleted (single, multi-select, whole sub-folders).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fmtBytes, useLongPress, useSelection } from './media-delete';
import { useIntlTag, useT } from '@/lib/i18n/client';
import type { TFn } from '@/lib/i18n/core';

type Kind = 'image' | 'video' | 'audio' | 'pdf' | 'file';
interface DirEntry {
  kind: 'dir';
  name: string;
  rel: string;
  mtime: number;
  root: boolean;
  files?: number;
  bytes?: number;
}
interface FileEntry {
  kind: Kind;
  name: string;
  rel: string;
  path: string;
  size: number;
  mtime: number;
  previewable: boolean;
}
type Entry = DirEntry | FileEntry;
interface Listing {
  dir: string;
  parent: string | null;
  items: Entry[];
  truncated: boolean;
  canWrite: boolean;
}

const isDir = (e: Entry): e is DirEntry => e.kind === 'dir';
const keyOf = (e: Entry) => (isDir(e) ? `d:${e.rel}` : `f:${e.rel}`);
const srcOf = (f: FileEntry) => `/api/hermes/media?path=${encodeURIComponent(f.path)}`;
const ICON: Record<Kind, React.ReactNode> = { image: <IconImage size={22} strokeWidth={1.5} />, audio: <IconVolume size={22} strokeWidth={1.5} />, video: <IconFilm size={22} strokeWidth={1.5} />, pdf: <IconFileText size={22} strokeWidth={1.5} />, file: <IconFile size={22} strokeWidth={1.5} /> };

const fmtDate = (ms: number, tag: string) => new Date(ms).toLocaleString(tag, { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });

type Sort = 'date' | 'name' | 'size';
type Filter = 'all' | 'image' | 'video' | 'audio' | 'doc';
const filters = (t: TFn): { value: Filter; label: string }[] => [
  { value: 'all', label: t('files.f.all') },
  { value: 'image', label: t('files.f.image') },
  { value: 'video', label: t('files.f.video') },
  { value: 'audio', label: t('files.f.audio') },
  { value: 'doc', label: t('files.f.doc') },
];
const passes = (e: Entry, f: Filter) => f === 'all' || isDir(e) || (f === 'doc' ? e.kind === 'pdf' || e.kind === 'file' : e.kind === f);

const NET_ERR = '__net__';
async function api(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; j: Record<string, unknown> }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, j };
  } catch {
    return { ok: false, status: 0, j: { error: NET_ERR } };
  }
}
const post = (action: string, body: unknown) => api(`/api/hermes/files?action=${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const msg = (t: TFn, r: { j: Record<string, unknown> }, d: string) => (r.j.error === NET_ERR ? t('files.net') : typeof r.j.error === 'string' ? r.j.error : d);

function Row({ e, view, selecting, selected, onOpen, onToggle, onLongPress, onDelete }: { e: Entry; view: 'list' | 'grid'; selecting: boolean; selected: boolean; onOpen: () => void; onToggle: () => void; onLongPress: () => void; onDelete: () => void }) {
  const t = useT();
  const tag = useIntlTag();
  const { consumed, ...lp } = useLongPress(onLongPress);
  const [broken, setBroken] = useState(false);
  const click = () => {
    if (consumed()) return;
    if (selecting) onToggle();
    else onOpen();
  };
  const thumb = !isDir(e) && e.kind === 'image' && !broken ? srcOf(e) : null;
  const sub = isDir(e) ? (e.files != null ? t('files.count_size', { n: e.files, size: fmtBytes(e.bytes ?? 0) }) : t('files.folder')) : `${fmtBytes(e.size)} · ${fmtDate(e.mtime, tag)}`;
  const mark = (
    <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${selected ? 'border-accent bg-accent text-white' : 'border-line-strong text-transparent'}`} aria-hidden="true">
      <IconCheck size={12} />
    </span>
  );
  const icon = isDir(e) ? <IconFolder size={22} strokeWidth={1.5} className="text-accent" /> : ICON[e.kind];

  if (view === 'grid') {
    return (
      <li className={`relative overflow-hidden rounded-xl border bg-surface text-xs ${selected ? 'border-accent ring-2 ring-accent' : 'border-line'}`} {...lp}>
        <button type="button" onClick={click} className="block w-full text-left" aria-label={isDir(e) ? t('files.open_folder', { name: e.name }) : t('files.open', { name: e.name })}>
          <div className="flex aspect-square items-center justify-center bg-hover text-fg-subtle">
            {thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" onError={() => setBroken(true)} />
            ) : (
              icon
            )}
          </div>
          <div className="p-2">
            <div className="truncate font-semibold text-fg" title={e.name}>
              {e.name}
            </div>
            <div className="truncate text-fg-subtle">{sub}</div>
          </div>
        </button>
        {selecting && <span className="pointer-events-none absolute top-2 right-2">{mark}</span>}
        {!selecting && <IconButton size="sm" variant="ghost" aria-label={t('files.delete_item', { name: e.name })} icon={<IconTrash size={16} />} onClick={onDelete} className="absolute top-1 right-1 bg-surface/80 text-accent" />}
      </li>
    );
  }
  return (
    <li className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-xs ${selected ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`} {...lp}>
      {selecting && mark}
      <button type="button" onClick={click} className="flex min-w-0 flex-1 items-center gap-2.5 text-left [@media(pointer:coarse)]:min-h-11" aria-label={isDir(e) ? t('files.open_folder', { name: e.name }) : t('files.open', { name: e.name })}>
        <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-hover text-fg-subtle">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumb} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" onError={() => setBroken(true)} />
          ) : (
            icon
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-fg" title={e.name}>
            {e.name}
          </span>
          <span className="block truncate text-fg-subtle">{sub}</span>
        </span>
        {isDir(e) && <IconChevronRight size={16} className="shrink-0 text-fg-subtle" />}
      </button>
      {!selecting && !(isDir(e) && e.root) && <IconButton size="sm" variant="ghost" aria-label={t('files.delete_item', { name: e.name })} icon={<IconTrash size={16} />} onClick={onDelete} className="shrink-0 text-accent" />}
    </li>
  );
}

export default function ExplorerPanel() {
  const t = useT();
  const locale = useIntlTag();
  const [dir, setDir] = useState('');
  const [data, setData] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('date');
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [filter, setFilter] = useState<Filter>('all');
  const [moving, setMoving] = useState<Entry[] | null>(null);
  const [namer, setNamer] = useState<{ kind: 'mkdir' | 'rename'; target?: Entry } | null>(null);
  const [nameVal, setNameVal] = useState('');
  const [work, setWork] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [pending, setPending] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const s = useSelection();

  const load = useCallback(async (d: string) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/hermes/files?dir=${encodeURIComponent(d)}`, { cache: 'no-store' });
      const j = (await res.json().catch(() => ({}))) as Listing & { error?: string };
      if (!res.ok) throw new Error(j.error || t('files.load_fail', { status: res.status }));
      setData(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('files.load_dir_fail'));
    } finally {
      setLoading(false);
    }
  }, [t]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load(dir);
  }, [dir, load]);

  const go = (d: string) => {
    s.exit();
    setQ('');
    setDir(d);
  };

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data?.items ?? []).filter((e) => (needle ? e.name.toLowerCase().includes(needle) : true) && passes(e, filter));
    const val = (e: Entry) => (sort === 'size' ? (isDir(e) ? (e.bytes ?? 0) : e.size) : e.mtime);
    return [...list].sort((a, b) => {
      if (isDir(a) !== isDir(b)) return isDir(a) ? -1 : 1; // folders first, like a file explorer
      if (sort === 'name') return a.name.localeCompare(b.name, locale, { numeric: true });
      return val(b) - val(a);
    });
  }, [data, q, sort, filter, locale]);

  const chosen = shown.filter((e) => s.sel.has(keyOf(e)));
  const crumbs = dir ? dir.split('/') : [];

  const open = (e: Entry) => {
    if (isDir(e)) go(e.rel);
    else if (e.previewable) window.open(srcOf(e), '_blank', 'noopener,noreferrer');
    else toast.info(t('files.no_preview'), t('files.no_preview_hint'));
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    let deleted = 0;
    let failed = 0;
    let freed = 0;
    for (const e of pending) {
      if (isDir(e) && e.root) continue;
      const r = await api(`/api/hermes/files?${isDir(e) ? 'dir' : 'file'}=${encodeURIComponent(e.rel)}`, { method: 'DELETE' });
      if (r.ok || r.status === 404) {
        deleted++;
        freed += typeof r.j.freed === 'number' ? r.j.freed : 0;
      } else failed++;
    }
    setBusy(false);
    setPending(null);
    s.exit();
    await load(dir); // the list is always re-read from disk: what you see is what is really there
    if (failed) toast.error(t('files.del_failed', { n: failed }), t('files.del_failed_hint'));
    if (deleted) toast.ok(t('files.deleted', { n: deleted }), freed ? t('files.freed', { size: fmtBytes(freed) }) : undefined);
  };

  const submitName = async () => {
    if (!namer) return;
    setWork(true);
    const r = namer.kind === 'mkdir' ? await post('mkdir', { dir, name: nameVal }) : await post('rename', { target: namer.target!.rel, name: nameVal });
    setWork(false);
    if (!r.ok) return toast.error(namer.kind === 'mkdir' ? t('files.mkdir_fail') : t('files.rename_fail'), msg(t, r, t('files.try_again')));
    setNamer(null);
    s.exit();
    toast.ok(namer.kind === 'mkdir' ? t('files.mkdir_ok') : t('files.rename_ok'));
    await load(dir);
  };
  const moveTo = async (toDir: string) => {
    if (!moving) return;
    setWork(true);
    let ok = 0;
    let bad = '';
    for (const e of moving) {
      const r = await post('move', { target: e.rel, toDir });
      if (r.ok) ok++;
      else bad = msg(t, r, t('files.move_fail'));
    }
    setWork(false);
    setMoving(null);
    s.exit();
    if (bad) toast.error(t('files.move_partial'), bad);
    if (ok) toast.ok(t('files.moved', { n: ok }));
    await load(dir);
  };
  const upload = async (list: FileList | null) => {
    if (!list || !list.length || !dir) return;
    setWork(true);
    let ok = 0;
    let bad = '';
    for (const f of Array.from(list)) {
      const r = await api(`/api/hermes/files?action=upload&dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f });
      if (r.ok) ok++;
      else bad = `${f.name}: ${msg(t, r, t('files.upload_failed'))}`;
    }
    setWork(false);
    if (fileIn.current) fileIn.current.value = '';
    if (bad) toast.error(t('files.upload_partial'), bad);
    if (ok) toast.ok(t('files.uploaded', { n: ok }));
    await load(dir);
  };
  const canWrite = !!data?.canWrite && !!dir;

  const nFiles = pending?.filter((e) => !isDir(e)).length ?? 0;
  const nDirs = pending?.filter((e) => isDir(e)).length ?? 0;
  const delTitle = pending ? (pending.length === 1 ? t('files.del_one', { name: pending[0]!.name }) : t('files.del_many', { n: pending.length })) : '';
  const delDesc = nDirs ? t('files.del_dirs', { dirs: nDirs, files: nFiles ? t('files.del_dirs_files', { n: nFiles }) : '' }) : t('files.del_files');

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-line bg-surface p-3">
        <div className="flex items-center gap-1 text-xs">
          <IconButton size="sm" variant="ghost" aria-label={t('files.up')} icon={<IconChevronLeft size={16} />} disabled={!dir} onClick={() => go(data?.parent ?? '')} />
          <nav aria-label={t('files.location')} className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-fg-muted">
            <button type="button" className="rounded px-1 py-0.5 font-semibold hover:bg-hover hover:text-fg" onClick={() => go('')}>
              Hermes
            </button>
            {crumbs.map((c, i) => (
              <span key={`${i}-${c}`} className="flex items-center gap-0.5">
                <IconChevronRight size={12} />
                <button type="button" className="max-w-32 truncate rounded px-1 py-0.5 hover:bg-hover hover:text-fg" onClick={() => go(crumbs.slice(0, i + 1).join('/'))}>
                  {c}
                </button>
              </span>
            ))}
          </nav>
          <IconButton size="sm" variant="ghost" aria-label={t('files.reload')} icon={<IconRefresh size={16} />} onClick={() => void load(dir)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('files.search')} aria-label={t('files.search_label')} className="input h-8 min-w-0 flex-1 text-xs" />
          <SegmentedControl size="sm" label={t('files.sort')} value={sort} onChange={setSort} options={[{ value: 'date', label: t('files.sort.date') }, { value: 'name', label: t('files.sort.name') }, { value: 'size', label: t('files.sort.size') }]} />
          <SegmentedControl size="sm" label={t('files.view')} value={view} onChange={setView} options={[{ value: 'list', label: t('files.view.list') }, { value: 'grid', label: t('files.view.grid') }]} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl size="sm" label={t('files.type')} value={filter} onChange={setFilter} options={filters(t)} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!s.on && canWrite && (
            <>
              <Button size="sm" variant="secondary" onClick={() => { setNameVal(''); setNamer({ kind: 'mkdir' }); }} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.new_folder')}
              </Button>
              <Button size="sm" variant="secondary" loading={work} onClick={() => fileIn.current?.click()} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.upload')}
              </Button>
              <input ref={fileIn} type="file" multiple className="hidden" onChange={(e) => void upload(e.target.files)} />
            </>
          )}
          {!s.on ? (
            <Button size="sm" variant="secondary" onClick={() => s.enter()} disabled={shown.filter((e) => !(isDir(e) && e.root)).length === 0} className="[@media(pointer:coarse)]:min-h-11">
              {t('files.select')}
            </Button>
          ) : (
            <>
              <span className="tnum mr-1 text-xs font-semibold text-fg" aria-live="polite">
                {t('files.selected', { n: chosen.length })}
              </span>
              <Button size="sm" variant="ghost" onClick={() => s.setAll(shown.filter((e) => !(isDir(e) && e.root)).map(keyOf))} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.select_all')}
              </Button>
              {chosen.length === 1 && (
                <Button size="sm" variant="secondary" onClick={() => { setNameVal(chosen[0]!.name); setNamer({ kind: 'rename', target: chosen[0] }); }} className="[@media(pointer:coarse)]:min-h-11">
                  {t('files.rename')}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => chosen.length && setMoving(chosen)} disabled={chosen.length === 0} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.move')}
              </Button>
              <Button size="sm" variant="danger" onClick={() => chosen.length && setPending(chosen)} disabled={chosen.length === 0 || busy} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.delete_n', { n: chosen.length })}
              </Button>
              <Button size="sm" variant="ghost" onClick={s.exit} className="[@media(pointer:coarse)]:min-h-11">
                {t('files.done')}
              </Button>
            </>
          )}
          <span className="ml-auto text-xs text-fg-subtle">{loading ? t('common.loading') : t('files.items', { n: shown.length })}</span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {err ? (
          <EmptyState icon={<IconFolder size={18} />} title={t('files.cant_open')}>
            {err}
          </EmptyState>
        ) : !loading && shown.length === 0 ? (
          <EmptyState icon={<IconFolder size={18} />} title={q ? t('files.no_match') : t('files.empty')}>
            {dir ? t('files.empty_dir') : t('files.empty_root')}
          </EmptyState>
        ) : (
          <ul className={view === 'grid' ? 'grid grid-cols-2 gap-2.5 xl:grid-cols-3' : 'space-y-1.5'}>
            {shown.map((e) => (
              <Row key={keyOf(e)} e={e} view={view} selecting={s.on} selected={s.sel.has(keyOf(e))} onOpen={() => open(e)} onToggle={() => !(isDir(e) && e.root) && s.toggle(keyOf(e))} onLongPress={() => !(isDir(e) && e.root) && s.enter(keyOf(e))} onDelete={() => setPending([e])} />
            ))}
          </ul>
        )}
        {data?.truncated && <p className="mt-2 text-center text-xs text-fg-subtle">{t('files.truncated')}</p>}
      </div>

      <Dialog
        open={!!pending}
        onClose={() => !busy && setPending(null)}
        dismissable={!busy}
        title={delTitle}
        description={delDesc}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPending(null)} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={() => void confirm()} loading={busy}>
              {t('files.delete_permanent')}
            </Button>
          </>
        }
      >
        <span className="sr-only">{t('files.confirm')}</span>
      </Dialog>

      <Dialog
        open={!!namer}
        onClose={() => !work && setNamer(null)}
        dismissable={!work}
        title={namer?.kind === 'mkdir' ? t('files.new_folder') : t('files.rename')}
        description={namer?.kind === 'mkdir' ? t('files.mkdir_desc') : t('files.rename_desc')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setNamer(null)} disabled={work}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void submitName()} loading={work} disabled={!nameVal.trim()}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <input value={nameVal} onChange={(e) => setNameVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && nameVal.trim() && void submitName()} maxLength={120} autoFocus aria-label={t('files.name')} className="input w-full" />
      </Dialog>

      {moving && <FolderPicker count={moving.length} busy={work} start={dir} exclude={moving.filter(isDir).map((e) => e.rel)} onPick={(d) => void moveTo(d)} onClose={() => !work && setMoving(null)} />}
    </div>
  );
}

/** Choose a destination folder (inside the Hermes roots) for "Move". */
function FolderPicker({ count, busy, start, exclude, onPick, onClose }: { count: number; busy: boolean; start: string; exclude: string[]; onPick: (dir: string) => void; onClose: () => void }) {
  const t = useT();
  const [d, setD] = useState(start);
  const [list, setList] = useState<Listing | null>(null);
  useEffect(() => {
    let live = true;
    void api(`/api/hermes/files?dir=${encodeURIComponent(d)}`).then((r) => live && r.ok && setList(r.j as unknown as Listing));
    return () => {
      live = false;
    };
  }, [d]);
  const dirs = (list?.items ?? []).filter(isDir).filter((e) => !exclude.includes(e.rel));
  return (
    <Dialog
      open
      onClose={onClose}
      dismissable={!busy}
      title={t('files.move_title', { n: count })}
      description={d ? d : t('files.pick_root')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => onPick(d)} loading={busy} disabled={!d}>
            {t('files.move_here')}
          </Button>
        </>
      }
    >
      <div className="max-h-64 space-y-1 overflow-y-auto">
        {d && (
          <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-hover" onClick={() => setD(list?.parent ?? '')}>
            <IconChevronLeft size={14} /> {t('files.up')}
          </button>
        )}
        {dirs.length === 0 && <p className="px-2 py-1.5 text-xs text-fg-subtle">{t('files.no_subfolders')}</p>}
        {dirs.map((e) => (
          <button key={e.rel} type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-hover" onClick={() => setD(e.rel)}>
            <IconFolder size={16} className="text-accent" /> <span className="truncate">{e.name}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

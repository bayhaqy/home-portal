'use client';
import { Button, EmptyState, IconPlus, IconTarget, IconX, SegmentedControl } from '@/components/ui';

// Hermes Workspace "Goals": list/board, quick-add, inline edit, progress ring, due chips.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { dueState, fmtDue, ws, type Goal, type GoalStatus } from './workspace-api';

const STATUS: { id: GoalStatus; label: string }[] = [
  { id: 'todo', label: 'Rencana' },
  { id: 'doing', label: 'Dikerjakan' },
  { id: 'done', label: 'Selesai' },
  { id: 'dropped', label: 'Batal' },
];
const PRIORITY = ['', 'Rendah', 'Normal', 'Tinggi'];

export function ProgressRing({ value, size = 40 }: { value: number; size?: number }) {
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const done = value >= 100;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Progres ${value}%`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth="4" className="stroke-neutral-200" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth="4"
        strokeLinecap="round"
        className={`${done ? 'stroke-emerald-500' : 'stroke-brand-600'} transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none`}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(100, value) / 100)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      {done && <path d="M13 20.5l4.5 4.5L27 15" transform={`translate(${size / 2 - 20} ${size / 2 - 20})`} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="text-emerald-600" />}
      <text x="50%" y="50%" dy=".35em" textAnchor="middle" className="fill-ink-950 text-[10px] font-semibold">
        {done ? '' : `${value}`}
      </text>
    </svg>
  );
}

function DueChip({ goal }: { goal: Goal }) {
  if (!goal.due) return null;
  const st = dueState(goal.due, goal.status);
  const cls =
    st === 'overdue' ? 'bg-brand-600 text-white' : st === 'today' ? 'bg-brand-100 text-brand-800' : st === 'soon' ? 'bg-amber-100 text-amber-800' : 'bg-hover text-fg-muted';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
      {st === 'overdue' ? 'Lewat · ' : st === 'today' ? 'Hari ini · ' : ''}
      {fmtDue(goal.due)}
    </span>
  );
}

function GoalCard({ g, categories, onChange, onRemove, compact }: { g: Goal; categories: string[]; onChange: (g: Goal) => void; onRemove: (id: number) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(g.title);
  const [notes, setNotes] = useState(g.notes);
  const [due, setDue] = useState(g.due?.slice(0, 10) ?? '');
  const [newTask, setNewTask] = useState('');
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState(false);

  const act = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setErr('');
    try {
      return await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal');
      return undefined;
    }
  };
  const patch = async (body: Record<string, unknown>) => {
    const r = await act(() => ws<{ goal: Goal }>(`/goals/${g.id}`, { method: 'PATCH', body }));
    if (r) onChange(r.goal);
  };
  const toggleTask = async (id: number, done: boolean) => {
    const r = await act(() => ws<{ goal: Goal }>(`/tasks/${id}`, { method: 'PATCH', body: { done } }));
    if (r) onChange(r.goal);
  };
  const addTask = async () => {
    if (!newTask.trim()) return;
    const r = await act(() => ws<{ goal: Goal }>(`/goals/${g.id}/tasks`, { method: 'POST', body: { title: newTask } }));
    if (r) {
      onChange(r.goal);
      setNewTask('');
    }
  };
  const delTask = async (id: number) => {
    const r = await act(() => ws<{ goal: Goal }>(`/tasks/${id}`, { method: 'DELETE' }));
    if (r) onChange(r.goal);
  };
  const closed = g.status === 'done' || g.status === 'dropped';

  return (
    <li className={`rounded-xl border bg-surface transition-colors ${open ? 'border-line-strong' : 'border-line hover:border-line-strong'} ${closed ? 'opacity-70' : ''}`}>
      <div className="flex items-start gap-3 p-3">
        <button type="button" className="mt-0.5 rounded-full focus-visible:outline-2" onClick={() => patch({ status: g.status === 'done' ? 'todo' : 'done' })} aria-label={g.status === 'done' ? 'Tandai belum selesai' : 'Tandai selesai'} title={g.status === 'done' ? 'Buka lagi' : 'Selesaikan'}>
          <ProgressRing value={g.progress} size={compact ? 34 : 40} />
        </button>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className={`block text-sm leading-snug font-semibold break-words text-fg ${closed ? 'line-through decoration-neutral-400' : ''}`}>{g.title}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
              {g.cat_state === 'pending' ? <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" aria-hidden="true" />menentukan…</span> : g.category}
            </span>
            <DueChip goal={g} />
            {g.priority === 3 && <span className="rounded-full bg-ink-950 px-2 py-0.5 text-[11px] font-semibold text-white">Penting</span>}
            {g.total > 0 && (
              <span className="text-[11px] text-fg-muted">
                {g.done}/{g.total} langkah
              </span>
            )}
            {g.source === 'hermes' && <span className="text-[11px] text-fg-subtle">dari Hermes</span>}
          </span>
        </button>
      </div>
      {open && (
        <div className="space-y-3 border-t border-line p-3">
          {g.tasks.length > 0 && (
            <ul className="space-y-1">
              {g.tasks.map((t) => (
                <li key={t.id} className="group flex items-center gap-2">
                  <label className="flex min-h-9 flex-1 items-center gap-2 text-sm">
                    <input type="checkbox" className="h-5 w-5 accent-brand-600" checked={t.done} onChange={(e) => void toggleTask(t.id, e.target.checked)} />
                    <span className={t.done ? 'text-fg-subtle line-through' : ''}>{t.title}</span>
                  </label>
                  <button type="button" className="min-h-9 min-w-9 rounded-lg text-fg-subtle hover:bg-hover hover:text-brand-700 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100" onClick={() => void delTask(t.id)} aria-label={`Hapus langkah ${t.title}`}>
                    <IconX size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void addTask();
            }}
          >
            <input className="input !min-h-10" placeholder="Tambah langkah…" value={newTask} maxLength={160} onChange={(e) => setNewTask(e.target.value)} aria-label="Langkah baru" />
            <button type="submit" className="btn-outline btn-sm min-h-10" disabled={!newTask.trim()}>
              Tambah
            </button>
          </form>
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 text-xs font-semibold text-fg-muted">
              Judul
              <input className="input mt-1 !min-h-10" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== g.title && void patch({ title })} />
            </label>
            <label className="text-xs font-semibold text-fg-muted">
              Tenggat
              <input type="date" className="input mt-1 !min-h-10" value={due} onChange={(e) => { setDue(e.target.value); void patch({ due: e.target.value || null }); }} />
            </label>
            <label className="text-xs font-semibold text-fg-muted">
              Kategori
              <select className="input mt-1 !min-h-10" value={g.category} onChange={(e) => void patch({ category: e.target.value })}>
                {[...new Set([g.category, ...categories])].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-fg-muted">
              Status
              <select className="input mt-1 !min-h-10" value={g.status} onChange={(e) => void patch({ status: e.target.value })}>
                {STATUS.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-semibold text-fg-muted">
              Prioritas
              <select className="input mt-1 !min-h-10" value={g.priority} onChange={(e) => void patch({ priority: Number(e.target.value) })}>
                {[1, 2, 3].map((p) => (
                  <option key={p} value={p}>{PRIORITY[p]}</option>
                ))}
              </select>
            </label>
            <label className="col-span-2 text-xs font-semibold text-fg-muted">
              Catatan
              <textarea className="input mt-1 !min-h-20 py-2" rows={2} value={notes} maxLength={600} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== g.notes && void patch({ notes })} />
            </label>
          </div>
          {err && <p className="text-xs text-brand-700" role="alert">{err}</p>}
          <div className="flex justify-end">
            {confirm ? (
              <span className="flex items-center gap-2 text-xs">
                Hapus goal ini?
                <button type="button" className="btn-danger btn-sm min-h-9" onClick={() => onRemove(g.id)}>Ya, hapus</button>
                <button type="button" className="btn-ghost btn-sm min-h-9" onClick={() => setConfirm(false)}>Batal</button>
              </span>
            ) : (
              <button type="button" className="btn-ghost btn-sm min-h-9 text-brand-700" onClick={() => setConfirm(true)}>Hapus</button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export default function GoalsPanel({ refreshKey, onChanged }: { refreshKey?: number; onChanged?: () => void }) {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [view, setView] = useState<'list' | 'board'>('list');
  const [filter, setFilter] = useState<'aktif' | 'semua' | 'selesai'>('aktif');
  const [cat, setCat] = useState('');
  const [quick, setQuick] = useState('');
  const [quickDue, setQuickDue] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const v = localStorage.getItem('hermes.goals.view');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
      if (v === 'board' || v === 'list') setView(v);
    } catch {
      /* ignore */
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await ws<{ goals: Goal[]; categories: string[] }>('/goals');
      setGoals(r.goals);
      setCats(r.categories);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat');
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load();
  }, [load, refreshKey]);
  // categories are filled in asynchronously by Hermes: poll gently while any is pending
  const pending = goals?.some((g) => g.cat_state === 'pending') ?? false;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void load(), 6000);
    return () => clearInterval(t);
  }, [pending, load]);

  const setViewPersist = (v: 'list' | 'board') => {
    setView(v);
    try {
      localStorage.setItem('hermes.goals.view', v);
    } catch {
      /* ignore */
    }
  };

  const upsert = (g: Goal) => {
    setGoals((cur) => (cur ? cur.map((x) => (x.id === g.id ? g : x)) : cur));
    onChanged?.();
  };
  const remove = async (id: number) => {
    try {
      await ws(`/goals/${id}`, { method: 'DELETE' });
      setGoals((cur) => (cur ? cur.filter((x) => x.id !== id) : cur));
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menghapus');
    }
  };
  const add = async () => {
    if (!quick.trim() || busy) return;
    setBusy(true);
    try {
      const r = await ws<{ goal: Goal }>('/goals', { method: 'POST', body: { title: quick, due: quickDue || undefined, category: cat || undefined } });
      setGoals((cur) => [r.goal, ...(cur ?? [])]);
      setQuick('');
      setQuickDue('');
      setErr('');
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal menambah');
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => {
    const list = (goals ?? []).filter((g) => (cat ? g.category === cat : true));
    if (filter === 'aktif') return list.filter((g) => g.status === 'todo' || g.status === 'doing');
    if (filter === 'selesai') return list.filter((g) => g.status === 'done' || g.status === 'dropped');
    return list;
  }, [goals, cat, filter]);
  const stats = useMemo(() => {
    const act = (goals ?? []).filter((g) => g.status === 'todo' || g.status === 'doing');
    return { active: act.length, overdue: act.filter((g) => dueState(g.due, g.status) === 'overdue').length, done: (goals ?? []).filter((g) => g.status === 'done').length };
  }, [goals]);

  const card = (g: Goal, compact?: boolean) => <GoalCard key={g.id} g={g} categories={cats} onChange={upsert} onRemove={(id) => void remove(id)} compact={compact} />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input className="input" placeholder="Goal baru… (Enter)" value={quick} maxLength={120} onChange={(e) => setQuick(e.target.value)} aria-label="Goal baru" />
          <input type="date" className="input !w-auto shrink-0" value={quickDue} onChange={(e) => setQuickDue(e.target.value)} aria-label="Tenggat" title="Tenggat (opsional)" />
          <Button type="submit" variant="primary" className="shrink-0" disabled={!quick.trim() || busy} aria-label="Tambah goal" leading={<IconPlus size={16} />}>
            Tambah
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<'aktif' | 'semua' | 'selesai'> label="Filter status" size="sm" value={filter} onChange={setFilter} options={[{ value: 'aktif', label: 'Aktif' }, { value: 'semua', label: 'Semua' }, { value: 'selesai', label: 'Selesai' }]} />
          <select className="input !min-h-9 !w-auto !py-0 !text-xs" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Filter kategori">
            <option value="">Semua kategori</option>
            {cats.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <SegmentedControl<'list' | 'board'> className="ml-auto" label="Tampilan" size="sm" value={view} onChange={setViewPersist} options={[{ value: 'list', label: 'Daftar' }, { value: 'board', label: 'Papan' }]} />
        </div>
        <p className="text-[11px] text-fg-muted">
          {stats.active} aktif{stats.overdue > 0 && <span className="font-semibold text-brand-700"> · {stats.overdue} lewat tenggat</span>} · {stats.done} selesai
        </p>
        {err && <p className="text-xs text-brand-700" role="alert">{err}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {goals === null ? (
          <div className="space-y-2" aria-label="Memuat">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 ui-skel" />
            ))}
          </div>
        ) : view === 'board' ? (
          <div className="-mx-3 flex snap-x snap-mandatory gap-3 overflow-x-auto px-3 pb-2">
            {(['todo', 'doing', 'done'] as const).map((s) => {
              const col = (goals ?? []).filter((g) => g.status === s && (!cat || g.category === cat));
              return (
                <section key={s} className="w-[82%] max-w-xs shrink-0 snap-start rounded-xl bg-sunken p-2 sm:w-64" aria-label={STATUS.find((x) => x.id === s)?.label}>
                  <h3 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold tracking-wide text-fg-muted uppercase">
                    {STATUS.find((x) => x.id === s)?.label}
                    <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] text-fg">{col.length}</span>
                  </h3>
                  <ul className="space-y-2">{col.map((g) => card(g, true))}</ul>
                  {col.length === 0 && <p className="p-3 text-center text-xs text-fg-subtle">Kosong</p>}
                </section>
              );
            })}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState icon={<IconTarget size={18} />} title="Belum ada goal di sini">
            Tulis goal di atas, atau minta Hermes di chat: “tambahkan goal bayar listrik tanggal 5”.
          </EmptyState>
        ) : (
          <ul className="space-y-2">{shown.map((g) => card(g))}</ul>
        )}
      </div>
    </div>
  );
}

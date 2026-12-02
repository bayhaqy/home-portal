'use client';

// "Jadwal": Hermes' own scheduled tasks (cron). Same jobs store the browser Desktop shows at
// webapp.example.com — create/pause/resume/run/delete here and it appears there, and vice versa.
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Dialog, EmptyState, Field, IconButton, IconClock, IconPause, IconPlay, IconPlus, IconRefresh, IconTrash, Input, Skeleton, Textarea, toast } from '@/components/ui';
import { fmtWhen, hw, jobStateLabel, jobTone, type HermesJob, type JobRun } from './webapp-api';
import { useT } from '@/lib/i18n/client';
import { ht } from './i18n-helper';


const PRESETS: { label: string; value: string }[] = [
  { get label() { return ht('hermes.sc.p1'); }, value: '0 7 * * *' },
  { get label() { return ht('hermes.sc.p2'); }, value: 'every 1h' },
  { get label() { return ht('hermes.sc.p3'); }, value: 'every 30m' },
  { get label() { return ht('hermes.sc.p4'); }, value: '0 8 * * 1' },
];

function CreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const tr = useT();
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const valid = name.trim() && schedule.trim() && prompt.trim();

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setErr('');
    try {
      await hw('/jobs', { method: 'POST', body: { name: name.trim(), schedule: schedule.trim(), prompt: prompt.trim() } });
      toast.ok(tr('hermes.sc.created'), tr('hermes.sc.created_sub'));
      setName('');
      setSchedule('');
      setPrompt('');
      onCreated();
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : tr('hermes.sc.create_fail'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('hermes.sc.new_title')}
      description={tr('hermes.sc.new_desc')}
      dismissable={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {tr('hermes.sc.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!valid}>
            {tr('hermes.sc.create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 pb-2">
        <Field label={tr('hermes.sc.f_name')} htmlFor="job-name">
          <Input id="job-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={tr('hermes.sc.ph_name')} />
        </Field>
        <Field label={tr('hermes.sc.f_sched')} htmlFor="job-schedule" hint={tr('hermes.sc.h_sched')}>
          <Input id="job-schedule" value={schedule} maxLength={120} onChange={(e) => setSchedule(e.target.value)} placeholder="0 7 * * *" className="font-mono" />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.value} type="button" className="ui-press rounded-full border border-line px-2.5 py-1 text-xs text-fg-muted hover:bg-hover hover:text-fg" onClick={() => setSchedule(p.value)}>
                {p.label}
              </button>
            ))}
          </div>
        </Field>
        <Field label={tr('hermes.sc.f_prompt')} htmlFor="job-prompt" hint={tr('hermes.sc.h_prompt')}>
          <Textarea id="job-prompt" value={prompt} maxLength={8000} rows={5} onChange={(e) => setPrompt(e.target.value)} placeholder={tr('hermes.sc.ph_prompt')} />
        </Field>
        {err && (
          <p role="alert" className="text-xs text-brand-700">
            {err}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Runs({ id }: { id: string }) {
  const tr = useT();
  const [runs, setRuns] = useState<JobRun[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    hw<{ runs: JobRun[] }>(`/cron/jobs/${id}/runs?limit=5`)
      .then((r) => live && setRuns(r.runs ?? []))
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : ht('hermes.sc.hist_fail')));
    return () => {
      live = false;
    };
  }, [id]);
  if (err) return <p className="text-xs text-fg-subtle">{err}</p>;
  if (!runs) return <Skeleton className="h-8" />;
  if (!runs.length) return <p className="text-xs text-fg-subtle">{tr('hermes.sc.no_hist')}</p>;
  return (
    <ul className="space-y-1.5">
      {runs.map((r) => (
        <li key={r.id} className="rounded-ctl bg-sunken px-2.5 py-1.5 text-xs">
          <span className="tnum font-medium text-fg">{fmtWhen(r.started_at ?? null)}</span>
          <span className="ml-2 line-clamp-2 text-fg-muted">{(r.title ?? r.preview ?? '').replace(/^COMPLETED · /, '').slice(0, 220)}</span>
        </li>
      ))}
    </ul>
  );
}

export default function SchedulePanel({ visible }: { visible: boolean }) {
  const tr = useT();
  const [jobs, setJobs] = useState<HermesJob[] | null>(null);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ job: HermesJob; kind: 'delete' | 'run' } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await hw<{ jobs: HermesJob[] }>('/jobs?include_disabled=true');
      setJobs(r.jobs);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.sc.load_fail'));
      setJobs((p) => p ?? []);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch when the tab becomes visible
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [visible, load]);

  const act = async (job: HermesJob, action: 'pause' | 'resume' | 'run' | 'delete') => {
    setBusyId(job.id);
    try {
      if (action === 'delete') await hw(`/jobs/${job.id}`, { method: 'DELETE' });
      else await hw(`/jobs/${job.id}/${action}`, { method: 'POST', body: {} });
      toast.ok(action === 'delete' ? tr('hermes.sc.t_deleted') : action === 'run' ? tr('hermes.sc.t_ran') : action === 'pause' ? tr('hermes.sc.t_paused') : tr('hermes.sc.t_resumed'));
      await load();
    } catch (e) {
      toast.error(tr('hermes.sc.failed'), e instanceof Error ? e.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-fg">{tr('hermes.sc.title')}</h2>
          <p className="truncate text-xs text-fg-muted">{tr('hermes.sc.sub')}</p>
        </div>
        <IconButton aria-label={tr('hermes.sc.reload')} icon={<IconRefresh size={16} />} onClick={() => void load()} />
        <Button size="sm" variant="primary" leading={<IconPlus size={14} />} onClick={() => setCreating(true)}>
          {tr('hermes.sc.new')}
        </Button>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
        {err && (
          <p role="alert" className="mb-3 rounded-ctl border border-line bg-sunken px-3 py-2 text-xs text-brand-700">
            {err}
          </p>
        )}
        {!jobs ? (
          <div className="space-y-2">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : jobs.length === 0 && !err ? (
          <EmptyState icon={<IconClock size={18} />} title={tr('hermes.sc.empty')} action={<Button variant="primary" size="sm" onClick={() => setCreating(true)}>{tr('hermes.sc.first')}</Button>}>
            {tr('hermes.sc.empty_hint')}
          </EmptyState>
        ) : (
          <ul className="space-y-2">
            {jobs.map((j) => {
              const paused = !j.enabled || j.state === 'paused';
              return (
                <li key={j.id} className="rounded-card border border-line bg-surface">
                  <div className="flex items-start gap-2 p-3">
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === j.id ? null : j.id)} aria-expanded={open === j.id}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-fg">{j.name}</span>
                        <Badge tone={jobTone(j)} dot live={j.state === 'running'}>
                          {jobStateLabel(j)}
                        </Badge>
                        {j.last_status && j.last_status !== 'ok' && <Badge tone="accent">{tr('hermes.sc.last_failed')}</Badge>}
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-fg-muted">{j.schedule_display ?? j.schedule?.display ?? '-'}</p>
                      <p className="tnum mt-0.5 text-xs text-fg-muted">
                        {tr('hermes.sc.next_last', { next: paused ? '-' : fmtWhen(j.next_run_at), last: fmtWhen(j.last_run_at) })}
                      </p>
                    </button>
                    <div className="flex shrink-0 items-center">
                      <IconButton aria-label={paused ? tr('hermes.sc.resume') : tr('hermes.sc.pause')} icon={paused ? <IconPlay size={15} /> : <IconPause size={15} />} loading={busyId === j.id} onClick={() => void act(j, paused ? 'resume' : 'pause')} />
                      <IconButton aria-label={tr('hermes.sc.run_now')} icon={<IconRefresh size={15} />} disabled={busyId === j.id} onClick={() => setConfirm({ job: j, kind: 'run' })} />
                      <IconButton aria-label={tr('hermes.sc.del_sched')} icon={<IconTrash size={15} />} disabled={busyId === j.id} onClick={() => setConfirm({ job: j, kind: 'delete' })} />
                    </div>
                  </div>
                  {open === j.id && (
                    <div className="space-y-2 border-t border-line p-3">
                      <p className="line-clamp-6 text-xs whitespace-pre-wrap text-fg-muted">{j.prompt}</p>
                      {j.last_error && <p className="text-xs text-brand-700">{tr('hermes.sc.last_err', { err: j.last_error.slice(0, 200) })}</p>}
                      <h3 className="pt-1 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{tr('hermes.sc.history')}</h3>
                      <Runs id={j.id} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <CreateDialog open={creating} onClose={() => setCreating(false)} onCreated={() => void load()} />
      <Dialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === 'delete' ? tr('hermes.sc.c_del_t') : tr('hermes.sc.c_run_t')}
        description={confirm ? tr(confirm.kind === 'delete' ? 'hermes.sc.c_del_d' : 'hermes.sc.c_run_d', { name: confirm.job.name }) : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              {tr('hermes.sc.cancel')}
            </Button>
            <Button
              variant={confirm?.kind === 'delete' ? 'danger' : 'primary'}
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                if (c) void act(c.job, c.kind);
              }}
            >
              {confirm?.kind === 'delete' ? tr('hermes.sc.delete') : tr('hermes.sc.run')}
            </Button>
          </>
        }
      >
        <div />
      </Dialog>
    </div>
  );
}

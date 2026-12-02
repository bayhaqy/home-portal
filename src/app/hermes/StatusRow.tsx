'use client';
import { Button, Dot as DotBase, IconArrowRight, IconButton, IconCheck, IconChevronDown, IconLayers, IconLightbulb, IconLoader, IconPause, IconStop, IconX } from '@/components/ui';

import { useEffect, useState } from 'react';
import { isActive, isTerminal } from '@/lib/hermes-run-types';
import { ToolIcon } from './ChatItems';
import { fmtDuration, toolFamily } from './lib';
import { clock, describeAction, elapsedMs, isIdle, statusTone, type Tone } from './run-describe';
import type { RunView, Step } from './run-state';
import { ht } from './i18n-helper';

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const TONE_BOX: Record<Tone, string> = {
  busy: 'border-line bg-surface',
  idle: 'border-line bg-sunken',
  warn: 'border-amber-300/80 bg-amber-50',
  ok: 'border-emerald-200 bg-emerald-50',
  bad: 'border-brand-200 bg-brand-50',
};

function Dot({ tone, busy }: { tone: Tone; busy: boolean }) {
  if (busy) return <IconLoader size={16} className="ui-spin shrink-0 text-accent" />;
  return <DotBase tone={tone === 'warn' ? 'warn' : tone === 'bad' ? 'accent' : tone === 'ok' ? 'ok' : 'neutral'} live={tone === 'warn'} className="size-2" />;
}

function StepRow({ s }: { s: Step }) {
  const [open, setOpen] = useState(false);
  const long = (s.detail?.length ?? 0) > 90;
  return (
    <li className="flex items-start gap-2 py-1">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-neutral-500">
        {s.kind === 'tool' ? (
          <ToolIcon family={toolFamily(s.label)} className="size-3.5" />
        ) : s.kind === 'subagent' ? (
          <IconLayers size={14} />
        ) : s.kind === 'reasoning' ? (
          <IconLightbulb size={14} />
        ) : s.kind === 'approval' || s.kind === 'clarify' ? (
          <IconPause size={14} />
        ) : (
          <IconArrowRight size={14} />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className={`truncate ${s.kind === 'tool' ? 'font-mono' : ''} font-medium text-fg`}>{s.label}</span>
          {s.status === 'running' && <IconLoader size={13} className="ui-spin shrink-0 text-accent" aria-label={ht('hermes.sr.running')} />}
          {s.status === 'failed' && <span className="shrink-0 font-medium text-brand-700">{ht('hermes.sr.failed')}</span>}
          {s.status === 'done' && <IconCheck size={13} className="shrink-0 text-ok" aria-label={ht('hermes.sr.done')} />}
          {s.durationMs !== undefined && <span className="tnum ml-auto shrink-0 text-fg-subtle">{fmtDuration(s.durationMs)}</span>}
        </div>
        {s.detail && (
          <button type="button" className="block max-w-full text-left text-neutral-500" onClick={() => long && setOpen((o) => !o)} aria-expanded={long ? open : undefined}>
            <span className={open ? 'break-all whitespace-pre-wrap' : 'block truncate'}>{open ? s.detail : s.detail.slice(0, 140)}</span>
            {long && <span className="text-[11px] text-brand-700">{open ? 'ringkas' : 'selengkapnya'}</span>}
          </button>
        )}
      </div>
    </li>
  );
}

export default function StatusRow({
  view,
  onStop,
  onDismiss,
  onSendPendingSteer,
}: {
  view: RunView;
  onStop: () => void;
  onDismiss: () => void;
  onSendPendingSteer?: (text: string) => void;
}) {
  const active = isActive(view.status);
  const now = useNow(active);
  const [open, setOpen] = useState(false);
  const tone = statusTone(view.status);
  const idle = isIdle(view, now);
  const action = describeAction(view);
  const busy = active && (view.status === 'running' || view.status === 'stopping');
  const waiting = view.status === 'waiting_approval' || view.status === 'waiting_input';
  const finished = isTerminal(view.status);
  const doneSteps = view.steps.filter((s) => s.status !== 'running').length;
  const idleMin = Math.floor((now - view.lastEventAt) / 60_000);

  return (
    <div className="sticky top-0 z-10 -mx-3 bg-surface/90 px-3 pt-2 pb-2 backdrop-blur-md sm:-mx-6 sm:px-6" data-run-status={view.status}>
      <div className={`mx-auto max-w-3xl overflow-hidden rounded-xl border text-sm ${TONE_BOX[tone]}`}>
        <div className="flex min-h-12 items-center gap-1 pr-1.5">
          <button
            type="button"
            className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 text-left"
            aria-expanded={open}
            aria-controls="run-timeline"
            onClick={() => setOpen((o) => !o)}
          >
            <Dot tone={tone} busy={busy} />
            <span className="min-w-0 flex-1">
              <span className={`block truncate font-medium ${tone === 'warn' ? 'text-amber-900' : tone === 'bad' ? 'text-brand-800' : 'text-fg'}`}>{action}</span>
              {idle && <span className="block truncate text-xs text-amber-700">{ht('hermes.sr.idle', { t: idleMin >= 1 ? ht('hermes.sr.min', { n: idleMin }) : ht('hermes.sr.2min') })}</span>}
              {finished && view.error && <span className="block truncate text-xs text-brand-700">{view.error}</span>}
              {!idle && !finished && view.steps.length > 0 && (
                <span className="block truncate text-xs text-neutral-500">
                  {ht('hermes.sr.steps', { done: doneSteps, total: view.steps.length })}
                </span>
              )}
            </span>
            <span className="tnum shrink-0 text-xs text-fg-subtle" title={ht('hermes.sr.elapsed')}>
              {clock(elapsedMs(view, now))}
            </span>
            <IconChevronDown size={16} className={`shrink-0 text-fg-subtle transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
          </button>
          {active && view.status !== 'stopping' && (
            <Button size="sm" className="shrink-0" onClick={onStop} aria-label={ht('hermes.sr.stop_aria')} leading={<IconStop size={13} />}>
              {ht('hermes.sr.stop')}
            </Button>
          )}
          {finished && (
            <IconButton aria-label={ht('hermes.sr.close')} icon={<IconX />} size="sm" onClick={onDismiss} className="shrink-0" tooltip={false} />
          )}
        </div>
        {waiting && <p className="px-3 pb-2 text-xs text-amber-900">{ht('hermes.sr.answer_card')}</p>}
        {view.status === 'completed' && view.pendingSteer && (
          <p className="px-3 pb-2 text-xs text-fg-muted">{ht('hermes.sr.steer_auto')}</p>
        )}
        {open && (
          <div id="run-timeline" className="scroll-thin max-h-72 overflow-y-auto border-t border-line px-3 py-2 text-xs">
            {view.steps.length === 0 ? (
              <p className="py-2 text-fg-subtle">{ht('hermes.sr.no_steps')}</p>
            ) : (
              <ol aria-label={ht('hermes.sr.timeline')}>
                {view.steps.map((s) => (
                  <StepRow key={s.id} s={s} />
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

'use client';
import { Badge, IconCheckCircle, IconLoader, IconXCircle } from '@/components/ui';

import { useMemo } from 'react';
import type { TodoItem } from '@/lib/hermes-run-types';
import { fmtDuration } from './lib';
import type { SubAgent } from './run-state';
import { ht } from './i18n-helper';

const TODO_ICON: Record<TodoItem['status'], { icon: React.ReactNode; cls: string; label: string }> = {
  pending: { icon: <span className="block size-3.5 rounded-full border-[1.5px] border-current" />, cls: 'text-fg-subtle', get label() { return ht('hermes.pl.pending'); } },
  in_progress: { icon: <IconLoader size={15} className="ui-spin" />, cls: 'text-accent', get label() { return ht('hermes.pl.doing'); } },
  completed: { icon: <IconCheckCircle size={16} />, cls: 'text-ok', get label() { return ht('hermes.pl.done'); } },
  cancelled: { icon: <IconXCircle size={16} />, cls: 'text-fg-subtle', get label() { return ht('hermes.pl.cancelled'); } },
};

interface Node extends SubAgent {
  children: Node[];
}

function buildTree(list: SubAgent[]): Node[] {
  const byId = new Map<string, Node>();
  for (const s of list) byId.set(s.id, { ...s, children: [] });
  const roots: Node[] = [];
  for (const n of byId.values()) {
    const p = n.parentId ? byId.get(n.parentId) : undefined;
    if (p && p !== n) p.children.push(n);
    else roots.push(n);
  }
  return roots;
}

function AgentNode({ n, depth }: { n: Node; depth: number }) {
  const tone = n.status === 'running' ? 'warn' : n.status === 'failed' ? 'accent' : 'ok';
  const text = n.status === 'running' ? ht('hermes.pl.running') : n.status === 'failed' ? ht('hermes.pl.failed') : ht('hermes.pl.done');
  return (
    <li>
      <div className="flex items-start gap-2 rounded-lg border border-line bg-surface p-2 text-xs" style={{ marginLeft: Math.min(depth, 5) * 12 }}>
        <div className="min-w-0 flex-1">
          <div className="break-words font-semibold text-fg">{n.goal || ht('hermes.pl.subagent')}</div>
          {n.summary && <div className="mt-0.5 line-clamp-3 break-words text-fg-muted">{n.summary}</div>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge tone={tone} dot live={n.status === 'running'}>{text}</Badge>
          {n.durationMs !== undefined && <span className="tnum text-fg-subtle">{fmtDuration(n.durationMs)}</span>}
        </div>
      </div>
      {n.children.length > 0 && (
        <ul className="mt-1 space-y-1">
          {n.children.map((c) => (
            <AgentNode key={c.id} n={c} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function PlanPanel({ todos, subagents }: { todos: TodoItem[]; subagents: SubAgent[] }) {
  const tree = useMemo(() => buildTree(subagents), [subagents]);
  const done = todos.filter((t) => t.status === 'completed').length;
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;
  return (
    <div className="h-full overflow-y-auto p-3 text-sm">
      <section aria-labelledby="plan-todo">
        <div className="flex items-baseline justify-between">
          <h3 id="plan-todo" className="text-xs font-semibold tracking-wide text-fg-muted uppercase">
            {ht('hermes.pl.todo')}
          </h3>
          {todos.length > 0 && (
            <span className="text-xs tnum text-fg-muted">
              {ht('hermes.pl.n_done', { done, total: todos.length })}
            </span>
          )}
        </div>
        {todos.length > 0 && (
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={ht('hermes.pl.progress')}>
            <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}
        {todos.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-line-strong p-3 text-[13px] text-fg-muted text-pretty">{ht('hermes.pl.empty')}</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {todos.map((t) => {
              const m = TODO_ICON[t.status] ?? TODO_ICON.pending;
              return (
                <li key={t.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-sunken">
                  <span className={`mt-0.5 flex w-4 shrink-0 items-center justify-center ${m.cls}`} role="img" aria-label={m.label}>
                    {m.icon}
                  </span>
                  <span className={`min-w-0 flex-1 break-words ${t.status === 'completed' || t.status === 'cancelled' ? 'text-fg-subtle line-through' : t.status === 'in_progress' ? 'font-semibold text-fg' : 'text-fg-muted'}`}>{t.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="mt-5" aria-labelledby="plan-agents">
        <h3 id="plan-agents" className="text-xs font-semibold tracking-wide text-fg-muted uppercase">
          {ht('hermes.pl.subagent')}
        </h3>
        {tree.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-line-strong p-3 text-[13px] text-fg-muted">{ht('hermes.pl.no_sub')}</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {tree.map((n) => (
              <AgentNode key={n.id} n={n} depth={0} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

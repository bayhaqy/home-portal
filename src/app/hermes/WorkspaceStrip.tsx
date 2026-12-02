'use client';

// Always-visible compact status strip under the chat header: state, next wake, unread proactive,
// goals due, camera, and a quick idea capture reachable from anywhere in Hermes.
// Quiet by default (plain text + icon); only things that need attention get the accent treatment.
import { useEffect, useState, type ReactNode } from 'react';
import { IconCamera, IconClock, IconLightbulb, IconMoon, IconTarget, cn, Dot } from '@/components/ui';
import { IdeaCapture } from './IdeasPanel';
import { fmtClock, fmtIn, type WorkspaceStatus } from './workspace-api';
import type { RightTab } from './RightPanel';
import { ht } from './i18n-helper';

function Item({ onClick, tone = 'quiet', icon, children, title, pressed }: { onClick?: () => void; tone?: 'quiet' | 'alert' | 'strong'; icon?: ReactNode; children: ReactNode; title?: string; pressed?: boolean }) {
  const cls = cn(
    'ui-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap [@media(pointer:coarse)]:h-10',
    tone === 'alert' ? 'bg-accent text-white' : tone === 'strong' ? 'bg-fg text-surface' : 'text-fg-muted',
    onClick && tone === 'quiet' && 'hover:bg-hover hover:text-fg',
    pressed && 'bg-hover text-fg',
  );
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} title={title} aria-pressed={pressed}>
      {icon}
      {children}
    </button>
  ) : (
    <span className={cls} title={title}>
      {icon}
      {children}
    </span>
  );
}

export default function WorkspaceStrip({ status, onOpenTab, onOpenMain, mainActive, hasMain }: { status: WorkspaceStatus | null; onOpenTab: (t: RightTab) => void; onOpenMain: () => void; mainActive: boolean; hasMain: boolean }) {
  const [idea, setIdea] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!status) return null;
  return (
    <div className="shrink-0 border-b border-line" role="region" aria-label={ht('hermes.wst.region')}>
      <div className="hide-scrollbar flex items-center gap-0.5 overflow-x-auto px-2 py-1 sm:px-3">
        <Item tone={status.running ? 'strong' : 'quiet'} title={status.runningTitle ?? undefined} icon={<Dot tone={status.running ? 'accent' : 'ok'} live={status.running} />}>
          {status.running ? ht('hermes.wst.main_busy') : ht('hermes.wst.standby')}
        </Item>
        {status.unread > 0 && !mainActive && (
          <Item tone="alert" onClick={onOpenMain} title={ht('hermes.wst.open_proactive')}>
            {ht('hermes.wst.new_msgs', { n: status.unread })}
          </Item>
        )}
        {status.goalsOverdue > 0 && (
          <Item tone="alert" onClick={() => onOpenTab('goals')} icon={<IconTarget size={14} />}>
            {ht('hermes.wst.overdue', { n: status.goalsOverdue })}
          </Item>
        )}
        {status.goalsDueToday > 0 && (
          <Item onClick={() => onOpenTab('goals')} icon={<IconTarget size={14} />}>
            {ht('hermes.wst.due_today', { n: status.goalsDueToday })}
          </Item>
        )}
        <Item onClick={() => onOpenTab('workspace')} title={ht('hermes.wst.ws_settings')} icon={status.proactiveEnabled && status.quietNow ? <IconMoon size={14} /> : <IconClock size={14} />}>
          {status.proactiveEnabled ? (status.quietNow ? ht('hermes.wst.quiet') : status.nextWakeAt ? <span className="tnum">{`${fmtClock(status.nextWakeAt)} · ${fmtIn(status.nextWakeAt, now)}`}</span> : ht('hermes.wst.proactive')) : ht('hermes.wst.proactive_off')}
        </Item>
        {status.camera.available && (
          <Item tone={status.camera.armed ? 'alert' : 'quiet'} title={ht('hermes.wst.cam_title')} icon={<IconCamera size={14} />}>
            {status.camera.armed === null ? ht('hermes.wst.cam') : status.camera.armed ? ht('hermes.wst.cam_armed') : ht('hermes.wst.cam_off')}
          </Item>
        )}
        {!hasMain && (
          <Item onClick={onOpenMain} title={ht('hermes.wst.make_main')}>
            {ht('hermes.wst.start_main')}
          </Item>
        )}
        <span className="ml-auto flex shrink-0 pl-2">
          <Item onClick={() => setIdea((v) => !v)} pressed={idea} icon={<IconLightbulb size={14} />}>
            {ht('hermes.wst.idea')}
          </Item>
        </span>
      </div>
      {idea && (
        <div className="border-t border-line px-3 py-2 sm:px-4">
          <IdeaCapture compact autoFocus onSaved={() => setTimeout(() => setIdea(false), 900)} />
        </div>
      )}
    </div>
  );
}

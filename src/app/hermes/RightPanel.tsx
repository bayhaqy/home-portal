'use client';

import type { ReactNode } from 'react';
import { Badge, Dot, IconBrain, IconButton, IconClock, IconFolder, IconGlobe, IconImage, IconLightbulb, IconListChecks, IconLock, IconInfo, IconSliders, IconTarget, IconX, SegmentedControl, Tabs, type TabItem } from '@/components/ui';
import type { TodoItem } from '@/lib/hermes-run-types';
import AgentPanel from './AgentPanel';
import BrowserPanel, { type BrowserState } from './BrowserPanel';
import ExplorerTab from './ExplorerTab';
import FilesPanel from './FilesPanel';
import GalleryPanel from './GalleryPanel';
import GoalsPanel from './GoalsPanel';
import IdeasPanel from './IdeasPanel';
import InfoPanel from './InfoPanel';
import PlanPanel from './PlanPanel';
import SchedulePanel from './SchedulePanel';
import ScreenPanel, { type ScreenState } from './ScreenPanel';
import VaultPanel from './VaultPanel';
import WorkspaceSettingsPanel from './WorkspaceSettingsPanel';
import type { WorkspaceStatus } from './workspace-api';
import type { Item } from './lib';
import type { RunView, SubAgent } from './run-state';
import type { BrowserMode } from './useAgentSurface';
import { ht } from './i18n-helper';

export type RightTab = 'plan' | 'browser' | 'files' | 'vault' | 'info' | 'goals' | 'ideas' | 'gallery' | 'workspace' | 'schedule' | 'agent';
export const RIGHT_TABS: { id: RightTab; label: string }[] = [
  { id: 'plan', get label() { return ht('hermes.rp.plan'); } },
  { id: 'browser', label: 'Browser' },
  { id: 'files', get label() { return ht('hermes.rp.files'); } },
  { id: 'vault', label: 'Vault' },
  { id: 'info', label: 'Info' },
  { id: 'goals', label: 'Goals' },
  { id: 'ideas', get label() { return ht('hermes.rp.ideas'); } },
  { id: 'schedule', get label() { return ht('hermes.rp.schedule'); } },
  { id: 'agent', get label() { return ht('hermes.rp.agent'); } },
  { id: 'workspace', get label() { return ht('hermes.rp.settings'); } },
];
/** Workspace tabs open as full-screen sheets on mobile. */
export const WORKSPACE_TABS: RightTab[] = ['goals', 'ideas', 'schedule', 'agent', 'workspace'];

export interface RightPanelProps {
  tab: RightTab;
  onTab: (t: RightTab) => void;
  /** visible to the user right now (desktop open / mobile sheet open) */
  visible: boolean;
  /** mobile only: close the sheet */
  onClose: () => void;
  className?: string;
  mfaEnabled: boolean;
  // plan
  todos: TodoItem[];
  subagents: SubAgent[];
  planBusy: boolean;
  // files
  items: Item[];
  // browser / screen
  browserState: BrowserState;
  screenState: ScreenState;
  browserMode: BrowserMode;
  modePick: BrowserMode | null;
  onPickMode: (m: BrowserMode | null) => void;
  screenActive: boolean;
  screenAgent: string | null;
  onBrowserState: (s: BrowserState) => void;
  onScreenState: (s: ScreenState) => void;
  onScreenConnect: () => void;
  onScreenDisconnect: () => void;
  // info
  sessionId: string | null;
  model: string;
  effortLabel: string;
  views: RunView[];
  sessionTokens?: { input?: number | null; output?: number | null };
  onExport?: (f: 'md' | 'json') => void;
  // workspace
  wsStatus?: WorkspaceStatus | null;
  wsVersion?: number;
  onWsChanged?: () => void;
  onSendToChat?: (text: string) => void;
}

const TAB_ICON: Record<RightTab, ReactNode> = {
  plan: <IconListChecks size={15} />,
  browser: <IconGlobe size={15} />,
  files: <IconFolder size={15} />,
  vault: <IconLock size={15} />,
  info: <IconInfo size={15} />,
  goals: <IconTarget size={15} />,
  ideas: <IconLightbulb size={15} />,
  gallery: <IconImage size={15} />,
  schedule: <IconClock size={15} />,
  agent: <IconBrain size={15} />,
  workspace: <IconSliders size={15} />,
};

export default function RightPanel(p: RightPanelProps) {
  const browserVisible = p.tab === 'browser' && p.visible;
  const done = p.todos.filter((t) => t.status === 'completed').length;
  const browserOn = p.browserState.available || p.screenState.status === 'connected';
  const controlling = p.browserState.controlling || p.screenState.controlling;

  return (
    <aside className={p.className} aria-label={ht('hermes.rp.panel')}>
      <div className="flex shrink-0 items-stretch gap-1 border-b border-line px-2 pt-1">
        <Tabs<RightTab>
          label={ht('hermes.rp.panel')}
          value={p.tab}
          onChange={p.onTab}
          className="min-w-0 flex-1"
          tabs={RIGHT_TABS.map<TabItem<RightTab>>((t) => ({
            id: t.id,
            label: t.label,
            icon: TAB_ICON[t.id],
            badge:
              t.id === 'browser' && browserOn ? (
                <Dot tone={controlling ? 'accent' : 'ok'} live={controlling} className="ml-0.5" />
              ) : t.id === 'plan' && p.todos.length > 0 ? (
                <Badge tone={p.planBusy ? 'accent' : 'neutral'} className="tnum ml-0.5 h-4 px-1 text-[10px]">
                  {done}/{p.todos.length}
                </Badge>
              ) : null,
          }))}
        />
        <IconButton aria-label={ht('hermes.rp.close')} icon={<IconX />} onClick={p.onClose} className="lg:hidden" tooltip={false} />
      </div>
      <div className="relative min-h-0 flex-1">
        {p.tab === 'plan' && (
          <div id="panel-plan" role="tabpanel" aria-labelledby="tab-plan" className="absolute inset-0">
            <PlanPanel todos={p.todos} subagents={p.subagents} />
          </div>
        )}
        {/* Browser stays mounted so its connection (and auto-detection) persists. */}
        <div id="panel-browser" role="tabpanel" aria-labelledby="tab-browser" className={`absolute inset-0 flex flex-col ${p.tab === 'browser' ? '' : 'hidden'}`}>
          <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
            <SegmentedControl<BrowserMode>
              label={ht('hermes.rp.source')}
              size="sm"
              value={p.browserMode}
              onChange={(m) => p.onPickMode(m)}
              options={[
                { value: 'cdp', label: ht('hermes.rp.hermes_browser'), tone: p.browserState.available ? 'ok' : 'neutral' },
                {
                  value: 'screen',
                  label: ht('hermes.rp.pc_screen'),
                  tone: p.screenState.status === 'connected' ? (p.screenState.controlling ? 'accent' : 'ok') : p.screenState.status === 'busy' || p.screenState.status === 'failed' ? 'warn' : 'neutral',
                },
              ]}
            />
            {p.modePick && (
              <button type="button" className="ml-auto text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => p.onPickMode(null)} title={ht('hermes.rp.auto_tip')}>
                {ht('hermes.rp.auto')}
              </button>
            )}
          </div>
          <div className="relative min-h-0 flex-1">
            <div className={`absolute inset-0 ${p.browserMode === 'cdp' ? '' : 'hidden'}`}>
              <BrowserPanel visible={browserVisible && p.browserMode === 'cdp'} onState={p.onBrowserState} />
            </div>
            <div className={`absolute inset-0 ${p.browserMode === 'screen' ? '' : 'hidden'}`}>
              <ScreenPanel active={p.screenActive} onState={p.onScreenState} onRequestConnect={p.onScreenConnect} onDisconnect={p.onScreenDisconnect} reasonText={p.screenAgent ?? undefined} />
            </div>
          </div>
        </div>
        {(p.tab === 'files' || p.tab === 'gallery') && (
          <div id="panel-files" role="tabpanel" aria-labelledby="tab-files" className="absolute inset-0">
            <ExplorerTab session={<FilesPanel items={p.items} />} camera={<GalleryPanel items={p.items} visible={p.visible} onSendToChat={p.onSendToChat ?? (() => undefined)} />} />
          </div>
        )}
        {p.tab === 'vault' && (
          <div id="panel-vault" role="tabpanel" aria-labelledby="tab-vault" className="absolute inset-0">
            <VaultPanel mfaEnabled={p.mfaEnabled} />
          </div>
        )}
        {p.tab === 'info' && (
          <div id="panel-info" role="tabpanel" aria-labelledby="tab-info" className="absolute inset-0">
            <InfoPanel sessionId={p.sessionId} model={p.model} effortLabel={p.effortLabel} views={p.views} sessionTokens={p.sessionTokens} onExport={p.onExport} />
          </div>
        )}
        {p.tab === 'goals' && (
          <div id="panel-goals" role="tabpanel" aria-labelledby="tab-goals" className="absolute inset-0">
            <GoalsPanel refreshKey={p.wsVersion} onChanged={p.onWsChanged} />
          </div>
        )}
        {p.tab === 'ideas' && (
          <div id="panel-ideas" role="tabpanel" aria-labelledby="tab-ideas" className="absolute inset-0">
            <IdeasPanel refreshKey={p.wsVersion} onPromoted={p.onWsChanged} />
          </div>
        )}
        {p.tab === 'schedule' && (
          <div id="panel-schedule" role="tabpanel" aria-labelledby="tab-schedule" className="absolute inset-0">
            <SchedulePanel visible={p.visible} />
          </div>
        )}
        {p.tab === 'agent' && (
          <div id="panel-agent" role="tabpanel" aria-labelledby="tab-agent" className="absolute inset-0">
            <AgentPanel visible={p.visible} />
          </div>
        )}
        {p.tab === 'workspace' && (
          <div id="panel-workspace" role="tabpanel" aria-labelledby="tab-workspace" className="absolute inset-0">
            <WorkspaceSettingsPanel status={p.wsStatus ?? null} onSaved={() => p.onWsChanged?.()} onRefresh={() => p.onWsChanged?.()} />
          </div>
        )}
      </div>
    </aside>
  );
}

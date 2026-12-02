// Client helpers + types for the Hermes Workspace API (/api/hermes/workspace/**).
import { ht } from './i18n-helper';
export type GoalStatus = 'todo' | 'doing' | 'done' | 'dropped';

export interface GoalTask {
  id: number;
  title: string;
  done: boolean;
}
export interface Goal {
  id: number;
  title: string;
  notes: string;
  category: string;
  status: GoalStatus;
  priority: number;
  due: string | null;
  created_at: number;
  updated_at: number;
  cat_state: string;
  progress: number;
  total: number;
  done: number;
  source: string;
  tasks: GoalTask[];
}
export interface Idea {
  id: number;
  text: string;
  category: string;
  tags: string[];
  created_at: number;
  promoted_goal_id: number | null;
  cat_state: string;
  source: string;
}
export interface WorkspaceSettings {
  proactiveEnabled: boolean;
  intervalMin: number;
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  dailyCap: number;
  cameraAlerts: boolean;
  cameraAlertsInQuiet: boolean;
  eventAlerts: boolean;
  briefingEnabled: boolean;
  briefingMorning: string;
  briefingEvening: string;
  pushEnabled: boolean;
  pushPreview: boolean;
  mediaCleanupEnabled: boolean;
  mediaRetentionDays: number;
  /** 0 = no size cap */
  mediaMaxMb: number;
  categories: string[];
}
/** GET /api/hermes/workspace/storage */
export interface StorageInfo {
  hermesMediaMb: number;
  hermesMediaCount: number;
  camera: { mb: number; count: number; retentionDays: number | null } | null;
  lastCleanupAt: number | null;
  lastFreedMb: number;
  enabled: boolean;
  retentionDays: number;
  maxMb: number;
}
export interface WorkspaceStatus {
  mainSessionId: string | null;
  hiddenSessionIds: string[];
  unread: number;
  running: boolean;
  runningStatus: string | null;
  runningTitle: string | null;
  proactiveEnabled: boolean;
  nextWakeAt: number | null;
  lastWakeAt: number | null;
  dayCount: number;
  dailyCap: number;
  quietNow: boolean;
  goalsOverdue: number;
  goalsDueToday: number;
  camera: { available: boolean; armed: boolean | null };
  now: number;
}
export interface CameraItem {
  id: number;
  ts: number;
  type: string;
  source: string;
  duration: number | null;
  hasFile: boolean;
  hasThumb: boolean;
}

/** Camera library media is served by the camera package's authenticated route. */
export const cameraMediaUrl = (id: number, kind: 'thumb' | 'file' = 'file', download = false) =>
  `/api/camera/events/${id}?kind=${kind}${download ? '&download=1' : ''}`;

export class WsError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function ws<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/hermes/workspace${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  const j = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new WsError(res.status, (j && j.error) || ht('hermes.wa.req_fail'));
  return j as T;
}

const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** Today's date key in Asia/Jakarta (YYYY-MM-DD). */
export function wibDay(ms = Date.now()): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

export function dueState(due: string | null, status: GoalStatus, now = Date.now()): 'overdue' | 'today' | 'soon' | null {
  if (!due || status === 'done' || status === 'dropped') return null;
  const day = due.slice(0, 10);
  const today = wibDay(now);
  if (day < today) return 'overdue';
  if (day === today) {
    if (due.length > 10) {
      const hm = new Date(now).toLocaleTimeString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
      return due.slice(11, 16) < hm ? 'overdue' : 'today';
    }
    return 'today';
  }
  return Date.parse(day) - Date.parse(today) <= 3 * 86400_000 ? 'soon' : null;
}

export function fmtDue(due: string): string {
  const [y, m, d] = due.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return due;
  const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${dow} ${d} ${MONTHS[m - 1]}${due.length > 10 ? ` ${due.slice(11, 16)}` : ''}`;
}

export function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(ht('hermes.loc'), { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }).replace('.', ':');
}

export function fmtRel(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return ht('hermes.rel.now');
  if (s < 3600) return ht('hermes.rel.min', { n: Math.floor(s / 60) });
  if (s < 86400) return ht('hermes.rel.hour', { n: Math.floor(s / 3600) });
  return ht('hermes.rel.day', { n: Math.floor(s / 86400) });
}

export function fmtIn(ms: number, now = Date.now()): string {
  const s = Math.round((ms - now) / 1000);
  if (s <= 60) return ht('hermes.in.soon');
  if (s < 3600) return ht('hermes.in.min', { n: Math.round(s / 60) });
  if (s < 86400) return ht('hermes.in.hm', { h: Math.floor(s / 3600), m: Math.round((s % 3600) / 60) });
  return ht('hermes.in.day', { n: Math.floor(s / 86400) });
}

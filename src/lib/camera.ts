// Server-only helpers for the camera (/camera, /api/camera/*).
// The manager lives in the server.js process (globalThis.__camera, server/camera.js) so the single
// ffmpeg process and the recording buffer outlive requests. Route handlers share that process.
import path from 'node:path';
import { createRequire } from 'node:module';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserFromCookie, type UserRow } from './auth';
import { canAccess } from './rbac';
import { logAudit, auditCtx } from './audit';
import { isOriginAllowed } from './origin';

export interface CameraZone {
  x: number;
  y: number;
  w: number;
  h: number;
  mode: 'include' | 'exclude';
}

export interface CameraSettings {
  sensitivity: number;
  minArea: number;
  preRollSec: number;
  postRollSec: number;
  liveFps: number;
  liveWidth: number;
  retentionDays: number;
  maxDiskGb: number;
  maxClipSec: number;
  armOnBoot: boolean;
  armed: boolean;
  zones: CameraZone[];
  device: string;
  faces: boolean;
  faceThreshold: number;
  faceAlertUnknown: boolean;
  audio: boolean;
  audioDevice: string;
  soundTrigger: boolean;
  soundThresholdDb: number;
  soundCooldownSec: number;
  audioFilter: 'off' | 'light' | 'strong';
  talk: boolean;
  talkChime: boolean;
  talkVolume: number;
}

/** Intercom state: `active` = somebody is talking to the laptop right now. */
export interface CameraTalkStatus {
  enabled: boolean;
  available: boolean;
  active: boolean;
  /** audio is flowing right now (not only an open, silent session) */
  talking: boolean;
  by: string | null;
  since: number;
}

/** Server microphone state. `live` = the mic is open right now; `level` is dBFS (-90..0). */
export interface CameraAudioStatus {
  enabled: boolean;
  live: boolean;
  device: string | null;
  level: number;
  listeners: number;
  error: string | null;
  trigger: boolean;
  recordsAudio: boolean;
}

/** One tracked face: normalised box (0..1 of the frame) and its whitelist label. */
export interface FaceItem {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  name: string | null;
  known: boolean;
  unknown: boolean;
  pending: boolean;
}

export interface CameraPerson {
  id: number;
  name: string;
  note: string;
  created: number;
  samples: number;
  hasThumb: boolean;
}

export interface EnrollResult {
  ok: boolean;
  error?: string;
  reasons?: string[];
  messages?: string[];
  yaw?: number;
  px?: number;
  sharp?: number;
  person?: CameraPerson;
}

export interface CameraStatus {
  installed: boolean;
  running: boolean;
  starting: boolean;
  viewers: number;
  armed: boolean;
  recording: { id: number; kind: 'motion' | 'manual'; since: number; peak: number } | null;
  motion: { score: number; active: boolean; box: number[] | null; at: number; lighting: boolean };
  device: string | null;
  error: string | null;
  storage: { count: number; bytes: number; freeBytes: number | null; maxBytes: number; lowDisk: boolean };
  settings: CameraSettings;
  faces: { enabled: boolean; available: boolean; people: number; active: boolean; items: FaceItem[]; at: number };
  audio: CameraAudioStatus;
  talk: CameraTalkStatus;
}

export interface CameraEvent {
  id: number;
  ts: number;
  type: 'motion' | 'manual' | 'snapshot' | 'upload';
  source: 'server' | 'browser';
  duration: number | null;
  hasFile: boolean;
  hasThumb: boolean;
  score: number | null;
  bytes: number;
  mediaType: string | null;
  live: boolean;
  kind?: 'motion' | 'manual';
  audio?: boolean;
  trigger?: 'sound';
  box?: number[];
  people?: string[];
  unknown?: number;
}

export interface CameraApi {
  status(): CameraStatus;
  subscribeState(cb: (s: CameraStatus) => void): () => void;
  attachViewer(cb: (jpeg: Buffer) => void): { id: number; detach(): void };
  setArmed(on: boolean): CameraStatus;
  startManual(): { ok: boolean; id?: number; error?: string };
  stopManual(): { ok: boolean; id?: number; error?: string };
  snapshot(): Promise<{ ok: boolean; event?: CameraEvent; error?: string }>;
  updateSettings(patch: Partial<CameraSettings>): CameraStatus;
  getSettings(): CameraSettings;
  listEvents(f: { day?: string; type?: string; source?: string; person?: string; unknown?: boolean; before?: number; limit?: number }): { events: CameraEvent[]; hasMore: boolean };
  listDays(limit?: number): { day: string; count: number }[];
  getEvent(id: number): CameraEvent | null;
  mediaFor(id: number, kind: 'file' | 'thumb'): { abs: string; type: string; size: number; name: string; event: CameraEvent } | null;
  deleteEvent(id: number): boolean;
  heatmap(days: number): { w: number; h: number; grid: number[]; events: number; days: number };
  purge(): { deleted: number; freed: number };
  uploadChunk(q: {
    userId: number;
    sid: string;
    n: number;
    last: boolean;
    buf: Buffer;
    kind?: 'clip' | 'snapshot';
    source?: 'server' | 'browser';
    durationSec?: number;
    score?: number;
    meta?: { kind?: string; box?: number[]; people?: string[]; unknown?: number; audio?: boolean };
  }): Promise<{ ok: boolean; event?: CameraEvent; error?: string; status?: number }>;
  listDevices(): Promise<string[]>;
  listAudioDevices(): Promise<string[]>;
  /** Live listen: s16le 16 kHz mono PCM chunks. null when the microphone is off or too many listeners. */
  attachListener(cb: (pcm: Buffer) => void, end?: () => void): { id: number; detach(): void } | null;
  installed(): boolean;
  faces: {
    status(): { installed: boolean; people: CameraPerson[]; limits: { MAX_PEOPLE: number; MAX_SAMPLES: number } };
    thumb(id: number): Buffer | null;
    create(name: unknown, note: unknown): { ok: boolean; error?: string; person?: CameraPerson };
    update(id: number, patch: { name?: unknown; note?: unknown }): { ok: boolean; status?: number; error?: string; person?: CameraPerson; renamed?: boolean };
    remove(id: number): { ok: boolean; status?: number; error?: string; name?: string; samples?: number };
    addSample(id: number, o: { from?: 'server'; jpeg?: Buffer }): Promise<EnrollResult & { status?: number }>;
    watch(sid: string, on: boolean): boolean;
    recognizeDevice(q: { userId: number; sid: string; jpeg: Buffer; armed: boolean }): Promise<{ ok: boolean; status?: number; error?: string; busy?: boolean; w?: number; h?: number; faces?: FaceItem[]; newUnknown?: number; people?: string[] }>;
  };
}

type G = typeof globalThis & { __camera?: CameraApi };

export function camera(): CameraApi {
  const g = globalThis as G;
  if (g.__camera) return g.__camera;
  const root = process.cwd();
  // Computed path: keeps the bundler from inlining the CommonJS server module.
  const req = createRequire(path.join(root, 'package.json'));
  const mod = req(path.join(root, 'server', 'camera.js')) as { boot(): CameraApi };
  return mod.boot();
}

export type CameraGuard = { res: NextResponse; user?: undefined } | { user: UserRow; res?: undefined };

/** Admin + 'camera' permission; mutating requests also need a same-site Origin (CSRF). */
export function cameraGuard(req: NextRequest, opts: { mutating?: boolean } = {}): CameraGuard {
  const user = getSessionUserFromCookie(req.headers.get('cookie'));
  if (!user) return { res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (user.role !== 'admin' || !canAccess(user.role, 'camera')) {
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'security.forbidden',
      detail: `${req.method} ${req.nextUrl.pathname} (role ${user.role})`,
      category: 'security',
      severity: 'warning',
      ...auditCtx(req),
    });
    return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  if (opts.mutating && !isOriginAllowed(req.headers)) {
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'security.csrf.blocked',
      detail: `${req.method} ${req.nextUrl.pathname}`,
      category: 'security',
      severity: 'warning',
      ...auditCtx(req),
    });
    return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  return { user };
}

/** Audit entry (category 'system', action camera.*). Never contains frame content. */
export function cameraAudit(
  req: NextRequest,
  user: UserRow,
  action: string,
  detail: string,
  severity: 'info' | 'warning' | 'critical' = 'info',
): void {
  logAudit({ userId: user.id, username: user.username, action, detail, category: 'system', severity, ...auditCtx(req) });
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  const b = (await req.json().catch(() => null)) as unknown;
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

export const NO_STORE = { 'cache-control': 'no-store, no-transform' };

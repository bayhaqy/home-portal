// Browser-side helpers for /camera: typed fetch wrappers, upload, formatting.
import { ct, ctag } from './lang';
import type { CameraAudioStatus, CameraEvent, CameraPerson, CameraSettings, CameraStatus, CameraTalkStatus, EnrollResult, FaceItem } from '@/lib/camera';

export type { CameraAudioStatus, CameraEvent, CameraPerson, CameraSettings, CameraStatus, CameraTalkStatus, EnrollResult, FaceItem };

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...init });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ApiError(body?.error || ct()('camera.fail_status', { n: res.status }), res.status);
  return body as T;
}

const json = (method: string, data: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

export const api = {
  status: (devices = false) => call<CameraStatus & { devices?: string[]; audioDevices?: string[] }>(`/api/camera/status${devices ? '?devices=1' : ''}`),
  arm: (armed: boolean) => call<CameraStatus>('/api/camera/arm', json('POST', { armed })),
  snapshot: () => call<{ event: CameraEvent }>('/api/camera/snapshot', { method: 'POST' }),
  record: (action: 'start' | 'stop') => call<{ ok: boolean; status: CameraStatus }>('/api/camera/record', json('POST', { action })),
  settings: (patch: Partial<CameraSettings>) => call<CameraStatus>('/api/camera/settings', json('PUT', patch)),
  events: (q: { day?: string; type?: string; source?: string; person?: string; unknown?: string; before?: number; limit?: number }) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') sp.set(k, String(v));
    return call<{ events: CameraEvent[]; hasMore: boolean; days?: { day: string; count: number }[] }>(`/api/camera/events?${sp}`);
  },
  remove: (id: number) => call<{ ok: boolean }>(`/api/camera/events/${id}`, { method: 'DELETE' }),
  people: () => call<{ installed: boolean; people: CameraPerson[]; limits: { MAX_PEOPLE: number; MAX_SAMPLES: number } }>('/api/camera/people'),
  addPerson: (name: string, note = '') => call<{ person: CameraPerson }>('/api/camera/people', json('POST', { name, note })),
  editPerson: (id: number, patch: { name?: string; note?: string }) => call<{ person: CameraPerson }>(`/api/camera/people/${id}`, json('PATCH', patch)),
  removePerson: (id: number) => call<{ ok: boolean }>(`/api/camera/people/${id}`, { method: 'DELETE' }),
  /** One enrollment sample: from the server webcam (no body) or an image Blob. A quality rejection comes back as ok:false, not as an exception. */
  addSample: async (id: number, src: Blob | 'server'): Promise<EnrollResult> => {
    const res = await fetch(`/api/camera/people/${id}/samples${src === 'server' ? '?from=server' : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: src === 'server' ? undefined : { 'content-type': 'application/octet-stream' },
      body: src === 'server' ? undefined : src,
    });
    const body = (await res.json().catch(() => null)) as EnrollResult | null;
    if (!body) throw new ApiError(ct()('camera.fail_status', { n: res.status }), res.status);
    if (!res.ok && !body.reasons) throw new ApiError(body.error || ct()('camera.fail_status', { n: res.status }), res.status);
    return body;
  },
  faceWatch: (sid: string, on: boolean) => call<{ ok: boolean }>('/api/camera/faces/watch', json('POST', { sid, on })),
  faceFrame: (sid: string, blob: Blob, armed: boolean) =>
    call<{ busy: boolean; w: number; h: number; faces: FaceItem[]; people: string[] }>(`/api/camera/faces/frame?sid=${sid}${armed ? '&armed=1' : ''}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob }),
  heatmap: (days = 7) => call<{ w: number; h: number; grid: number[]; events: number; days: number }>(`/api/camera/heatmap?days=${days}`),
};

export const mediaUrl = (id: number, kind: 'file' | 'thumb' = 'file', download = false) =>
  `/api/camera/events/${id}?kind=${kind}${download ? '&download=1' : ''}`;

const CHUNK = 1400 * 1024;

function randomSid(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Upload a Blob in <=1.4 MB chunks (the portal caps request bodies at 2 MB). */
export async function uploadBlob(
  blob: Blob,
  o: { kind: 'clip' | 'snapshot'; src?: 'server' | 'browser'; durationSec?: number; score?: number; mk?: 'motion' | 'manual'; people?: string[]; unknown?: number; audio?: boolean; onProgress?: (f: number) => void },
): Promise<CameraEvent | null> {
  const sid = randomSid();
  const total = Math.max(1, Math.ceil(blob.size / CHUNK));
  let event: CameraEvent | null = null;
  for (let n = 0; n < total; n++) {
    const last = n === total - 1;
    const sp = new URLSearchParams({ sid, n: String(n), last: last ? '1' : '0', kind: o.kind });
    if (o.src === 'server') sp.set('src', 'server');
    if (last) {
      if (o.durationSec) sp.set('dur', String(Math.round(o.durationSec * 10) / 10));
      if (o.score !== undefined) sp.set('score', String(o.score));
      if (o.mk) sp.set('mk', o.mk);
      if (o.people?.length) sp.set('pp', o.people.join('|'));
      if (o.unknown) sp.set('uk', String(o.unknown));
      if (o.audio) sp.set('au', '1');
    }
    const r = await call<{ ok: boolean; event: CameraEvent | null }>(`/api/camera/upload?${sp}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: blob.slice(n * CHUNK, (n + 1) * CHUNK),
    });
    if (last) event = r.event;
    o.onProgress?.((n + 1) / total);
  }
  return event;
}

export const fmtBytes = (b: number) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export const fmtDur = (s: number | null) => {
  if (s === null) return '';
  const t = Math.round(s);
  return t >= 60 ? `${Math.floor(t / 60)}m ${String(t % 60).padStart(2, '0')}s` : `${t} s`;
};

export const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString(ctag(), { hour: '2-digit', minute: '2-digit', hour12: false }).replace('.', ':');

export function fmtDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const today = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(dt, today)) return ct()('camera.today');
  const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (same(dt, yest)) return ct()('camera.yesterday');
  return dt.toLocaleDateString(ctag(), { day: 'numeric', month: 'short' });
}

export function typeLabel(type: CameraEvent['type']): string {
  const t = ct();
  return type === 'motion' ? t('camera.type.motion') : type === 'snapshot' ? t('camera.type.photo') : t('camera.type.rec');
}

export function randomHex(): string {
  return randomSid();
}

export function pickMime(): string {
  const c = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  if (typeof MediaRecorder === 'undefined') return '';
  return c.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}

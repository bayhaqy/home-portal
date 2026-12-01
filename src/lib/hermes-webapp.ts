// Typed access to the Hermes webapp client (server/hermes-webapp-client.js): strict allowlist of the
// same REST routes the browser Desktop (webapp.example.com) uses, credentials read server-side only.
import path from 'node:path';
import { createRequire } from 'node:module';

export interface WebappResult {
  status: number;
  body: unknown;
  lane?: 'gateway' | 'webapp' | 'dashboard';
  audit?: { action: string; detail: string };
}
export interface WebappAvailability {
  gateway: boolean;
  web: { available: boolean; lane: string | null };
}
interface WebappClient {
  call(i: { method: string; path: string; query?: Record<string, string>; body?: unknown }, opts?: { internal?: boolean }): Promise<WebappResult>;
  availability(): Promise<WebappAvailability>;
}
interface WebappModule {
  client(): WebappClient;
  WebappError: new (status: number, message: string) => Error & { status: number };
}
interface MediaModule {
  mediaIndex(c: WebappClient, o?: { sessions?: number }): Promise<{ items: unknown[]; scanned: number }>;
}

function load<T>(file: string): T {
  const root = process.cwd();
  return createRequire(path.join(root, 'package.json'))(path.join(root, 'server', file)) as T;
}

export function webappClient(): WebappClient {
  return load<WebappModule>('hermes-webapp-client.js').client();
}

export function isWebappError(e: unknown): e is Error & { status: number } {
  return !!e && typeof e === 'object' && typeof (e as { status?: unknown }).status === 'number' && e instanceof Error;
}

// 60 s memo: opening the gallery repeatedly must not re-scan every transcript.
const mediaMemo = new Map<number, { at: number; v: Promise<{ items: unknown[]; scanned: number }> }>();

export function webappMediaIndex(sessions = 12) {
  const hit = mediaMemo.get(sessions);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const v = load<MediaModule>('hermes-webapp-media.js').mediaIndex(webappClient(), { sessions });
  mediaMemo.set(sessions, { at: Date.now(), v });
  v.catch(() => mediaMemo.delete(sessions));
  return v;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { getDb } from './db';
import { brandName } from './brand';

export interface AppEntry {
  id: number;
  name: string;
  url: string;
  description: string | null;
  sort_order: number;
  created_at: string;
  category: string | null;
  icon: string | null;
}

export interface IngressEntry {
  hostname: string;
  service: string;
  kind: 'http' | 'tcp';
}

export interface DiscoveredApp {
  hostname: string;
  url: string;
  name: string;
  description: string;
  category: string;
  kind: 'http' | 'tcp';
}

export interface AppStatus {
  state: 'online' | 'offline' | 'unknown';
  ms: number | null;
  kind: 'http' | 'tcp' | null;
  checkedAt: string;
}

/** Seed entries: just the portal itself (HOME_BRAND_NAME / HOME_PUBLIC_ORIGIN). Add the rest in the Applications page. */
function defaultApps(): { name: string; url: string; description: string; category: string; sort_order: number }[] {
  const origin = (process.env.HOME_PUBLIC_ORIGIN || '').split(',')[0].trim().replace(/\/+$/, '');
  return [
    {
      name: brandName(),
      url: origin || `http://localhost:${Number(process.env.HOME_PORT) || 3101}`,
      description: 'Portal utama — terminal, Remote Desktop, dan manajemen user.',
      category: 'Portal',
      sort_order: 1,
    },
  ];
}

let migrated = false;
function migrate(): void {
  if (migrated) return;
  const db = getDb();
  const cols = (db.prepare('PRAGMA table_info(applications)').all() as Record<string, unknown>[]).map((c) =>
    String(c.name),
  );
  if (!cols.includes('category')) db.exec('ALTER TABLE applications ADD COLUMN category TEXT');
  if (!cols.includes('icon')) db.exec('ALTER TABLE applications ADD COLUMN icon TEXT');
  // Backfill the category of seeded entries (only when untouched).
  for (const d of defaultApps()) {
    db.prepare('UPDATE applications SET category = ? WHERE name = ? AND category IS NULL').run(d.category, d.name);
  }
  migrated = true;
}

function toApp(r: Record<string, unknown>): AppEntry {
  return {
    id: Number(r.id),
    name: String(r.name),
    url: String(r.url),
    description: r.description == null ? null : String(r.description),
    sort_order: Number(r.sort_order),
    created_at: String(r.created_at),
    category: r.category == null ? null : String(r.category),
    icon: r.icon == null ? null : String(r.icon),
  };
}

function ensureSeeded(): void {
  migrate();
  const row = getDb().prepare('SELECT COUNT(*) AS n FROM applications').get() as { n: number };
  if (Number(row.n) > 0) return;
  const now = new Date().toISOString();
  const insert = getDb().prepare(
    'INSERT INTO applications (name, url, description, category, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const a of defaultApps()) insert.run(a.name, a.url, a.description, a.category, a.sort_order, now);
}

export function listApps(): AppEntry[] {
  ensureSeeded();
  const rows = getDb()
    .prepare('SELECT * FROM applications ORDER BY sort_order ASC, id ASC')
    .all() as Record<string, unknown>[];
  return rows.map(toApp);
}

export function getApp(id: number): AppEntry | null {
  ensureSeeded();
  const r = getDb().prepare('SELECT * FROM applications WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return r ? toApp(r) : null;
}

export function addApp(
  name: string,
  url: string,
  description: string | null,
  category: string | null = null,
): AppEntry {
  ensureSeeded();
  const max = getDb().prepare('SELECT MAX(sort_order) AS m FROM applications').get() as { m: number | null };
  const now = new Date().toISOString();
  const result = getDb()
    .prepare(
      'INSERT INTO applications (name, url, description, category, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(name, url, description, category, Number(max.m ?? 0) + 1, now);
  return getApp(Number(result.lastInsertRowid)) as AppEntry;
}

export function updateApp(
  id: number,
  f: { name: string; url: string; description: string | null; category: string | null },
): AppEntry | null {
  ensureSeeded();
  getDb()
    .prepare('UPDATE applications SET name = ?, url = ?, description = ?, category = ? WHERE id = ?')
    .run(f.name, f.url, f.description, f.category, id);
  return getApp(id);
}

export function deleteApp(id: number): void {
  getDb().prepare('DELETE FROM applications WHERE id = ?').run(id);
}

/** Move an app one step up/down; renormalizes sort_order. Returns false if not found. */
export function moveApp(id: number, direction: 'up' | 'down'): boolean {
  const apps = listApps();
  const i = apps.findIndex((a) => a.id === id);
  if (i < 0) return false;
  const j = direction === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < apps.length) {
    const t = apps[i];
    apps[i] = apps[j];
    apps[j] = t;
  }
  const upd = getDb().prepare('UPDATE applications SET sort_order = ? WHERE id = ?');
  apps.forEach((a, idx) => upd.run(idx + 1, a.id));
  return true;
}

export function validAppUrl(url: string): boolean {
  if (url.length > 512 || !/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/\S*)?$/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------- Cloudflare Tunnel discovery ----------

const CF_CONFIG = path.join(os.homedir(), '.cloudflared', 'config.yml');

/** Tiny line-based parser for the `ingress:` list of cloudflared config.yml. */
export function readIngress(): IngressEntry[] {
  let text: string;
  try {
    text = fs.readFileSync(CF_CONFIG, 'utf8');
  } catch {
    return [];
  }
  const out: IngressEntry[] = [];
  let inIngress = false;
  let cur: { hostname?: string; service?: string; indent?: number } | null = null;
  const flush = () => {
    if (cur && cur.hostname && cur.service) {
      out.push({
        hostname: cur.hostname.toLowerCase(),
        service: cur.service,
        kind: /^(tcp|ssh|rdp):\/\//i.test(cur.service) ? 'tcp' : 'http',
      });
    }
    cur = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^ingress:\s*$/.test(line)) {
      inIngress = true;
      continue;
    }
    if (!inIngress) continue;
    if (!/^\s/.test(line) && !line.startsWith('-')) break; // next top-level key
    const m = line.match(/^(\s*)(-\s+)?([A-Za-z]+):\s*(.*)$/);
    if (!m) continue;
    const isItem = Boolean(m[2]);
    // Only entry-level keys (item line, or indent aligned with the first key after "- ").
    if (isItem) {
      flush();
      cur = {};
    }
    if (!cur) continue;
    const entryIndent = isItem ? m[1].length + (m[2] as string).length : null;
    if (entryIndent !== null) cur.indent = entryIndent;
    else if (m[1].length !== cur.indent) continue; // nested (originRequest)
    const val = m[4].replace(/^["']|["']$/g, '').trim();
    if (m[3] === 'hostname') cur.hostname = val;
    else if (m[3] === 'service') cur.service = val;
  }
  flush();
  return out;
}

/** Optional friendly names for discovered tunnel hostnames, keyed by exact hostname. Empty by default. */
const KNOWN: Record<string, { name: string; description: string; category: string }> = {};

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function discoverApps(): DiscoveredApp[] {
  const saved = new Set(listApps().map((a) => hostOf(a.url)));
  return readIngress()
    .filter((e) => !saved.has(e.hostname))
    .map((e) => {
      const k = KNOWN[e.hostname];
      const sub = e.hostname.split('.')[0];
      return {
        hostname: e.hostname,
        url: `https://${e.hostname}`,
        name: k ? k.name : sub.charAt(0).toUpperCase() + sub.slice(1),
        description: k ? k.description : `Terdeteksi dari Cloudflare Tunnel (${e.service}).`,
        category: k ? k.category : 'Umum',
        kind: e.kind,
      };
    });
}

// ---------- Health checks ----------

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; v: AppStatus }>();

function checkTcp(service: string): Promise<AppStatus> {
  return new Promise((resolve) => {
    const started = Date.now();
    let host = 'localhost';
    let port = 0;
    try {
      const u = new URL(service);
      host = u.hostname || 'localhost';
      port = Number(u.port);
    } catch {
      /* ignore */
    }
    const done = (state: AppStatus['state'], ms: number | null) =>
      resolve({ state, ms, kind: 'tcp', checkedAt: new Date().toISOString() });
    if (!port) return done('unknown', null);
    const s = net.connect({ host, port });
    s.setTimeout(1500);
    s.once('connect', () => {
      const ms = Date.now() - started;
      s.destroy();
      done('online', ms);
    });
    s.once('timeout', () => {
      s.destroy();
      done('offline', null);
    });
    s.once('error', () => {
      s.destroy();
      done('offline', null);
    });
  });
}

async function checkHttp(service: string): Promise<AppStatus> {
  const started = Date.now();
  const mk = (state: AppStatus['state'], ms: number | null): AppStatus => ({
    state,
    ms,
    kind: 'http',
    checkedAt: new Date().toISOString(),
  });
  try {
    const res = await fetch(service, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(1500),
      headers: { 'user-agent': 'home-portal-healthcheck' },
    });
    const ms = Date.now() - started;
    res.body?.cancel().catch(() => undefined);
    return mk(res.status < 500 ? 'online' : 'offline', ms);
  } catch {
    return mk('offline', null);
  }
}

async function checkCached(key: string, e: IngressEntry | undefined, force: boolean): Promise<AppStatus> {
  if (!e) return { state: 'unknown', ms: null, kind: null, checkedAt: new Date().toISOString() };
  const hit = cache.get(key);
  // force=1 (any role can send it) still reuses a result younger than 3 s, so
  // the endpoint cannot be used to hammer local services.
  const ttl = force ? 3_000 : TTL_MS;
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  const v = e.kind === 'tcp' ? await checkTcp(e.service) : await checkHttp(e.service);
  cache.set(key, { at: Date.now(), v });
  return v;
}

/** Statuses keyed by hostname for saved apps and discovered entries. */
export async function checkStatuses(force = false): Promise<Record<string, AppStatus>> {
  const ingress = readIngress();
  const byHost = new Map(ingress.map((e) => [e.hostname, e]));
  const hosts = new Set<string>(
    listApps()
      .map((a) => hostOf(a.url))
      .filter(Boolean),
  );
  for (const e of ingress) hosts.add(e.hostname);
  const list = [...hosts];
  const results = await Promise.all(list.map((h) => checkCached(h, byHost.get(h), force)));
  const out: Record<string, AppStatus> = {};
  list.forEach((h, i) => {
    out[h] = results[i];
  });
  return out;
}

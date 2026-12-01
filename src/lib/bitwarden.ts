// Server-only bridge to the Bitwarden CLI (`bw`) for /vault.
//
// Security model
//  - `bw` runs as a child process with an ARGS ARRAY, never through a shell.
//    The npm shim (bw.cmd) is resolved to its JS entry and run with
//    process.execPath, so no cmd.exe is involved.
//  - The master password exists only in the env of the single `bw unlock`
//    child (BW_PASSWORD_UNLOCK); it is never in argv, logs or storage.
//  - The session key returned by `bw unlock --raw` lives only in this process'
//    memory (globalThis singleton so every Next route bundle shares it) and is
//    handed to children via env BW_SESSION.
//  - Item JSON for create/edit is base64-encoded and written to the child's
//    stdin, never argv.
//  - Auto-lock: 30 min without vault activity, explicit "Kunci", and on the
//    first use after a server (re)start if the CLI still reports unlocked.
//  - The decrypted item list is cached in memory for at most 60 s and dropped
//    on lock.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logAudit } from './audit';

export type BwStatus = 'unauthenticated' | 'locked' | 'unlocked';

export interface BwStatusInfo {
  status: BwStatus;
  userEmail: string | null;
  serverUrl: string | null;
  lastSync: string | null;
}

export const IDLE_LOCK_MS = 30 * 60 * 1000;
export const STEP_UP_MS = 5 * 60 * 1000;
const CACHE_MS = 60 * 1000;
const STATUS_CACHE_MS = 10 * 1000;

// ------------------------------------------------------------------ errors

export type BwErrorCode = 'locked' | 'unauthenticated' | 'not_found' | 'not_installed' | 'failed';

export class BwError extends Error {
  code: BwErrorCode;
  constructor(message: string, code: BwErrorCode = 'failed') {
    super(message);
    this.code = code;
  }
}

// ------------------------------------------------------------ CLI resolve

interface Resolved {
  cmd: string;
  prefix: string[];
}

function npmJsEntry(dir: string): string | null {
  const js = path.join(dir, 'node_modules', '@bitwarden', 'cli', 'build', 'bw.js');
  return fs.existsSync(js) ? js : null;
}

function resolveExplicit(p: string): Resolved | null {
  if (!path.isAbsolute(p) || !fs.existsSync(p)) return null;
  const ext = path.extname(p).toLowerCase();
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') return { cmd: process.execPath, prefix: [p] };
  if (ext === '.cmd' || ext === '.bat' || ext === '.ps1') {
    // npm shim -> run its JS entry directly (no shell).
    const js = npmJsEntry(path.dirname(p));
    return js ? { cmd: process.execPath, prefix: [js] } : null;
  }
  if (ext === '.exe') return { cmd: p, prefix: [] };
  if (ext === '' && process.platform !== 'win32') return { cmd: p, prefix: [] };
  return null;
}

let resolvedCache: { at: number; r: Resolved | null } | null = null;

export function resolveBwCli(): Resolved | null {
  const now = Date.now();
  if (resolvedCache && now - resolvedCache.at < 60_000) return resolvedCache.r;
  let r: Resolved | null = null;
  const explicit = process.env.BW_CLI_PATH?.trim();
  if (explicit) {
    r = resolveExplicit(explicit);
  } else {
    if (process.env.APPDATA) {
      const js = npmJsEntry(path.join(process.env.APPDATA, 'npm'));
      if (js) r = { cmd: process.execPath, prefix: [js] };
    }
    if (!r) {
      // Standalone native build on PATH (bw.exe / bw).
      const exe = process.platform === 'win32' ? 'bw.exe' : 'bw';
      for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (!dir) continue;
        const cand = path.join(dir, exe);
        if (fs.existsSync(cand)) {
          r = { cmd: cand, prefix: [] };
          break;
        }
        const js = process.platform === 'win32' && fs.existsSync(path.join(dir, 'bw.cmd')) ? npmJsEntry(dir) : null;
        if (js) {
          r = { cmd: process.execPath, prefix: [js] };
          break;
        }
      }
    }
  }
  resolvedCache = { at: now, r };
  return r;
}

// ------------------------------------------------------------------ runner

export interface BwRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: boolean;
}

let queue: Promise<unknown> = Promise.resolve();

/** Serialized: the CLI keeps one data.json, and the host has little RAM. */
function runBw(
  args: string[],
  opts: { session?: string | null; stdin?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<BwRun> {
  const job = queue.then(() => runBwNow(args, opts));
  queue = job.catch(() => undefined);
  return job;
}

 
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

function runBwNow(
  args: string[],
  opts: { session?: string | null; stdin?: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<BwRun> {
  return new Promise((resolve) => {
    const cli = resolveBwCli();
    if (!cli) {
      resolve({ code: null, stdout: '', stderr: 'not_installed', timedOut: false, spawnError: true });
      return;
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Use the default per-user data dir (the owner's `bw login` lives there).
    delete env.BITWARDENCLI_APPDATA_DIR;
    delete env.BW_SESSION;
    delete env.BW_PASSWORD_UNLOCK;
    delete env.BW_RESPONSE;
    delete env.BW_QUIET;
    delete env.BW_CLEANEXIT;
    delete env.NODE_OPTIONS;
    env.BW_NOINTERACTION = 'true';
    env.NO_COLOR = '1';
    env.FORCE_COLOR = '0';
    env.NODE_NO_WARNINGS = '1';
    if (opts.session) env.BW_SESSION = opts.session;
    if (opts.env) Object.assign(env, opts.env);
    let child;
    try {
      child = spawn(cli.cmd, [...cli.prefix, ...args, '--nointeraction'], {
        env,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, spawnError: true });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;
    const finish = (r: BwRun) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ code: null, stdout: '', stderr: '', timedOut: true, spawnError: false });
    }, opts.timeoutMs ?? 60_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (stdout.length < 64_000_000) stdout += d;
    });
    child.stderr.on('data', (d: string) => {
      if (stderr.length < 64_000) stderr += d;
    });
    child.on('error', () => finish({ code: null, stdout: '', stderr: '', timedOut, spawnError: true }));
    child.on('close', (code) =>
      finish({ code, stdout, stderr: stderr.replace(ANSI_RE, ''), timedOut, spawnError: false }),
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.stdin ?? '');
  });
}

/** Turn a failed run into a BwError with a safe Indonesian message. */
function failure(r: BwRun): BwError {
  if (r.spawnError) {
    return r.stderr === 'not_installed'
      ? new BwError('Bitwarden CLI tidak ditemukan di server (atur BW_CLI_PATH).', 'not_installed')
      : new BwError('Bitwarden CLI gagal dijalankan.');
  }
  if (r.timedOut) return new BwError('Bitwarden CLI tidak merespons (timeout).');
  const msg = r.stderr.trim();
  if (/not logged in/i.test(msg)) return new BwError('Bitwarden belum login di PC ini.', 'unauthenticated');
  if (/vault is locked|session key is invalid|key is invalid/i.test(msg)) return new BwError('Vault terkunci.', 'locked');
  if (/not found/i.test(msg)) return new BwError('Item tidak ditemukan.', 'not_found');
  const first = msg.split(/\r?\n/)[0] ?? '';
  // Only surface short, plain CLI messages (they never contain secrets, but be strict anyway).
  if (first && first.length <= 160 && /^[\w\s.,'"`:()/-]+$/.test(first) && !/[A-Za-z0-9+/=]{40,}/.test(first)) {
    return new BwError(`Bitwarden: ${first}`);
  }
  return new BwError('Perintah Bitwarden gagal.');
}

function parseJson<T>(text: string): T | null {
  const s = text.trim();
  const i = s.search(/[[{]/);
  if (i === -1) return null;
  try {
    return JSON.parse(s.slice(i)) as T;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------- state

export interface RawItem {
  id: string;
  type: number;
  name: string;
  notes: string | null;
  favorite: boolean;
  folderId: string | null;
  organizationId?: string | null;
  revisionDate?: string;
  deletedDate?: string | null;
  reprompt?: number;
  fields?: { name: string | null; value: string | null; type: number; linkedId?: number | null }[] | null;
  login?: {
    username: string | null;
    password: string | null;
    totp: string | null;
    uris?: { uri: string | null; match: number | null }[] | null;
    [k: string]: unknown;
  } | null;
  card?: {
    cardholderName: string | null;
    brand: string | null;
    number: string | null;
    expMonth: string | null;
    expYear: string | null;
    code: string | null;
  } | null;
  identity?: Record<string, string | null> | null;
  secureNote?: { type: number } | null;
  sshKey?: { privateKey?: string | null; publicKey?: string | null; keyFingerprint?: string | null } | null;
  [k: string]: unknown;
}

export interface Folder {
  id: string | null;
  name: string;
}

interface Actor {
  id: number;
  username: string;
}

interface BwState {
  key: string | null;
  unlockedAt: number;
  lastActivity: number;
  unlockedBy: Actor | null;
  cache: { at: number; items: RawItem[]; folders: Folder[] } | null;
  stepUp: Map<string, number>;
  statusCache: { at: number; info: BwStatusInfo } | null;
  boot: Promise<void> | null;
  timer: ReturnType<typeof setInterval> | null;
  unlockInFlight: boolean;
  lastUnlockAttempt: Map<number, number>;
}

const g = globalThis as unknown as { __bwState?: BwState };
const S: BwState = (g.__bwState ??= {
  key: null,
  unlockedAt: 0,
  lastActivity: 0,
  unlockedBy: null,
  cache: null,
  stepUp: new Map(),
  statusCache: null,
  boot: null,
  timer: null,
  unlockInFlight: false,
  lastUnlockAttempt: new Map(),
});

function ensureTimer(): void {
  if (S.timer) return;
  S.timer = setInterval(() => {
    void checkIdle();
  }, 60_000);
  S.timer.unref?.();
}

async function checkIdle(): Promise<void> {
  if (S.key && Date.now() - S.lastActivity > IDLE_LOCK_MS) {
    await lockVault('idle', S.unlockedBy);
  }
}

function dropKey(): void {
  S.key = null;
  S.cache = null;
  S.statusCache = null;
  S.unlockedBy = null;
}

/** Mark vault activity (resets the 30 min idle timer). */
export function touchVault(): void {
  if (S.key) S.lastActivity = Date.now();
}

export function idleMsLeft(): number | null {
  if (!S.key) return null;
  return Math.max(0, IDLE_LOCK_MS - (Date.now() - S.lastActivity));
}

export function unlockedBy(): Actor | null {
  return S.unlockedBy;
}

/** The session key, or throws a 'locked' BwError. Also enforces idle lock. */
async function sessionKey(): Promise<string> {
  await checkIdle();
  if (!S.key) throw new BwError('Vault terkunci.', 'locked');
  S.lastActivity = Date.now();
  return S.key;
}

/** A CLI call made with our session failed because the CLI considers the vault locked. */
function handleRunFailure(r: BwRun): BwError {
  const e = failure(r);
  if (e.code === 'locked' || e.code === 'unauthenticated') dropKey();
  return e;
}

// ------------------------------------------------------------------ status

async function rawStatus(session: string | null): Promise<BwStatusInfo> {
  const r = await runBw(['status'], { session, timeoutMs: 30_000 });
  if (r.code !== 0) throw failure(r);
  const j = parseJson<Record<string, unknown>>(r.stdout);
  if (!j) throw new BwError('Status Bitwarden tidak valid.');
  const st = j.status;
  const status: BwStatus = st === 'unlocked' || st === 'locked' ? st : 'unauthenticated';
  return {
    status,
    userEmail: typeof j.userEmail === 'string' ? j.userEmail : null,
    serverUrl: typeof j.serverUrl === 'string' ? j.serverUrl : null,
    lastSync: typeof j.lastSync === 'string' ? j.lastSync : null,
  };
}

/**
 * First use after a server start: we hold no key, so any unlocked CLI state
 * is a leftover -> `bw lock` it so a stale session key can't be reused.
 */
function bootCheck(): Promise<void> {
  S.boot ??= (async () => {
    try {
      const st = await rawStatus(null);
      if (st.status !== 'unauthenticated' && !S.key) {
        await runBw(['lock'], { timeoutMs: 30_000 });
        if (st.status === 'unlocked') {
          logAudit({ action: 'vault.lock', detail: 'reason=restart', category: 'vault', severity: 'info' });
        }
      }
    } catch {
      S.boot = null; // retry next time (e.g. CLI not installed yet)
    }
  })();
  return S.boot;
}

export async function getStatus(force = false): Promise<BwStatusInfo> {
  ensureTimer();
  await bootCheck();
  await checkIdle();
  const now = Date.now();
  if (!force && S.statusCache && now - S.statusCache.at < STATUS_CACHE_MS) return S.statusCache.info;
  const info = await rawStatus(S.key);
  if (info.status !== 'unlocked' && S.key) dropKey(); // locked from elsewhere (e.g. `bw lock` in a terminal)
  // Without our key the CLI can't be usable by us, whatever it reports.
  if (!S.key && info.status === 'unlocked') info.status = 'locked';
  S.statusCache = { at: now, info };
  return info;
}

// ------------------------------------------------------------ lock/unlock

export type UnlockResult = { ok: true } | { ok: false; reason: 'bad_password' | 'busy' | 'error'; message: string };

export async function unlock(password: string, actor: Actor): Promise<UnlockResult> {
  ensureTimer();
  await bootCheck();
  if (S.unlockInFlight) return { ok: false, reason: 'busy', message: 'Proses buka kunci sedang berjalan.' };
  const last = S.lastUnlockAttempt.get(actor.id) ?? 0;
  if (Date.now() - last < 3000) return { ok: false, reason: 'busy', message: 'Tunggu sebentar sebelum mencoba lagi.' };
  S.lastUnlockAttempt.set(actor.id, Date.now());
  S.unlockInFlight = true;
  try {
    const r = await runBw(['unlock', '--passwordenv', 'BW_PASSWORD_UNLOCK', '--raw'], {
      env: { BW_PASSWORD_UNLOCK: password },
      timeoutMs: 90_000,
    });
    if (r.code !== 0) {
      if (/invalid master password/i.test(r.stderr)) {
        return { ok: false, reason: 'bad_password', message: 'Master password salah.' };
      }
      const e = failure(r);
      return { ok: false, reason: 'error', message: e.message };
    }
    const key = r.stdout.trim();
    if (!/^[A-Za-z0-9+/=_-]{20,512}$/.test(key)) {
      return { ok: false, reason: 'error', message: 'Respons buka kunci tidak valid.' };
    }
    S.key = key;
    S.unlockedAt = Date.now();
    S.lastActivity = Date.now();
    S.unlockedBy = { id: actor.id, username: actor.username };
    S.cache = null;
    S.statusCache = null;
    // Pull the latest vault from the server (best-effort).
    await runBw(['sync'], { session: key, timeoutMs: 120_000 });
    return { ok: true };
  } finally {
    S.unlockInFlight = false;
  }
}

/** `bw lock` + drop the key. reason: manual | idle | restart. */
export async function lockVault(reason: 'manual' | 'idle' | 'restart', actor: Actor | null, ip?: string | null): Promise<void> {
  const had = !!S.key;
  dropKey();
  try {
    await runBw(['lock'], { timeoutMs: 30_000 });
  } catch {
    /* key already dropped */
  }
  if (had || reason === 'manual') {
    logAudit({
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      action: 'vault.lock',
      detail: `reason=${reason}`,
      category: 'vault',
      severity: 'info',
      ip: ip ?? null,
    });
  }
}

export function isUnlocked(): boolean {
  return !!S.key && Date.now() - S.lastActivity <= IDLE_LOCK_MS;
}

export async function syncVault(): Promise<void> {
  const key = await sessionKey();
  const r = await runBw(['sync'], { session: key, timeoutMs: 120_000 });
  S.cache = null;
  S.statusCache = null;
  if (r.code !== 0) throw handleRunFailure(r);
}

// ---------------------------------------------------------------- step-up

function stepKey(userId: number, sessionToken: string | undefined): string {
  const h = crypto.createHash('sha256').update(sessionToken ?? '').digest('hex').slice(0, 24);
  return `${userId}:${h}`;
}

export function markStepUp(userId: number, sessionToken: string | undefined): void {
  const now = Date.now();
  for (const [k, t] of S.stepUp) if (now - t > STEP_UP_MS) S.stepUp.delete(k);
  S.stepUp.set(stepKey(userId, sessionToken), now);
}

export function hasStepUp(userId: number, sessionToken: string | undefined): boolean {
  const t = S.stepUp.get(stepKey(userId, sessionToken));
  return !!t && Date.now() - t <= STEP_UP_MS;
}

export function stepUpMsLeft(userId: number, sessionToken: string | undefined): number {
  const t = S.stepUp.get(stepKey(userId, sessionToken));
  return t ? Math.max(0, STEP_UP_MS - (Date.now() - t)) : 0;
}

// ------------------------------------------------------------------- items

export function validBwId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

export async function listItems(force = false): Promise<{ items: RawItem[]; folders: Folder[] }> {
  const key = await sessionKey();
  const now = Date.now();
  if (!force && S.cache && now - S.cache.at < CACHE_MS) return S.cache;
  const ri = await runBw(['list', 'items'], { session: key, timeoutMs: 90_000 });
  if (ri.code !== 0) throw handleRunFailure(ri);
  const items = parseJson<RawItem[]>(ri.stdout);
  if (!Array.isArray(items)) throw new BwError('Daftar item Bitwarden tidak valid.');
  const rf = await runBw(['list', 'folders'], { session: key, timeoutMs: 60_000 });
  const folders = rf.code === 0 ? (parseJson<Folder[]>(rf.stdout) ?? []) : [];
  S.cache = {
    at: Date.now(),
    items: items.filter((i) => i && typeof i.id === 'string' && !i.deletedDate),
    folders: Array.isArray(folders) ? folders.filter((f) => f && typeof f.name === 'string') : [],
  };
  return S.cache;
}

export function invalidateCache(): void {
  S.cache = null;
}

/** Full decrypted item: from the ≤60s cache when fresh, else `bw get item`. */
export async function getItem(id: string, fresh = false): Promise<RawItem> {
  if (!validBwId(id)) throw new BwError('ID tidak valid.', 'not_found');
  const key = await sessionKey();
  if (!fresh && S.cache && Date.now() - S.cache.at < CACHE_MS) {
    const hit = S.cache.items.find((i) => i.id === id);
    if (hit) return hit;
  }
  const r = await runBw(['get', 'item', id], { session: key, timeoutMs: 60_000 });
  if (r.code !== 0) throw handleRunFailure(r);
  const it = parseJson<RawItem>(r.stdout);
  if (!it || it.id !== id) throw new BwError('Item tidak ditemukan.', 'not_found');
  return it;
}

export async function getTotp(id: string): Promise<string> {
  if (!validBwId(id)) throw new BwError('ID tidak valid.', 'not_found');
  const key = await sessionKey();
  const r = await runBw(['get', 'totp', id], { session: key, timeoutMs: 60_000 });
  if (r.code !== 0) throw handleRunFailure(r);
  const code = r.stdout.trim();
  if (!/^[A-Za-z0-9]{4,10}$/.test(code)) throw new BwError('Kode TOTP tidak tersedia.');
  return code;
}

const ITEM_TEMPLATE: RawItem = {
  id: '',
  passwordHistory: [],
  revisionDate: undefined,
  creationDate: null,
  deletedDate: null,
  organizationId: null,
  collectionIds: null,
  folderId: null,
  type: 1,
  name: '',
  notes: null,
  favorite: false,
  fields: [],
  login: null,
  secureNote: null,
  card: null,
  identity: null,
  reprompt: 0,
};

let templateCache: Record<string, unknown> | null = null;

/** `bw get template item` (non-secret; cached), falling back to a built-in copy. */
export async function itemTemplate(): Promise<Record<string, unknown>> {
  if (templateCache) return structuredClone(templateCache);
  try {
    const r = await runBw(['get', 'template', 'item'], { timeoutMs: 30_000 });
    const t = r.code === 0 ? parseJson<Record<string, unknown>>(r.stdout) : null;
    if (t && typeof t === 'object' && 'type' in t) templateCache = t;
  } catch {
    /* fallback below */
  }
  const base = templateCache ?? (ITEM_TEMPLATE as unknown as Record<string, unknown>);
  const out = structuredClone(base);
  delete out.id;
  return out;
}

function encode(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

export async function createItem(obj: Record<string, unknown>): Promise<RawItem> {
  const key = await sessionKey();
  const r = await runBw(['create', 'item'], { session: key, stdin: encode(obj), timeoutMs: 90_000 });
  S.cache = null;
  if (r.code !== 0) throw handleRunFailure(r);
  const it = parseJson<RawItem>(r.stdout);
  if (!it || typeof it.id !== 'string') throw new BwError('Respons Bitwarden tidak valid.');
  return it;
}

export async function editItem(id: string, obj: Record<string, unknown>): Promise<RawItem> {
  if (!validBwId(id)) throw new BwError('ID tidak valid.', 'not_found');
  const key = await sessionKey();
  const r = await runBw(['edit', 'item', id], { session: key, stdin: encode(obj), timeoutMs: 90_000 });
  S.cache = null;
  if (r.code !== 0) throw handleRunFailure(r);
  const it = parseJson<RawItem>(r.stdout);
  if (!it || it.id !== id) throw new BwError('Respons Bitwarden tidak valid.');
  return it;
}

/** Move to trash (not permanent). */
export async function deleteItem(id: string): Promise<void> {
  if (!validBwId(id)) throw new BwError('ID tidak valid.', 'not_found');
  const key = await sessionKey();
  const r = await runBw(['delete', 'item', id], { session: key, timeoutMs: 60_000 });
  S.cache = null;
  if (r.code !== 0) throw handleRunFailure(r);
}

// --------------------------------------------------------------- generator

export interface GenOptions {
  passphrase: boolean;
  length: number;
  upper: boolean;
  lower: boolean;
  number: boolean;
  special: boolean;
  words: number;
  separator: string;
  capitalize: boolean;
  includeNumber: boolean;
}

export function parseGenOptions(b: unknown): GenOptions {
  const o = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
  const int = (v: unknown, def: number, min: number, max: number) => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const sep = typeof o.separator === 'string' && ['-', '_', '.', ',', ' '].includes(o.separator) ? o.separator : '-';
  const opts: GenOptions = {
    passphrase: o.passphrase === true,
    length: int(o.length, 20, 5, 128),
    upper: bool(o.upper, true),
    lower: bool(o.lower, true),
    number: bool(o.number, true),
    special: bool(o.special, true),
    words: int(o.words, 4, 3, 20),
    separator: sep,
    capitalize: bool(o.capitalize, true),
    includeNumber: bool(o.includeNumber, true),
  };
  if (!opts.upper && !opts.lower && !opts.number && !opts.special) opts.lower = true;
  return opts;
}

export async function generatePassword(o: GenOptions): Promise<string> {
  const args = ['generate'];
  if (o.passphrase) {
    args.push('--passphrase', '--words', String(o.words), '--separator', o.separator);
    if (o.capitalize) args.push('--capitalize');
    if (o.includeNumber) args.push('--includeNumber');
  } else {
    if (o.upper) args.push('-u');
    if (o.lower) args.push('-l');
    if (o.number) args.push('-n');
    if (o.special) args.push('-s');
    args.push('--length', String(o.length));
  }
  touchVault();
  const r = await runBw(args, { session: S.key, timeoutMs: 30_000 });
  if (r.code !== 0) throw failure(r);
  const v = r.stdout.replace(/\r?\n$/, '');
  if (!v || v.length > 512) throw new BwError('Generator Bitwarden gagal.');
  return v;
}

// --------------------------------------------------------------- mapping

export type ItemKind = 'login' | 'note' | 'card' | 'identity' | 'ssh';

export interface ItemMeta {
  id: string;
  type: ItemKind;
  name: string;
  folderId: string | null;
  folder: string | null;
  username: string | null;
  /** index = position in the item's login.uris (for reveal 'uri:N' and edit {keep:N}). */
  uris: { host: string; display: string; index: number }[];
  hasPassword: boolean;
  hasTotp: boolean;
  hasNotes: boolean;
  favorite: boolean;
  reprompt: boolean;
  revisionDate: string | null;
  fields: { name: string; type: number }[];
  cardBrand: string | null;
  hasCardNumber: boolean;
  identityFields: string[];
  sharedWithHermes: boolean;
}

export function kindOf(type: number): ItemKind {
  switch (type) {
    case 1:
      return 'login';
    case 3:
      return 'card';
    case 4:
      return 'identity';
    case 5:
      return 'ssh';
    default:
      return 'note';
  }
}

/** Non-secret display form of a URI: origin + path, no userinfo/query/fragment. */
export function uriDisplay(raw: string): { host: string; display: string } {
  const s = raw.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      const p = u.pathname === '/' ? '' : u.pathname;
      return { host: u.hostname, display: `${u.origin}${p}`.slice(0, 300) };
    }
    const base = s.split(/[?#]/)[0] ?? '';
    return { host: base.slice(0, 120), display: base.slice(0, 300) };
  } catch {
    const base = s.split(/[?#]/)[0] ?? '';
    return { host: base.slice(0, 120), display: base.slice(0, 300) };
  }
}

export const IDENTITY_KEYS = [
  'title',
  'firstName',
  'middleName',
  'lastName',
  'username',
  'company',
  'email',
  'phone',
  'address1',
  'address2',
  'address3',
  'city',
  'state',
  'postalCode',
  'country',
  'ssn',
  'passportNumber',
  'licenseNumber',
] as const;

export function toMeta(it: RawItem, folders: Folder[], shared: Set<string>): ItemMeta {
  const kind = kindOf(it.type);
  const uris =
    kind === 'login'
      ? (it.login?.uris ?? [])
          .map((u, index) => (u && typeof u.uri === 'string' && u.uri.trim() ? { ...uriDisplay(u.uri), index } : null))
          .filter((x): x is { host: string; display: string; index: number } => !!x)
      : [];
  const folder = it.folderId ? (folders.find((f) => f.id === it.folderId)?.name ?? null) : null;
  return {
    id: it.id,
    type: kind,
    name: typeof it.name === 'string' ? it.name : '',
    folderId: it.folderId ?? null,
    folder,
    username: kind === 'login' ? (it.login?.username ?? null) : null,
    uris,
    hasPassword: kind === 'login' && !!it.login?.password,
    hasTotp: kind === 'login' && !!it.login?.totp,
    hasNotes: !!it.notes,
    favorite: !!it.favorite,
    reprompt: it.reprompt === 1,
    revisionDate: typeof it.revisionDate === 'string' ? it.revisionDate : null,
    fields: (it.fields ?? []).map((f) => ({ name: (f?.name ?? '').slice(0, 100), type: Number(f?.type ?? 0) })),
    cardBrand: kind === 'card' ? (it.card?.brand ?? null) : null,
    hasCardNumber: kind === 'card' && !!it.card?.number,
    identityFields:
      kind === 'identity' && it.identity ? IDENTITY_KEYS.filter((k) => !!it.identity?.[k]) : [],
    sharedWithHermes: shared.has(it.id),
  };
}

export const REVEAL_FIELDS = [
  'username',
  'password',
  'totp',
  'notes',
  'cardNumber',
  'cardCode',
  'cardholderName',
  'cardExpiry',
  'sshPrivateKey',
  'sshPublicKey',
] as const;

export function validRevealField(f: string): boolean {
  return (
    (REVEAL_FIELDS as readonly string[]).includes(f) ||
    /^uri:\d{1,3}$/.test(f) ||
    /^field:\d{1,3}$/.test(f) ||
    (/^identity:[a-zA-Z0-9]+$/.test(f) && (IDENTITY_KEYS as readonly string[]).includes(f.slice(9)))
  );
}

/** One field value of an item (never called for 'totp', see getTotp). */
export function fieldValue(it: RawItem, field: string): string | null {
  const v = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
  switch (field) {
    case 'username':
      return v(it.login?.username);
    case 'password':
      return v(it.login?.password);
    case 'notes':
      return v(it.notes);
    case 'cardNumber':
      return v(it.card?.number);
    case 'cardCode':
      return v(it.card?.code);
    case 'cardholderName':
      return v(it.card?.cardholderName);
    case 'cardExpiry': {
      const m = it.card?.expMonth;
      const y = it.card?.expYear;
      return m || y ? `${m ?? '--'}/${y ?? '----'}` : null;
    }
    case 'sshPrivateKey':
      return v(it.sshKey?.privateKey);
    case 'sshPublicKey':
      return v(it.sshKey?.publicKey);
  }
  if (field.startsWith('uri:')) {
    const u = it.login?.uris?.[Number(field.slice(4))];
    return v(u?.uri);
  }
  if (field.startsWith('field:')) {
    const f = it.fields?.[Number(field.slice(6))];
    return f && f.type !== 3 ? v(f.value) : null;
  }
  if (field.startsWith('identity:')) return v(it.identity?.[field.slice(9)]);
  return null;
}

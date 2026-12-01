// Server-only helpers for the Hermes Agent integration (/hermes).
//
// Hermes' gateway serves an authenticated API on 127.0.0.1:8642
// (gateway/platforms/api_server.py). Its bearer key is read at RUNTIME from
// Hermes' own config — never copied into this repo, never logged, never sent
// to the browser:
//   1. env HERMES_API_KEY (optional override)
//   2. %LOCALAPPDATA%\hermes\config.yaml  platforms.api_server.key  (what the gateway uses first)
//   3. %LOCALAPPDATA%\hermes\.env          API_SERVER_KEY
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserFromCookie, type UserRow } from './auth';
import { canAccess } from './rbac';
import { logAudit, auditCtx } from './audit';
import { isOriginAllowed } from './origin';

export function hermesHome(): string {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'hermes');
}

interface ApiConf {
  key: string;
  host: string;
  port: number;
}

let confCache: { sig: string; conf: ApiConf } | null = null;

function unquote(v: string): string {
  let s = v.trim();
  // strip trailing comment (only when preceded by whitespace)
  const hash = s.search(/\s#/);
  if (hash !== -1 && !/^["']/.test(s)) s = s.slice(0, hash).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

/** Minimal reader for `platforms: -> api_server: -> {key,host,port}` in Hermes' config.yaml. */
function readYamlApiServer(text: string): Partial<ApiConf> {
  const out: Partial<ApiConf> = {};
  const lines = text.split(/\r?\n/);
  let inPlatforms = false;
  let childIndent = -1; // indent of the direct children of `platforms:`
  let inApi = false;
  let apiFieldIndent = -1;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inPlatforms = /^platforms:\s*$/.test(line);
      childIndent = -1;
      inApi = false;
      continue;
    }
    if (!inPlatforms) continue;
    if (childIndent === -1) childIndent = indent;
    if (indent <= childIndent) {
      inApi = indent === childIndent && /^\s+api_server:\s*$/.test(line);
      apiFieldIndent = -1;
      continue;
    }
    if (!inApi) continue;
    if (apiFieldIndent === -1) apiFieldIndent = indent;
    if (indent !== apiFieldIndent) continue; // nested blocks (e.g. model_routes)
    const m = /^\s+(key|host|port):\s*(.*)$/.exec(line);
    if (!m) continue;
    const val = unquote(m[2] ?? '');
    if (m[1] === 'key' && val) out.key = val;
    if (m[1] === 'host' && val) out.host = val;
    if (m[1] === 'port' && /^\d+$/.test(val)) out.port = Number(val);
  }
  return out;
}

function readDotEnvKey(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*API_SERVER_KEY\s*=\s*(.*)$/.exec(line);
    if (m) return unquote(m[1] ?? '');
  }
  return '';
}

function fileSig(p: string): string {
  try {
    const st = fs.statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function apiConf(): ApiConf {
  const home = hermesHome();
  const cfgPath = path.join(home, 'config.yaml');
  const envPath = path.join(home, '.env');
  const sig = `${fileSig(cfgPath)}|${fileSig(envPath)}|${process.env.HERMES_API_KEY ? 'k' : ''}`;
  if (confCache && confCache.sig === sig) return confCache.conf;
  let yaml: Partial<ApiConf> = {};
  try {
    yaml = readYamlApiServer(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    /* missing */
  }
  let key = process.env.HERMES_API_KEY || yaml.key || '';
  if (!key) {
    try {
      key = readDotEnvKey(fs.readFileSync(envPath, 'utf8'));
    } catch {
      /* missing */
    }
  }
  let host = yaml.host || '127.0.0.1';
  // Only ever talk to the gateway over loopback.
  if (host === '0.0.0.0' || host === 'localhost' || host === '::') host = '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1') host = '127.0.0.1';
  const conf: ApiConf = { key, host, port: yaml.port || 8642 };
  confCache = { sig, conf };
  return conf;
}

export function hermesBaseUrl(): string {
  // Test override (fake gateway); production default stays the loopback gateway from config.yaml.
  if (process.env.HERMES_BASE_URL) return process.env.HERMES_BASE_URL.replace(/\/+$/, '');
  const c = apiConf();
  return `http://${c.host === '::1' ? '[::1]' : c.host}:${c.port}`;
}

export function hermesConfigured(): boolean {
  return apiConf().key.length >= 16;
}

/** fetch() against the Hermes gateway with the bearer key attached server-side. */
export async function hermesFetch(
  pathAndQuery: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { key } = apiConf();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${key}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const { timeoutMs, signal, ...rest } = init;
  const signals: AbortSignal[] = [];
  if (signal) signals.push(signal);
  if (timeoutMs) signals.push(AbortSignal.timeout(timeoutMs));
  return fetch(`${hermesBaseUrl()}${pathAndQuery}`, {
    ...rest,
    headers,
    signal: signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals),
    cache: 'no-store',
  });
}

/** Replace the gateway key (if it ever appears in a transcript/tool output) with a mask. */
export function redactSecrets(text: string): string {
  const { key } = apiConf();
  if (!key || key.length < 8 || !text.includes(key)) return text;
  return text.split(key).join('••••••••');
}

/** Deep-redact strings inside a JSON value. */
export function redactJson<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactJson(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactJson(v);
    return out as T;
  }
  return value;
}

type HermesGuard = { user: UserRow; res?: undefined } | { user?: undefined; res: NextResponse };

/**
 * Auth for every /api/hermes route: valid session, permission 'hermes',
 * role admin; for mutating requests also a same-origin check (CSRF).
 */
export function hermesGuard(req: NextRequest, opts: { mutating?: boolean } = {}): HermesGuard {
  const user = getSessionUserFromCookie(req.headers.get('cookie'));
  if (!user) return { res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (user.role !== 'admin' || !canAccess(user.role, 'hermes')) {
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

export function hermesAudit(
  req: NextRequest,
  user: UserRow,
  action: string,
  detail: string,
  severity: 'info' | 'warning' | 'critical' = 'info',
): void {
  logAudit({
    userId: user.id,
    username: user.username,
    action,
    detail,
    category: 'hermes',
    severity,
    ...auditCtx(req),
  });
}

/** Hermes session ids: api_<ts>_<hex>, local-<sha>, etc. Reject anything path-like. */
export function validSessionId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id) && !id.includes('..');
}

export function validRunId(id: string): boolean {
  return /^run_[A-Za-z0-9_-]{1,128}$/.test(id);
}

/** Forward a Hermes JSON response (redacted) or map a network failure to 502. */
export async function relayJson(res: Response): Promise<NextResponse> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: text.slice(0, 500) };
  }
  if (!res.ok) {
    const e: unknown = body && typeof body === 'object' ? (body as Record<string, unknown>).error : undefined;
    let msg = `Hermes HTTP ${res.status}`;
    if (typeof e === 'string') msg = e;
    else if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') {
      msg = (e as { message: string }).message;
    }
    return NextResponse.json({ error: redactSecrets(String(msg)) }, { status: res.status === 401 ? 502 : res.status });
  }
  return NextResponse.json(redactJson(body));
}

export function gatewayDown(): NextResponse {
  return NextResponse.json(
    { error: 'Gateway Hermes tidak dapat dihubungi (127.0.0.1:8642).' },
    { status: 502 },
  );
}

/**
 * Step-up check for vault writes: the user must have MFA enabled and supply a
 * fresh TOTP code (replay-protected, failures rate-limited like logins).
 * Returns null when OK, else the response to send.
 */
export async function requireVaultMfa(req: NextRequest, user: UserRow, code: unknown): Promise<NextResponse | null> {
  const { getUserById } = await import('./db');
  const { verifyMfaToken } = await import('./mfa');
  const { checkLock, recordFailure, clearFailures, normKey } = await import('./rate-limit');
  const row = getUserById(user.id) as unknown as { mfa_enabled: number; mfa_secret: string | null } | undefined;
  if (!row || Number(row.mfa_enabled) !== 1 || !row.mfa_secret) {
    return NextResponse.json(
      { error: 'Aktifkan MFA (Settings) terlebih dahulu untuk mengelola vault.', code: 'mfa_required' },
      { status: 403 },
    );
  }
  const key = normKey('hermes-vault-mfa', String(user.id));
  const lock = checkLock(key);
  if (lock.locked) {
    return NextResponse.json(
      { error: `Terlalu banyak kode salah. Coba lagi dalam ${Math.ceil(lock.retryAfterSeconds / 60)} menit.` },
      { status: 429, headers: { 'Retry-After': String(lock.retryAfterSeconds) } },
    );
  }
  const token = typeof code === 'string' ? code : '';
  if (!verifyMfaToken(row.mfa_secret, token, `hermes-vault:${user.id}`)) {
    const st = recordFailure(key, 5);
    hermesAudit(req, user, 'hermes.vault.mfa_failed', 'invalid TOTP code', 'warning');
    return NextResponse.json(
      { error: st.locked ? 'Terlalu banyak kode salah. Vault dikunci sementara.' : 'Kode MFA salah atau sudah dipakai.', code: 'mfa_invalid' },
      { status: st.locked ? 429 : 401 },
    );
  }
  clearFailures(key);
  return null;
}

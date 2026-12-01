// Server-only bridge to Hermes Agent's OWN encrypted vault (agent/vault_store.py).
//
// Hermes keeps browser-autofill secrets in <HERMES_HOME>/vault/vault.json.enc
// (Fernet, key in vault/vault.key or the OS keychain). Its `browser_vault` tool
// lists items by handle/label and fills the password into the page
// server-side, so the model never sees the secret. `hermes vault add` is an
// interactive getpass wizard, so instead of a parallel store we call the very
// same Python API (VaultStore.add_item / list_items / remove_item) with
// Hermes' bundled interpreter. Secrets travel ONLY over the child's stdin,
// never argv/env/logs, and nothing but metadata comes back.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hermesHome } from './hermes';

export type VaultKind = 'login' | 'payment' | 'address';
export const VAULT_KINDS: VaultKind[] = ['login', 'payment', 'address'];
export const LOGIN_IDENTIFIER_TYPES = ['email', 'username', 'phone'] as const;

export const PAYMENT_FIELDS = [
  'card_number',
  'cardholder_name',
  'exp_month',
  'exp_year',
  'cvc',
  'billing_postal_code',
] as const;
export const ADDRESS_FIELDS = [
  'address_line1',
  'address_line2',
  'city',
  'state',
  'postal_code',
  'country',
] as const;
export const REQUIRED_FIELDS: Record<'payment' | 'address', readonly string[]> = {
  payment: ['card_number', 'exp_month', 'exp_year', 'cvc'],
  address: ['address_line1', 'city', 'postal_code', 'country'],
};

export interface VaultItem {
  id: string;
  kind: VaultKind;
  label: string;
  origin: string | null;
  created_at: string;
  identifier?: string;
  identifier_type?: string;
  has_otp?: boolean;
}

export interface VaultAddInput {
  kind: VaultKind;
  label: string;
  origin: string | null;
  secret: Record<string, string>;
}

const PY_SCRIPT = String.raw`
import os, sys, json
for _k in ('PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV'):
    os.environ.pop(_k, None)
sys.path.insert(0, sys.argv[1])
sys._hermes_pin_default_home = True
def _out(o):
    sys.stdout.write('\n@@HV@@' + json.dumps(o) + '\n')
    sys.stdout.flush()
try:
    import hermes_bootstrap
    os.environ.get('HERMES_HOME') or os.environ.__setitem__('HERMES_HOME', str(__import__('hermes_constants').get_default_hermes_root()))
    from agent.vault_store import get_vault_store, VaultError
except Exception as e:
    _out({'ok': False, 'error': 'hermes_import_failed: ' + type(e).__name__})
    sys.exit(0)
try:
    req = json.loads(sys.stdin.read() or '{}')
    s = get_vault_store()
    op = req.get('op')
    if op == 'list':
        _out({'ok': True, 'items': [m.to_dict() for m in s.list_items()]})
    elif op == 'add':
        m = s.add_item(kind=req['kind'], label=req['label'], secret=req['secret'], origin=req.get('origin') or None)
        _out({'ok': True, 'item': m.to_dict()})
    elif op == 'replace':
        if s.get_meta(req['id']) is None:
            _out({'ok': False, 'error': 'not_found'})
        else:
            m = s.add_item(kind=req['kind'], label=req['label'], secret=req['secret'], origin=req.get('origin') or None)
            s.remove_item(req['id'])
            _out({'ok': True, 'item': m.to_dict()})
    elif op == 'remove':
        _out({'ok': True, 'removed': bool(s.remove_item(req['id']))})
    else:
        _out({'ok': False, 'error': 'bad_op'})
except VaultError as e:
    _out({'ok': False, 'error': str(e)[:300]})
except Exception as e:
    _out({'ok': False, 'error': type(e).__name__})
`;

function pythonPath(): string | null {
  if (process.env.HERMES_PYTHON && fs.existsSync(process.env.HERMES_PYTHON)) return process.env.HERMES_PYTHON;
  const toolsDir = path.join(hermesHome(), 'tools');
  try {
    const dirs = fs
      .readdirSync(toolsDir)
      .filter((d) => d.toLowerCase().startsWith('python-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const exe = path.join(toolsDir, d, process.platform === 'win32' ? 'python.exe' : 'bin/python3');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {
    /* none */
  }
  return null;
}

function agentDir(): string {
  return path.join(hermesHome(), 'hermes-agent');
}

let queue: Promise<unknown> = Promise.resolve();

type VaultResult = { ok: true; [k: string]: unknown } | { ok: false; error: string };

function runVault(payload: Record<string, unknown>): Promise<VaultResult> {
  // Serialize: one Python child at a time (low-memory host; vault has its own file lock too).
  const job = queue.then(() => runVaultNow(payload));
  queue = job.catch(() => undefined);
  return job;
}

function runVaultNow(payload: Record<string, unknown>): Promise<VaultResult> {
  return new Promise((resolve) => {
    const py = pythonPath();
    if (!py || !fs.existsSync(agentDir())) {
      resolve({ ok: false, error: 'Python/instalasi Hermes tidak ditemukan.' });
      return;
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    delete env.VIRTUAL_ENV;
    env.PYTHONIOENCODING = 'utf-8';
    const child = spawn(py, ['-I', '-c', PY_SCRIPT, agentDir()], {
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let done = false;
    const finish = (r: VaultResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ ok: false, error: 'Vault Hermes tidak merespons (timeout).' });
    }, 45_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (out.length < 2_000_000) out += d;
    });
    // stderr is drained and discarded: it never carries the secret, but we do not log it either.
    child.stderr.on('data', () => undefined);
    child.on('error', () => finish({ ok: false, error: 'Gagal menjalankan Python Hermes.' }));
    child.on('close', () => {
      const idx = out.lastIndexOf('@@HV@@');
      if (idx === -1) {
        finish({ ok: false, error: 'Respons vault tidak valid.' });
        return;
      }
      const line = out.slice(idx + 6).split(/\r?\n/)[0] ?? '';
      try {
        finish(JSON.parse(line) as VaultResult);
      } catch {
        finish({ ok: false, error: 'Respons vault tidak valid.' });
      }
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify(payload));
  });
}

function asItem(v: unknown): VaultItem | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || typeof o.kind !== 'string') return null;
  return {
    id: o.id,
    kind: (VAULT_KINDS as string[]).includes(o.kind) ? (o.kind as VaultKind) : 'login',
    label: typeof o.label === 'string' ? o.label : '',
    origin: typeof o.origin === 'string' ? o.origin : null,
    created_at: typeof o.created_at === 'string' ? o.created_at : '',
    ...(typeof o.identifier === 'string' ? { identifier: o.identifier } : {}),
    ...(typeof o.identifier_type === 'string' ? { identifier_type: o.identifier_type } : {}),
    ...(o.has_otp === true ? { has_otp: true } : {}),
  };
}

export async function vaultList(): Promise<{ items: VaultItem[] } | { error: string }> {
  const r = await runVault({ op: 'list' });
  if (!r.ok) return { error: r.error };
  const items = Array.isArray(r.items) ? r.items.map(asItem).filter((x): x is VaultItem => !!x) : [];
  return { items };
}

export async function vaultAdd(input: VaultAddInput): Promise<{ item: VaultItem } | { error: string }> {
  const r = await runVault({ op: 'add', ...input });
  if (!r.ok) return { error: r.error };
  const item = asItem(r.item);
  return item ? { item } : { error: 'Respons vault tidak valid.' };
}

export async function vaultReplace(
  id: string,
  input: VaultAddInput,
): Promise<{ item: VaultItem } | { error: string }> {
  const r = await runVault({ op: 'replace', id, ...input });
  if (!r.ok) return { error: r.error };
  const item = asItem(r.item);
  return item ? { item } : { error: 'Respons vault tidak valid.' };
}

export async function vaultRemove(id: string): Promise<{ removed: boolean } | { error: string }> {
  const r = await runVault({ op: 'remove', id });
  if (!r.ok) return { error: r.error };
  return { removed: r.removed === true };
}

export function validVaultId(id: string): boolean {
  return /^[A-Za-z0-9_:-]{1,128}$/.test(id);
}

/**
 * Validate + normalize a create/replace body. Returns the clean input or an
 * Indonesian error message. Secret values are length-checked only.
 */
export function parseVaultBody(body: unknown): VaultAddInput | string {
  if (!body || typeof body !== 'object') return 'Data tidak valid.';
  const b = body as Record<string, unknown>;
  const kind = typeof b.kind === 'string' ? b.kind : '';
  if (!(VAULT_KINDS as string[]).includes(kind)) return 'Jenis item tidak valid.';
  const label = typeof b.label === 'string' ? b.label.trim() : '';
  if (!label || label.length > 80) return 'Nama wajib diisi (maks. 80 karakter).';
  if (/[\r\n\0]/.test(label)) return 'Nama tidak boleh berisi baris baru.';
  const originRaw = typeof b.origin === 'string' ? b.origin.trim() : '';
  let origin: string | null = null;
  if (originRaw) {
    let u: URL;
    try {
      u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(originRaw) ? originRaw : `https://${originRaw}`);
    } catch {
      return 'Situs tidak valid. Contoh: https://github.com';
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Situs harus http(s).';
    origin = u.origin;
  }
  const s = (b.secret && typeof b.secret === 'object' ? b.secret : {}) as Record<string, unknown>;
  const str = (k: string, max = 512) => (typeof s[k] === 'string' ? (s[k] as string) : '').slice(0, max);
  const secret: Record<string, string> = {};
  if (kind === 'login') {
    if (!origin) return 'Situs wajib diisi untuk login (contoh: https://github.com).';
    const idType = str('identifier_type', 16);
    if (!(LOGIN_IDENTIFIER_TYPES as readonly string[]).includes(idType)) return 'Jenis identitas tidak valid.';
    const identifier = str('identifier', 256).trim();
    const password = str('password', 1024);
    if (!identifier) return 'Username/email wajib diisi.';
    if (!password) return 'Password wajib diisi.';
    secret.identifier_type = idType;
    secret.identifier = identifier;
    secret.password = password;
    const otp = str('otp_secret', 1024).trim();
    if (otp) secret.otp_secret = otp;
  } else {
    const fields = kind === 'payment' ? PAYMENT_FIELDS : ADDRESS_FIELDS;
    for (const f of fields) {
      const v = str(f, 256).trim();
      if (v) secret[f] = v;
    }
    const missing = REQUIRED_FIELDS[kind as 'payment' | 'address'].filter((f) => !secret[f]);
    if (missing.length) return `Kolom wajib belum diisi: ${missing.join(', ')}`;
    if (!origin) return 'Situs wajib diisi (item hanya diisi di situs ini).';
  }
  return { kind: kind as VaultKind, label, origin, secret };
}

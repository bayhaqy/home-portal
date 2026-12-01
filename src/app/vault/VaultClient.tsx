'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ItemForm, Generator } from './ItemForm';
import {
  ApiError,
  CodeInput,
  HermesShareSheet,
  KIND_LABEL,
  Sheet,
  StepUpProvider,
  copyText,
  fmtDate,
  useVault,
  vapi,
  type FolderMeta,
  type ItemMeta,
  type Kind,
  type StatusInfo,
} from './shared';

export default function VaultClient() {
  const [lockTick, setLockTick] = useState(0);
  const onLocked = useCallback(() => setLockTick((t) => t + 1), []);
  return (
    <StepUpProvider onLocked={onLocked}>
      <VaultInner lockTick={lockTick} />
    </StepUpProvider>
  );
}

// ------------------------------------------------------------ lock screens

function Unauthenticated() {
  return (
    <div className="card space-y-3">
      <h2 className="card-title">Bitwarden belum login di PC ini</h2>
      <p className="card-sub">
        Portal memakai Bitwarden CLI milik akun Windows pemilik server. Login dilakukan sekali oleh pemilik langsung di PC (bukan lewat web):
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-neutral-700">
        <li>Buka terminal di PC server sebagai pengguna pemilik (bukan Administrator).</li>
        <li>
          Jalankan <span className="rounded bg-neutral-100 px-1 font-mono">bw login --apikey</span> lalu masukkan client_id dan client_secret dari
          Bitwarden (Settings → Security → Keys → API key).
        </li>
        <li>
          Jangan jalankan <span className="font-mono">bw unlock</span> di terminal — buka kunci dilakukan dari halaman ini.
        </li>
        <li>Muat ulang halaman ini.</li>
      </ol>
    </div>
  );
}

function UnlockForm({ status, onUnlocked }: { status: StatusInfo; onUnlocked: () => void }) {
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await vapi('/api/vault/unlock', { method: 'POST', body: { password, totp } });
      setPassword('');
      setTotp('');
      onUnlocked();
    } catch (x) {
      setErr(x instanceof Error ? x.message : 'Gagal membuka vault');
      setTotp('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card mx-auto max-w-md space-y-4" autoComplete="off">
      <div>
        <h2 className="card-title">Vault terkunci</h2>
        <p className="card-sub">
          Akun Bitwarden <span className="font-semibold text-ink-950">{status.userEmail ?? '-'}</span>
          {status.lastSync ? ` · sinkron terakhir ${fmtDate(status.lastSync)}` : ''}
        </p>
      </div>
      <div>
        <label className="label" htmlFor="u-pass">
          Master password Bitwarden
        </label>
        <input
          id="u-pass"
          className="input"
          type="password"
          required
          autoComplete="off"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <CodeInput id="u-totp" value={totp} onChange={setTotp} />
      {err && (
        <p className="text-sm font-medium text-brand-700" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className="btn-primary w-full" disabled={busy || !password || totp.length !== 6}>
        {busy ? 'Membuka & menyinkronkan…' : 'Buka kunci'}
      </button>
      <p className="text-xs text-neutral-500">
        Master password hanya diteruskan ke Bitwarden CLI untuk sekali buka kunci — tidak disimpan atau dicatat. Vault terkunci otomatis setelah 30 menit
        tanpa aktivitas.
      </p>
    </form>
  );
}

// ------------------------------------------------------------------- icons

function KindIcon({ kind }: { kind: Kind }) {
  const p: Record<Kind, React.ReactNode> = {
    login: (
      <>
        <circle cx="8" cy="15" r="4" />
        <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
      </>
    ),
    note: (
      <>
        <path d="M6 3h9l4 4v14H6z" />
        <path d="M9 12h6M9 16h6" />
      </>
    ),
    card: (
      <>
        <rect x="3" y="6" width="18" height="12" rx="2" />
        <path d="M3 10h18M7 15h3" />
      </>
    ),
    identity: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="9" cy="11" r="2" />
        <path d="M6 16c.5-1.5 1.6-2.5 3-2.5s2.5 1 3 2.5M14 10h4M14 13h3" />
      </>
    ),
    ssh: <path d="M4 17l4-4-4-4M10 17h10" />,
  };
  return (
    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {p[kind]}
      </svg>
    </span>
  );
}

// ------------------------------------------------------------------- inner

type Filter = 'all' | 'fav' | 'hermes' | Kind;

function VaultInner({ lockTick }: { lockTick: number }) {
  const { call } = useVault();
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [items, setItems] = useState<ItemMeta[] | null>(null);
  const [folders, setFolders] = useState<FolderMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [folder, setFolder] = useState<string>('*');
  const [selId, setSelId] = useState<string | null>(null);
  const [form, setForm] = useState<{ item: ItemMeta | null } | null>(null);
  const [del, setDel] = useState<ItemMeta | null>(null);
  const [share, setShare] = useState<ItemMeta | null>(null);
  const [gen, setGen] = useState(false);
  const [busy, setBusy] = useState('');
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFlash = useCallback((m: string) => {
    setFlash(m);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(''), 6000);
  }, []);

  const loadStatus = useCallback(async (force = false) => {
    try {
      const s = await vapi<StatusInfo>(`/api/vault/status${force ? '?force=1' : ''}`);
      setStatus(s);
      if (s.status !== 'unlocked') {
        setItems(null);
        setSelId(null);
      }
      return s;
    } catch (e) {
      const s: StatusInfo = { status: 'error', error: e instanceof Error ? e.message : 'Gagal memuat status' };
      setStatus(s);
      return s;
    }
  }, []);

  const loadItems = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError('');
      try {
        const r = await call<{ items: ItemMeta[]; folders: FolderMeta[] }>(`/api/vault/items${refresh ? '?refresh=1' : ''}`);
        setItems(r.items);
        setFolders(r.folders);
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'locked' || e.code === 'unauthenticated')) void loadStatus(true);
        else setError(e instanceof Error ? e.message : 'Gagal memuat item');
      } finally {
        setLoading(false);
      }
    },
    [call, loadStatus],
  );

  useEffect(() => {
    void (async () => {
      const s = await loadStatus(lockTick > 0);
      if (s.status === 'unlocked') void loadItems();
    })();
  }, [loadStatus, loadItems, lockTick]);

  // Detect server-side idle lock (status polling does not count as activity).
  useEffect(() => {
    const t = setInterval(() => {
      void loadStatus();
    }, 60_000);
    return () => clearInterval(t);
  }, [loadStatus]);

  const lock = async () => {
    setBusy('lock');
    try {
      await vapi('/api/vault/lock', { method: 'POST', body: {} });
    } catch {
      /* status below tells the truth */
    }
    setBusy('');
    setItems(null);
    setSelId(null);
    await loadStatus(true);
  };

  const sync = async () => {
    setBusy('sync');
    try {
      await call('/api/vault/sync', { method: 'POST', body: {} });
      await loadItems(true);
      showFlash('Vault disinkronkan dengan server Bitwarden.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal sinkron');
    } finally {
      setBusy('');
    }
  };

  const filtered = useMemo(() => {
    if (!items) return [];
    const s = q.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'fav' && !it.favorite) return false;
      if (filter === 'hermes' && !it.sharedWithHermes) return false;
      if (filter !== 'all' && filter !== 'fav' && filter !== 'hermes' && it.type !== filter) return false;
      if (folder !== '*' && (it.folderId ?? '') !== folder) return false;
      if (!s) return true;
      return (
        it.name.toLowerCase().includes(s) ||
        (it.username ?? '').toLowerCase().includes(s) ||
        it.uris.some((u) => u.display.toLowerCase().includes(s)) ||
        (it.folder ?? '').toLowerCase().includes(s)
      );
    });
  }, [items, q, filter, folder]);

  const selected = items?.find((i) => i.id === selId) ?? null;

  if (!status) return <p className="text-sm text-neutral-500">Memeriksa status Bitwarden…</p>;
  if (status.status === 'error') {
    return (
      <div className="card space-y-2">
        <h2 className="card-title">Bitwarden CLI tidak tersedia</h2>
        <p className="card-sub">{status.error}</p>
        <button type="button" className="btn-outline btn-sm" onClick={() => void loadStatus(true)}>
          Coba lagi
        </button>
      </div>
    );
  }
  if (status.status === 'unauthenticated') return <Unauthenticated />;
  if (status.status === 'locked') {
    return (
      <UnlockForm
        status={status}
        onUnlocked={() => {
          showFlash('Vault terbuka.');
          void loadStatus(true).then(() => loadItems());
        }}
      />
    );
  }

  const FILTERS: [Filter, string][] = [
    ['all', 'Semua'],
    ['fav', 'Favorit'],
    ['login', 'Login'],
    ['note', 'Catatan'],
    ['card', 'Kartu'],
    ['identity', 'Identitas'],
    ['hermes', 'Dipakai Hermes'],
  ];

  return (
    <div className="space-y-3">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="badge-green">Terbuka</span>
        <span className="min-w-0 truncate text-xs text-neutral-500">
          {status.userEmail}
          {status.idleMsLeft != null ? ` · kunci otomatis ±${Math.max(1, Math.round(status.idleMsLeft / 60000))} mnt` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className="btn-outline btn-sm" onClick={() => setGen(true)}>
            Generator
          </button>
          <button type="button" className="btn-outline btn-sm" onClick={() => void sync()} disabled={!!busy}>
            {busy === 'sync' ? 'Sinkron…' : 'Sinkronkan'}
          </button>
          <button type="button" className="btn-dark btn-sm" onClick={() => void lock()} disabled={!!busy}>
            Kunci
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => setForm({ item: null })}>
            + Tambah
          </button>
        </div>
      </div>

      {flash && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-900" role="status">
          {flash}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-2 text-sm text-brand-800" role="alert">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* list */}
        <div className="card p-3! sm:p-4!">
          <div className="space-y-2">
            <input className="input" type="search" placeholder="Cari nama, username, situs…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Cari item" />
            <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
              {FILTERS.map(([f, label]) => (
                <button
                  key={f}
                  type="button"
                  className={`min-h-9 shrink-0 rounded-full px-3 text-xs font-semibold ${filter === f ? 'bg-ink-950 text-white' : 'bg-neutral-100 text-neutral-700'}`}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </button>
              ))}
            </div>
            {folders.some((f) => f.id) && (
              <select className="input" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Folder">
                <option value="*">Semua folder</option>
                <option value="">Tanpa folder</option>
                {folders
                  .filter((f) => f.id)
                  .map((f) => (
                    <option key={f.id} value={f.id ?? ''}>
                      {f.name}
                    </option>
                  ))}
              </select>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-neutral-500">
            <span>{items ? `${filtered.length} dari ${items.length} item` : ''}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => void loadItems(true)} disabled={loading}>
              {loading ? 'Memuat…' : 'Muat ulang'}
            </button>
          </div>
          <ul className="mt-1 divide-y divide-neutral-100">
            {items === null && <li className="py-6 text-center text-sm text-neutral-500">{loading ? 'Memuat item…' : ''}</li>}
            {items !== null && filtered.length === 0 && <li className="py-6 text-center text-sm text-neutral-500">Tidak ada item.</li>}
            {filtered.map((it) => (
              <li key={it.id}>
                <button
                  type="button"
                  onClick={() => setSelId(it.id)}
                  className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-neutral-50 ${selId === it.id ? 'bg-brand-50' : ''}`}
                >
                  <KindIcon kind={it.type} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-ink-950">{it.name}</span>
                      {it.favorite && (
                        <span className="text-amber-500" aria-label="Favorit">
                          ★
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-neutral-500">
                      {it.username || it.uris[0]?.host || it.cardBrand || KIND_LABEL[it.type]}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {it.sharedWithHermes && (it.needsSync ? <span className="badge-amber">Perlu sinkron</span> : <span className="badge-dark">Hermes</span>)}
                    {it.hasTotp && <span className="badge-gray">2FA</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        {/* detail: side panel on desktop, sheet on phones */}
        <div className="hidden lg:block">
          {selected ? (
            <div className="card sticky top-4">
              <ItemDetail
                key={selected.id}
                item={selected}
                onEdit={() => setForm({ item: selected })}
                onDelete={() => setDel(selected)}
                onShare={() => setShare(selected)}
                onChanged={(m) => {
                  showFlash(m);
                  void loadItems(true);
                }}
              />
            </div>
          ) : (
            <div className="card text-center text-sm text-neutral-500">Pilih item untuk melihat detail.</div>
          )}
        </div>
      </div>

      {selected && (
        <div className="lg:hidden">
          <Sheet title={selected.name} onClose={() => setSelId(null)}>
            <ItemDetail
              key={selected.id}
              item={selected}
              hideTitle
              onEdit={() => setForm({ item: selected })}
              onDelete={() => setDel(selected)}
              onShare={() => setShare(selected)}
              onChanged={(m) => {
                showFlash(m);
                void loadItems(true);
              }}
            />
          </Sheet>
        </div>
      )}

      {form && (
        <ItemForm
          item={form.item}
          folders={folders}
          onClose={() => setForm(null)}
          onSaved={(m, id) => {
            setForm(null);
            showFlash(m);
            if (id) setSelId(id);
            void loadItems(true);
          }}
        />
      )}
      {del && (
        <DeleteSheet
          item={del}
          onClose={() => setDel(null)}
          onDeleted={(m) => {
            setDel(null);
            setSelId(null);
            showFlash(m);
            void loadItems(true);
          }}
        />
      )}
      {share && (
        <HermesShareSheet
          item={share}
          onClose={() => setShare(null)}
          onChanged={(m) => {
            showFlash(m);
            void loadItems(true);
          }}
        />
      )}
      {gen && (
        <Sheet title="Generator password" onClose={() => setGen(false)}>
          <Generator />
        </Sheet>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ detail

function SecretRow({
  label,
  item,
  field,
  plain,
  mono = true,
  multiline = false,
}: {
  label: string;
  item: ItemMeta;
  field: string;
  /** non-secret value already in metadata (copy without step-up) */
  plain?: string | null;
  mono?: boolean;
  multiline?: boolean;
}) {
  const { call } = useVault();
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTotp = field === 'totp';
  const [left, setLeft] = useState(0);

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!isTotp || value === null) return;
    const tick = () => setLeft(30 - (Math.floor(Date.now() / 1000) % 30));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [isTotp, value]);

  const fetchValue = async (purpose: 'show' | 'copy'): Promise<string | null> => {
    if (plain != null) return plain;
    setBusy(true);
    setMsg('');
    try {
      const r = await call<{ value: string }>('/api/vault/reveal', { method: 'POST', body: { id: item.id, field, purpose } });
      return r.value;
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setMsg(e instanceof Error ? e.message : 'Gagal');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const show = async () => {
    if (value !== null) {
      setValue(null);
      return;
    }
    const v = await fetchValue('show');
    if (v === null) return;
    setValue(v);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setValue(null), 30_000);
  };

  const copy = async () => {
    const v = value ?? (await fetchValue('copy'));
    if (v === null) return;
    const ok = await copyText(v);
    setMsg(ok ? (plain != null ? 'Disalin.' : 'Disalin — clipboard dibersihkan dalam 30 dtk.') : 'Gagal menyalin.');
    setTimeout(() => setMsg(''), 4000);
  };

  return (
    <div className="border-b border-neutral-100 py-2 last:border-0">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="flex items-start gap-2">
        <div className={`min-w-0 flex-1 py-1 text-sm ${mono ? 'font-mono' : ''} ${multiline ? 'whitespace-pre-wrap break-words' : 'truncate'}`}>
          {plain != null ? plain : value !== null ? value : <span className="tracking-widest text-neutral-400">••••••••</span>}
          {isTotp && value !== null && <span className="ml-2 text-xs text-neutral-500">({left} dtk)</span>}
        </div>
        {plain == null && (
          <button type="button" className="btn-ghost btn-sm min-h-11 sm:min-h-9" onClick={() => void show()} disabled={busy} aria-label={`${value !== null ? 'Sembunyikan' : 'Tampilkan'} ${label}`}>
            {value !== null ? 'Sembunyi' : 'Lihat'}
          </button>
        )}
        <button type="button" className="btn-outline btn-sm min-h-11 sm:min-h-9" onClick={() => void copy()} disabled={busy} aria-label={`Salin ${label}`}>
          Salin
        </button>
      </div>
      {msg && <p className="text-xs text-neutral-600">{msg}</p>}
    </div>
  );
}

const IDENTITY_LABEL: Record<string, string> = {
  title: 'Gelar',
  firstName: 'Nama depan',
  middleName: 'Nama tengah',
  lastName: 'Nama belakang',
  username: 'Username',
  company: 'Perusahaan',
  email: 'Email',
  phone: 'Telepon',
  address1: 'Alamat 1',
  address2: 'Alamat 2',
  address3: 'Alamat 3',
  city: 'Kota',
  state: 'Provinsi',
  postalCode: 'Kode pos',
  country: 'Negara',
  ssn: 'NIK / SSN',
  passportNumber: 'No. paspor',
  licenseNumber: 'No. SIM',
};

function ItemDetail({
  item,
  hideTitle,
  onEdit,
  onDelete,
  onShare,
  onChanged,
}: {
  item: ItemMeta;
  hideTitle?: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onShare: () => void;
  onChanged: (msg: string) => void;
}) {
  const { call } = useVault();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const canHermes = item.type === 'login' || item.type === 'card' || item.type === 'identity';

  const hermesAct = async (action: 'resync' | 'revoke') => {
    setBusy(action);
    setErr('');
    try {
      await call('/api/vault/hermes', { method: 'POST', body: { action, id: item.id } });
      onChanged(action === 'resync' ? `"${item.name}" disinkronkan ulang ke Hermes.` : `"${item.name}" dicabut dari Hermes.`);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setErr(e instanceof Error ? e.message : 'Gagal');
    } finally {
      setBusy('');
    }
  };

  return (
    <div>
      {!hideTitle && (
        <div className="mb-2 flex items-center gap-3">
          <KindIcon kind={item.type} />
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-ink-950">{item.name}</h2>
            <p className="text-xs text-neutral-500">
              {KIND_LABEL[item.type]}
              {item.folder ? ` · ${item.folder}` : ''}
            </p>
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-wrap gap-1.5">
        {hideTitle && <span className="badge-gray">{KIND_LABEL[item.type]}</span>}
        {hideTitle && item.folder && <span className="badge-gray">{item.folder}</span>}
        {item.favorite && <span className="badge-amber">★ Favorit</span>}
        {item.reprompt && <span className="badge-red">Minta ulang password</span>}
        {item.sharedWithHermes && (item.needsSync ? <span className="badge-amber">Hermes · perlu sinkron</span> : <span className="badge-dark">Dipakai Hermes</span>)}
      </div>

      <div>
        {item.type === 'login' && (
          <>
            {item.username && <SecretRow label="Username" item={item} field="username" plain={item.username} />}
            {item.hasPassword && <SecretRow label="Password" item={item} field="password" />}
            {item.hasTotp && <SecretRow label="Kode TOTP" item={item} field="totp" />}
            {item.uris.map((u) => (
              <div key={u.index} className="flex items-center gap-2 border-b border-neutral-100 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-neutral-500">Situs</div>
                  <div className="truncate text-sm">{u.display}</div>
                </div>
                {/^https?:\/\//.test(u.display) && (
                  <a className="btn-outline btn-sm min-h-11 sm:min-h-9" href={u.display} target="_blank" rel="noopener noreferrer">
                    Buka
                  </a>
                )}
              </div>
            ))}
          </>
        )}
        {item.type === 'card' && (
          <>
            {item.cardBrand && <SecretRow label="Jenis" item={item} field="-" plain={item.cardBrand} mono={false} />}
            <SecretRow label="Nama di kartu" item={item} field="cardholderName" mono={false} />
            {item.hasCardNumber && <SecretRow label="Nomor kartu" item={item} field="cardNumber" />}
            <SecretRow label="Kedaluwarsa" item={item} field="cardExpiry" />
            <SecretRow label="Kode keamanan" item={item} field="cardCode" />
          </>
        )}
        {item.type === 'identity' &&
          item.identityFields.map((f) => <SecretRow key={f} label={IDENTITY_LABEL[f] ?? f} item={item} field={`identity:${f}`} mono={false} />)}
        {item.type === 'ssh' && (
          <>
            <SecretRow label="Kunci publik" item={item} field="sshPublicKey" multiline />
            <SecretRow label="Kunci privat" item={item} field="sshPrivateKey" multiline />
          </>
        )}
        {item.fields.map((f, i) =>
          f.type === 3 ? null : <SecretRow key={i} label={f.name || `Field ${i + 1}`} item={item} field={`field:${i}`} mono={f.type === 1} />,
        )}
        {item.hasNotes && <SecretRow label="Catatan" item={item} field="notes" mono={false} multiline />}
      </div>
      <p className="mt-2 text-xs text-neutral-400">Diperbarui {fmtDate(item.revisionDate)}</p>

      {canHermes && (
        <div className="mt-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
          <p className="text-sm font-semibold">Hermes</p>
          <p className="text-xs text-neutral-600">
            {item.sharedWithHermes
              ? item.needsSync
                ? 'Item berubah sejak terakhir dibagikan. Sinkronkan ulang agar Hermes memakai nilai terbaru.'
                : 'Hermes dapat memakai item ini (nilai rahasia tidak pernah terlihat oleh model).'
              : 'Belum dibagikan. Hermes bisa login memakai item ini tanpa melihat password-nya.'}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!item.sharedWithHermes ? (
              <button type="button" className="btn-dark btn-sm flex-1" onClick={onShare}>
                Gunakan di Hermes
              </button>
            ) : (
              <>
                <button type="button" className="btn-outline btn-sm flex-1" onClick={() => void hermesAct('resync')} disabled={!!busy}>
                  {busy === 'resync' ? 'Menyinkronkan…' : 'Sinkronkan ulang'}
                </button>
                <button type="button" className="btn-outline btn-sm flex-1" onClick={onShare} disabled={!!busy}>
                  Ubah situs
                </button>
                <button type="button" className="btn-danger btn-sm flex-1" onClick={() => void hermesAct('revoke')} disabled={!!busy}>
                  {busy === 'revoke' ? 'Mencabut…' : 'Cabut dari Hermes'}
                </button>
              </>
            )}
          </div>
          {err && (
            <p className="mt-1 text-xs font-medium text-brand-700" role="alert">
              {err}
            </p>
          )}
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-outline flex-1" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="btn-danger flex-1" onClick={onDelete}>
          Hapus
        </button>
      </div>
    </div>
  );
}

function DeleteSheet({ item, onClose, onDeleted }: { item: ItemMeta; onClose: () => void; onDeleted: (m: string) => void }) {
  const { call } = useVault();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await call<{ hermesRevoked?: boolean; hermesError?: string }>(`/api/vault/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      let m = `"${item.name}" dipindahkan ke tempat sampah Bitwarden.`;
      if (r.hermesRevoked) m += ' Salinan Hermes juga dihapus.';
      if (r.hermesError) m += ` Gagal menghapus salinan Hermes: ${r.hermesError}`;
      onDeleted(m);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'cancelled')) setErr(e instanceof Error ? e.message : 'Gagal menghapus');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Hapus item?" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-neutral-700">
          &quot;{item.name}&quot; akan dipindahkan ke tempat sampah Bitwarden (bisa dipulihkan dari aplikasi Bitwarden selama 30 hari).
          {item.sharedWithHermes && ' Salinannya di vault Hermes akan dihapus.'}
        </p>
        {err && (
          <p className="text-sm font-medium text-brand-700" role="alert">
            {err}
          </p>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            Batal
          </button>
          <button type="button" className="btn-danger flex-1" onClick={() => void go()} disabled={busy}>
            {busy ? 'Menghapus…' : 'Hapus'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

'use client';

// "Agen": Hermes' own skills, memory status and usage — read straight from the same Hermes the browser
// Desktop (webapp.example.com) shows. Only skill on/off is writable here; memory content and anything
// risky stay read-only (open the webapp for those).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, EmptyState, IconBrain, IconSearch, IconSparkles, Input, SegmentedControl, Skeleton, Switch, toast } from '@/components/ui';
import { fmtNum, fmtWhen, hw, type HermesSkill, type MemoryStatus, type Usage } from './webapp-api';

type View = 'skills' | 'memory' | 'usage';

function useLoad<T>(path: string, visible: boolean, active: boolean) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await hw<T>(path));
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Gagal memuat');
    }
  }, [path]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch when this view becomes active
    if (visible && active) void load();
  }, [visible, active, load]);
  return { data, err, reload: load, setData };
}

const Err = ({ msg }: { msg: string }) => (
  <p role="alert" className="mb-3 rounded-ctl border border-line bg-sunken px-3 py-2 text-xs text-brand-700">
    {msg}
  </p>
);

function Skills({ visible, active }: { visible: boolean; active: boolean }) {
  const { data, err, setData } = useLoad<HermesSkill[]>('/skills', visible, active);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = (data ?? []).filter((k) => !s || k.name.toLowerCase().includes(s) || (k.description ?? '').toLowerCase().includes(s) || (k.category ?? '').toLowerCase().includes(s));
    return list.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }, [data, q]);
  const enabled = (data ?? []).filter((k) => k.enabled).length;

  const toggle = async (s: HermesSkill, on: boolean) => {
    setData((p) => (p ?? []).map((k) => (k.name === s.name ? { ...k, enabled: on } : k)));
    try {
      await hw('/skills/toggle', { method: 'PUT', body: { name: s.name, enabled: on } });
    } catch (e) {
      setData((p) => (p ?? []).map((k) => (k.name === s.name ? { ...k, enabled: !on } : k)));
      toast.error('Gagal mengubah skill', e instanceof Error ? e.message : undefined);
    }
  };

  if (!data) return err ? <Err msg={err} /> : <Skeleton className="h-24" />;
  const list = all || q ? shown : shown.slice(0, 60);
  return (
    <div className="space-y-3">
      {err && <Err msg={err} />}
      <Input leading={<IconSearch size={14} />} placeholder={`Cari ${data.length} skill`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Cari skill" />
      <p className="tnum text-xs text-fg-muted">{enabled} aktif dari {data.length}. Perubahan berlaku juga di webapp.</p>
      {list.length === 0 ? (
        <EmptyState icon={<IconSparkles size={18} />} title="Tidak ada yang cocok" />
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {list.map((s) => (
            <li key={s.name} className="flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium break-all text-fg">{s.name}</span>
                  {s.category && <Badge>{s.category}</Badge>}
                  {s.locked && <Badge tone="warn">Terkunci</Badge>}
                </div>
                {s.description && <p className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{s.description}</p>}
              </div>
              <Switch checked={s.enabled} onChange={(v) => void toggle(s, v)} label={<span className="sr-only">Aktifkan {s.name}</span>} />
            </li>
          ))}
        </ul>
      )}
      {!all && !q && shown.length > 60 && (
        <button type="button" className="text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => setAll(true)}>
          Tampilkan semua ({shown.length})
        </button>
      )}
    </div>
  );
}

function Memory({ visible, active }: { visible: boolean; active: boolean }) {
  const { data, err } = useLoad<MemoryStatus>('/memory', visible, active);
  if (!data) return err ? <Err msg={err} /> : <Skeleton className="h-24" />;
  const files = Object.entries(data.builtin_files ?? {});
  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Memori bawaan</h3>
        <ul className="divide-y divide-line rounded-card border border-line bg-surface text-sm">
          {files.length === 0 && <li className="p-3 text-xs text-fg-muted">Tidak ada data.</li>}
          {files.map(([k, n]) => (
            <li key={k} className="flex items-center justify-between p-3">
              <span className="text-fg">{k === 'memory' ? 'Catatan agen' : k === 'user' ? 'Profil pemilik' : k}</span>
              <span className="tnum text-xs text-fg-muted">{n > 0 ? `${(n / 1024).toFixed(1)} KB` : 'kosong'}</span>
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-xs text-fg-subtle">Isi memori tidak ditampilkan di portal. Lihat atau ubah lewat webapp Hermes.</p>
      </section>
      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Penyedia memori</h3>
        <p className="mb-2 text-xs text-fg-muted">Aktif: {data.active || 'bawaan saja'}</p>
        <ul className="space-y-2">
          {data.providers.map((p) => (
            <li key={p.name} className="rounded-card border border-line bg-surface p-3">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-fg">{p.name}</span>
                <Badge tone={p.available ? 'ok' : 'neutral'}>{p.available ? 'Siap' : 'Tidak siap'}</Badge>
                {p.configured && <Badge tone="info">Dikonfigurasi</Badge>}
              </div>
              {p.description && <p className="mt-1 text-xs text-fg-muted">{p.description}</p>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Bars({ daily }: { daily: Usage['daily'] }) {
  const days = daily.slice(-30);
  const max = Math.max(1, ...days.map((d) => d.output_tokens + d.input_tokens));
  return (
    <div role="img" aria-label="Grafik token harian" className="flex h-24 items-end gap-0.5">
      {days.map((d) => (
        <div key={d.day} className="group relative flex-1" title={`${d.day}: ${fmtNum(d.input_tokens + d.output_tokens)} token, ${d.sessions} sesi`}>
          <div className="w-full rounded-t-sm bg-brand-600/80 group-hover:bg-brand-700" style={{ height: `${Math.max(2, ((d.input_tokens + d.output_tokens) / max) * 96)}px` }} />
        </div>
      ))}
    </div>
  );
}

function UsageView({ visible, active }: { visible: boolean; active: boolean }) {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const { data, err } = useLoad<Usage>(`/analytics/usage?days=${days}`, visible, active);
  return (
    <div className="space-y-4">
      <SegmentedControl<'7' | '30' | '90'> label="Periode" size="sm" value={days} onChange={setDays} options={[{ value: '7', label: '7 hari' }, { value: '30', label: '30 hari' }, { value: '90', label: '90 hari' }]} />
      {err && <Err msg={err} />}
      {!data ? (
        !err && <Skeleton className="h-24" />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2">
            {[
              ['Sesi', fmtNum(data.totals.total_sessions)],
              ['Panggilan API', fmtNum(data.totals.total_api_calls)],
              ['Token masuk', fmtNum(data.totals.total_input)],
              ['Token keluar', fmtNum(data.totals.total_output)],
              ['Perkiraan biaya', `$${(data.totals.total_estimated_cost ?? 0).toFixed(2)}`],
              ['Biaya nyata', `$${(data.totals.total_actual_cost ?? 0).toFixed(2)}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-card border border-line bg-surface p-3">
                <dt className="text-[11px] text-fg-muted">{k}</dt>
                <dd className="tnum mt-0.5 text-base font-semibold text-fg">{v}</dd>
              </div>
            ))}
          </dl>
          {data.daily.length > 0 && (
            <section>
              <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Token per hari</h3>
              <Bars daily={data.daily} />
            </section>
          )}
          {(data.by_model ?? []).length > 0 && (
            <section>
              <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Model teratas</h3>
              <ul className="divide-y divide-line rounded-card border border-line bg-surface">
                {(data.by_model ?? []).slice(0, 6).map((m) => (
                  <li key={`${m.provider}/${m.model}`} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                    <span className="min-w-0 truncate text-fg">{m.model}</span>
                    <span className="tnum shrink-0 text-fg-muted">{fmtNum((m.input_tokens ?? 0) + (m.output_tokens ?? 0))} token · {m.sessions ?? 0} sesi</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* eslint-disable-next-line react-hooks/purity -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
          <p className="text-[11px] text-fg-subtle">Diperbarui {fmtWhen(Date.now() / 1000)}</p>
        </>
      )}
    </div>
  );
}

export default function AgentPanel({ visible }: { visible: boolean }) {
  const [view, setView] = useState<View>('skills');
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2">
        <div className="mb-2 flex items-center gap-2">
          <IconBrain size={16} className="text-fg-muted" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">Agen Hermes</h2>
            <p className="truncate text-xs text-fg-muted">Data yang sama dengan webapp Hermes</p>
          </div>
        </div>
        <SegmentedControl<View> label="Bagian" size="sm" value={view} onChange={setView} options={[{ value: 'skills', label: 'Skill' }, { value: 'memory', label: 'Memori' }, { value: 'usage', label: 'Pemakaian' }]} />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
        {view === 'skills' && <Skills visible={visible} active />}
        {view === 'memory' && <Memory visible={visible} active />}
        {view === 'usage' && <UsageView visible={visible} active />}
      </div>
    </div>
  );
}

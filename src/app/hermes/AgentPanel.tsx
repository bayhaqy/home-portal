'use client';

// "Agen": Hermes' own skills, memory status and usage — read straight from the same Hermes the browser
// Desktop (webapp.example.com) shows. Skill on/off and the holographic memory facts (list/add/edit/delete via
// /api/hermes/memory) are writable here; anything riskier stays read-only (open the webapp for those).
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Badge, Button, Dialog, EmptyState, IconBrain, IconButton, IconPencil, IconPlus, IconSearch, IconSparkles, IconTrash, Input, SegmentedControl, Skeleton, Switch, Textarea, toast } from '@/components/ui';
import { useT } from '@/lib/i18n/client';
import { ht } from './i18n-helper';
import { fmtNum, fmtWhen, hmem, hw, type HermesSkill, type MemoryFact, type MemoryFacts, type MemoryStatus, type Usage } from './webapp-api';

type View = 'skills' | 'memory' | 'usage';

function useLoad<T>(path: string, visible: boolean, active: boolean) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await hw<T>(path));
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.ag.load_fail'));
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
      toast.error(ht('hermes.ag.skill_fail'), e instanceof Error ? e.message : undefined);
    }
  };

  if (!data) return err ? <Err msg={err} /> : <Skeleton className="h-24" />;
  const list = all || q ? shown : shown.slice(0, 60);
  return (
    <div className="space-y-3">
      {err && <Err msg={err} />}
      <Input leading={<IconSearch size={14} />} placeholder={ht('hermes.ag.search_n', { n: data.length })} value={q} onChange={(e) => setQ(e.target.value)} aria-label={ht('hermes.ag.search_skill')} />
      <p className="tnum text-xs text-fg-muted">{ht('hermes.ag.enabled_of', { n: enabled, total: data.length })}</p>
      {list.length === 0 ? (
        <EmptyState icon={<IconSparkles size={18} />} title={ht('hermes.ag.no_match')} />
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {list.map((s) => (
            <li key={s.name} className="flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium break-all text-fg">{s.name}</span>
                  {s.category && <Badge>{s.category}</Badge>}
                  {s.locked && <Badge tone="warn">{ht('hermes.ag.locked')}</Badge>}
                </div>
                {s.description && <p className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{s.description}</p>}
              </div>
              <Switch checked={s.enabled} onChange={(v) => void toggle(s, v)} label={<span className="sr-only">{ht('hermes.ag.enable', { name: s.name })}</span>} />
            </li>
          ))}
        </ul>
      )}
      {!all && !q && shown.length > 60 && (
        <button type="button" className="text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => setAll(true)}>
          {ht('hermes.ag.show_all', { n: shown.length })}
        </button>
      )}
    </div>
  );
}

const SELECT_CLS = 'h-9 min-w-0 rounded-ctl border border-line bg-surface px-2 text-sm text-fg [@media(pointer:coarse)]:h-11';
const CAT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function FactForm({ initial, categories, busy, onSave, onCancel }: { initial?: { content: string; category: string }; categories: string[]; busy: boolean; onSave: (v: { content: string; category: string }) => void; onCancel: () => void }) {
  const t = useT();
  const [content, setContent] = useState(initial?.content ?? '');
  const [category, setCategory] = useState(initial?.category ?? 'general');
  const cat = category.trim().toLowerCase();
  const catOk = CAT_RE.test(cat);
  const textOk = content.trim().length > 0 && content.length <= 2000;
  const listId = useId();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (textOk && catOk) onSave({ content: content.trim(), category: cat });
      }}
    >
      <Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={4} maxLength={2000} placeholder={t('mem.placeholder')} aria-label={t('mem.content_label')} autoFocus />
      <div className="flex flex-wrap items-center gap-2">
        <Input inputSize="sm" className="w-40" list={listId} value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t('mem.category')} aria-invalid={!catOk} placeholder={t('mem.cat_placeholder')} />
        <datalist id={listId}>{categories.map((c) => <option key={c} value={c} />)}</datalist>
        <span className="tnum ml-auto text-xs text-fg-subtle">{content.length}/2000</span>
      </div>
      {!catOk && <p role="alert" className="text-xs text-brand-700">{t('mem.cat_hint')}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="secondary" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>
        <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!textOk || !catOk}>{t('common.save')}</Button>
      </div>
    </form>
  );
}

function Facts({ visible }: { visible: boolean }) {
  const t = useT();
  const [data, setData] = useState<MemoryFacts | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [delFact, setDelFact] = useState<MemoryFact | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let off = false;
    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (q.trim()) qs.set('q', q.trim());
        if (cat) qs.set('category', cat);
        const r = await hmem<MemoryFacts>(`?${qs.toString()}`);
        if (!off) {
          setData(r);
          setErr('');
        }
      } catch (e) {
        if (!off) setErr(e instanceof Error ? e.message : t('mem.load_fail'));
      }
    }, q ? 300 : 0);
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [visible, q, cat, nonce, t]);

  const reload = () => setNonce((n) => n + 1);
  const mutate = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    try {
      await fn();
      toast.ok(okMsg);
      setAdding(false);
      setEditId(null);
      setDelFact(null);
      reload();
    } catch (e) {
      toast.error(t('mem.save_fail'), e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const categories = data?.categories ?? [];
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{t('mem.title')}{data ? ` (${data.total})` : ''}</h3>
        <Button size="sm" variant="secondary" leading={<IconPlus size={14} />} onClick={() => { setAdding(true); setEditId(null); }} disabled={adding}>
          {t('mem.add')}
        </Button>
      </div>
      {adding && (
        <div className="rounded-card border border-line bg-surface p-3">
          <FactForm categories={categories} busy={busy} onCancel={() => setAdding(false)} onSave={(v) => void mutate(() => hmem('', { method: 'POST', body: v }), t('mem.added'))} />
        </div>
      )}
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <Input leading={<IconSearch size={14} />} placeholder={t('mem.search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('mem.search')} maxLength={200} />
        </div>
        <select className={SELECT_CLS} value={cat} onChange={(e) => setCat(e.target.value)} aria-label={t('mem.filter_cat')}>
          <option value="">{t('mem.all')}</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {err && <Err msg={err} />}
      {!data && !err && <Skeleton className="h-24" />}
      {data && data.facts.length === 0 && (
        <EmptyState icon={<IconBrain size={18} />} title={q || cat ? t('mem.no_match') : t('mem.empty')}>
          {q || cat ? t('mem.no_match_hint') : t('mem.empty_hint')}
        </EmptyState>
      )}
      {data && data.facts.length > 0 && (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {data.facts.map((f) => (
            <li key={f.id} className="p-3">
              {editId === f.id ? (
                <FactForm initial={{ content: f.content, category: f.category }} categories={categories} busy={busy} onCancel={() => setEditId(null)} onSave={(v) => void mutate(() => hmem(`/${f.id}`, { method: 'PATCH', body: v }), t('mem.updated'))} />
              ) : (
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm break-words whitespace-pre-wrap text-fg">{f.content}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge>{f.category}</Badge>
                      <span className="tnum text-xs text-fg-subtle">{t('mem.trust', { n: f.trust.toFixed(2) })}</span>
                      {f.updated_at && <span className="text-xs text-fg-subtle">{fmtWhen(f.updated_at.replace(' ', 'T') + 'Z')}</span>}
                    </div>
                  </div>
                  <IconButton size="sm" icon={<IconPencil size={14} />} aria-label={t('mem.edit')} onClick={() => { setEditId(f.id); setAdding(false); }} />
                  <IconButton size="sm" icon={<IconTrash size={14} />} aria-label={t('mem.delete')} onClick={() => setDelFact(f)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={!!delFact}
        onClose={() => !busy && setDelFact(null)}
        dismissable={!busy}
        title={t('mem.del_title')}
        description={t('mem.del_desc')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDelFact(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button variant="danger" loading={busy} onClick={() => delFact && void mutate(() => hmem(`/${delFact.id}`, { method: 'DELETE' }), t('mem.deleted'))}>{t('mem.del_confirm')}</Button>
          </>
        }
      >
        <p className="text-sm break-words whitespace-pre-wrap text-fg-muted">{delFact?.content.slice(0, 300)}</p>
      </Dialog>
    </section>
  );
}

function Memory({ visible, active }: { visible: boolean; active: boolean }) {
  const t = useT();
  const { data, err } = useLoad<MemoryStatus>('/memory', visible, active);
  if (!data) return err ? <Err msg={err} /> : <Skeleton className="h-24" />;
  const files = Object.entries(data.builtin_files ?? {});
  return (
    <div className="space-y-4">
      {data.active === 'holographic' ? (
        <Facts visible={visible} />
      ) : (
        <p className="rounded-card border border-line bg-sunken p-3 text-xs text-fg-muted">
          {t('mem.only_holo', { active: data.active || t('mem.builtin_only') })}
        </p>
      )}
      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{t('mem.builtin')}</h3>
        <ul className="divide-y divide-line rounded-card border border-line bg-surface text-sm">
          {files.length === 0 && <li className="p-3 text-xs text-fg-muted">{t('mem.no_data')}</li>}
          {files.map(([k, n]) => (
            <li key={k} className="flex items-center justify-between p-3">
              <span className="text-fg">{k === 'memory' ? t('mem.agent_notes') : k === 'user' ? t('mem.owner_profile') : k}</span>
              <span className="tnum text-xs text-fg-muted">{n > 0 ? `${(n / 1024).toFixed(1)} KB` : t('mem.file_empty')}</span>
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-xs text-fg-subtle">{t('mem.content_hidden')}</p>
      </section>
      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{t('mem.providers')}</h3>
        <p className="mb-2 text-xs text-fg-muted">{t('mem.active', { active: data.active || t('mem.builtin_only') })}</p>
        <ul className="space-y-2">
          {data.providers.map((p) => (
            <li key={p.name} className="rounded-card border border-line bg-surface p-3">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-fg">{p.name}</span>
                <Badge tone={p.available ? 'ok' : 'neutral'}>{p.available ? t('mem.ready') : t('mem.not_ready')}</Badge>
                {p.configured && <Badge tone="info">{t('mem.configured')}</Badge>}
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
    <div role="img" aria-label={ht('hermes.ag.chart')} className="flex h-24 items-end gap-0.5">
      {days.map((d) => (
        <div key={d.day} className="group relative flex-1" title={ht('hermes.ag.bar_tip', { day: d.day, tok: fmtNum(d.input_tokens + d.output_tokens), n: d.sessions })}>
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
      <SegmentedControl<'7' | '30' | '90'> label={ht('hermes.ag.period')} size="sm" value={days} onChange={setDays} options={[{ value: '7', label: ht('hermes.ag.7d') }, { value: '30', label: ht('hermes.ag.30d') }, { value: '90', label: ht('hermes.ag.90d') }]} />
      {err && <Err msg={err} />}
      {!data ? (
        !err && <Skeleton className="h-24" />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2">
            {[
              [ht('hermes.ag.u.sessions'), fmtNum(data.totals.total_sessions)],
              [ht('hermes.ag.u.calls'), fmtNum(data.totals.total_api_calls)],
              [ht('hermes.ag.u.in'), fmtNum(data.totals.total_input)],
              [ht('hermes.ag.u.out'), fmtNum(data.totals.total_output)],
              [ht('hermes.ag.u.est'), `$${(data.totals.total_estimated_cost ?? 0).toFixed(2)}`],
              [ht('hermes.ag.u.act'), `$${(data.totals.total_actual_cost ?? 0).toFixed(2)}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-card border border-line bg-surface p-3">
                <dt className="text-[11px] text-fg-muted">{k}</dt>
                <dd className="tnum mt-0.5 text-base font-semibold text-fg">{v}</dd>
              </div>
            ))}
          </dl>
          {data.daily.length > 0 && (
            <section>
              <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{ht('hermes.ag.tok_day')}</h3>
              <Bars daily={data.daily} />
            </section>
          )}
          {(data.by_model ?? []).length > 0 && (
            <section>
              <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{ht('hermes.ag.top_models')}</h3>
              <ul className="divide-y divide-line rounded-card border border-line bg-surface">
                {(data.by_model ?? []).slice(0, 6).map((m) => (
                  <li key={`${m.provider}/${m.model}`} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                    <span className="min-w-0 truncate text-fg">{m.model}</span>
                    <span className="tnum shrink-0 text-fg-muted">{ht('hermes.ag.tok_sess', { tok: fmtNum((m.input_tokens ?? 0) + (m.output_tokens ?? 0)), n: m.sessions ?? 0 })}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* eslint-disable-next-line react-hooks/purity -- intentional: React Compiler rule; fixing would alter runtime behaviour */}
          <p className="text-[11px] text-fg-subtle">{ht('hermes.ag.updated', { when: fmtWhen(Date.now() / 1000) })}</p>
        </>
      )}
    </div>
  );
}

export default function AgentPanel({ visible }: { visible: boolean }) {
  const t = useT();
  const [view, setView] = useState<View>('skills');
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2">
        <div className="mb-2 flex items-center gap-2">
          <IconBrain size={16} className="text-fg-muted" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">{ht('hermes.ag.title')}</h2>
            <p className="truncate text-xs text-fg-muted">{ht('hermes.ag.sub')}</p>
          </div>
        </div>
        <SegmentedControl<View> label={t('agent.section')} size="sm" value={view} onChange={setView} options={[{ value: 'skills', label: t('agent.tab.skills') }, { value: 'memory', label: t('agent.tab.memory') }, { value: 'usage', label: t('agent.tab.usage') }]} />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
        {view === 'skills' && <Skills visible={visible} active />}
        {view === 'memory' && <Memory visible={visible} active />}
        {view === 'usage' && <UsageView visible={visible} active />}
      </div>
    </div>
  );
}

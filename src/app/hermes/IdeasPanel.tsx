'use client';
import { EmptyState, IconLightbulb, IconMic, IconX } from '@/components/ui';

// Hermes Workspace "Ideas": quick capture (typed or dictated), auto-categorised by Hermes, grouped view.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fmtRel, ws, type Idea } from './workspace-api';
import { ht } from './i18n-helper';


interface SpeechRec {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechCtor = new () => SpeechRec;

/** Capture box shared by the Ideas panel and the status strip. */
export function IdeaCapture({ onSaved, autoFocus, compact }: { onSaved?: (i: Idea) => void; autoFocus?: boolean; compact?: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);
  const [listening, setListening] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const rec = useRef<SpeechRec | null>(null);

  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setCanSpeak(!!(w.SpeechRecognition || w.webkitSpeechRecognition));
    return () => rec.current?.stop();
  }, []);

  const save = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await ws<{ idea: Idea }>('/ideas', { method: 'POST', body: { text: t } });
      setText('');
      setOk(true);
      setTimeout(() => setOk(false), 1800);
      onSaved?.(r.idea);
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.id.save_fail'));
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (listening) {
      rec.current?.stop();
      return;
    }
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
    const C = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!C) return;
    const r = new C();
    r.lang = ht('hermes.loc');
    r.interimResults = false;
    r.onresult = (e) => {
      const said = Array.from(e.results)
        .map((x) => x[0]?.transcript ?? '')
        .join(' ')
        .trim();
      if (said) setText((p) => (p ? `${p} ${said}` : said).slice(0, 500));
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    try {
      r.start();
    } catch {
      setListening(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex items-end gap-2">
        <label className="sr-only" htmlFor={compact ? 'idea-capture-strip' : 'idea-capture'}>
          {ht('hermes.id.new')}
        </label>
        <textarea
          id={compact ? 'idea-capture-strip' : 'idea-capture'}
          className="input !min-h-11 resize-none py-2.5"
          rows={compact ? 1 : 2}
          autoFocus={autoFocus}
          placeholder={listening ? ht('hermes.id.listening') : ht('hermes.id.capture_ph')}
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void save();
            }
          }}
        />
        {canSpeak && (
          <button type="button" className={`btn-outline min-h-11 min-w-11 shrink-0 justify-center ${listening ? '!border-brand-600 !bg-brand-50 !text-brand-700' : ''}`} onClick={toggleMic} aria-pressed={listening} aria-label={listening ? ht('hermes.id.stop_rec') : ht('hermes.id.dictate')} title={ht('hermes.id.dictate_tip')}>
            <IconMic size={18} className={listening ? 'animate-pulse' : ''} />
          </button>
        )}
        <button type="submit" className="btn-dark min-h-11 shrink-0" disabled={!text.trim() || busy}>
          {ok ? ht('hermes.id.saved') : ht('hermes.id.save')}
        </button>
      </div>
      {err && <p className="mt-1 text-xs text-brand-700" role="alert">{err}</p>}
    </form>
  );
}

export default function IdeasPanel({ refreshKey, onPromoted }: { refreshKey?: number; onPromoted?: () => void }) {
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [cat, setCat] = useState('');
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState('');
  const [editing, setEditing] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDq(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (dq) p.set('q', dq);
      const r = await ws<{ ideas: Idea[]; categories: string[] }>(`/ideas${p.toString() ? `?${p}` : ''}`);
      setIdeas(r.ideas);
      setCats(r.categories);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.id.load_fail'));
    }
  }, [dq]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    void load();
  }, [load, refreshKey]);
  const pending = ideas?.some((i) => i.cat_state === 'pending') ?? false;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void load(), 6000);
    return () => clearInterval(t);
  }, [pending, load]);

  const groups = useMemo(() => {
    const m = new Map<string, Idea[]>();
    for (const i of ideas ?? []) {
      if (cat && i.category !== cat) continue;
      if (!m.has(i.category)) m.set(i.category, []);
      m.get(i.category)?.push(i);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [ideas, cat]);

  const say = (m: string) => {
    setFlash(m);
    setTimeout(() => setFlash(''), 3500);
  };
  const promote = async (i: Idea) => {
    try {
      await ws(`/ideas/${i.id}/promote`, { method: 'POST', body: {} });
      say('Dijadikan Goal');
      void load();
      onPromoted?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.id.fail'));
    }
  };
  const del = async (i: Idea) => {
    try {
      await ws(`/ideas/${i.id}`, { method: 'DELETE' });
      setIdeas((c) => (c ? c.filter((x) => x.id !== i.id) : c));
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.id.fail'));
    }
  };
  const recat = async (i: Idea, category: string) => {
    setEditing(null);
    try {
      const r = await ws<{ idea: Idea }>(`/ideas/${i.id}`, { method: 'PATCH', body: { category } });
      setIdeas((c) => (c ? c.map((x) => (x.id === i.id ? r.idea : x)) : c));
    } catch (e) {
      setErr(e instanceof Error ? e.message : ht('hermes.id.fail'));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <IdeaCapture onSaved={(i) => setIdeas((c) => [i, ...(c ?? [])])} />
        <div className="flex gap-2">
          <input className="input !min-h-10" type="search" placeholder={ht('hermes.id.search_ph')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={ht('hermes.id.search_ph')} />
          <select className="input !min-h-10 !w-auto" value={cat} onChange={(e) => setCat(e.target.value)} aria-label={ht('hermes.id.cat_filter')}>
            <option value="">{ht('hermes.id.all')}</option>
            {cats.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        {flash && <p className="text-xs font-semibold text-emerald-700" role="status">{flash}</p>}
        {err && <p className="text-xs text-brand-700" role="alert">{err}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {ideas === null ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="ui-skel h-14" />)}</div>
        ) : groups.length === 0 ? (
          <EmptyState icon={<IconLightbulb size={18} />} title={dq || cat ? ht('hermes.id.none_match') : ht('hermes.id.none')}>
            {ht('hermes.id.hint')}
          </EmptyState>
        ) : (
          groups.map(([name, list]) => (
            <section key={name} className="mb-4" aria-label={name}>
              <h3 className="mb-1.5 flex items-center gap-2 px-1 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">
                <span className="h-2 w-2 rounded-full bg-brand-600" aria-hidden="true" />
                {name}
                <span className="text-fg-subtle">{list.length}</span>
              </h3>
              <ul className="space-y-1.5">
                {list.map((i) => (
                  <li key={i.id} className="rounded-xl border border-line bg-surface p-3 text-sm ">
                    <p className="break-words whitespace-pre-wrap text-fg">{i.text}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
                      {editing === i.id ? (
                        <select autoFocus className="input !min-h-8 !w-auto !py-0 !text-xs" defaultValue={i.category} onChange={(e) => void recat(i, e.target.value)} onBlur={() => setEditing(null)} aria-label={ht('hermes.id.change_cat')}>
                          {cats.map((c) => (
                            <option key={c}>{c}</option>
                          ))}
                        </select>
                      ) : (
                        <button type="button" className="rounded-full bg-hover px-2 py-0.5 font-medium hover:bg-press" onClick={() => setEditing(i.id)} title={ht('hermes.id.change_cat')}>
                          {i.cat_state === 'pending' ? 'menentukan…' : i.category}
                        </button>
                      )}
                      <span>{fmtRel(i.created_at)}</span>
                      {i.source === 'hermes' && <span>{ht('hermes.id.from_hermes')}</span>}
                      <span className="ml-auto flex gap-1">
                        {i.promoted_goal_id ? (
                          <span className="badge-green">{ht('hermes.id.is_goal')}</span>
                        ) : (
                          <button type="button" className="btn-outline btn-sm min-h-9" onClick={() => void promote(i)}>
                            {ht('hermes.id.make_goal')}
                          </button>
                        )}
                        <button type="button" className="btn-ghost btn-sm min-h-9 text-brand-700" onClick={() => void del(i)} aria-label={ht('hermes.id.del')}>
                          <IconX size={14} />
                        </button>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

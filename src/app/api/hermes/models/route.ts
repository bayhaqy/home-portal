import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { gatewayDown, hermesFetch, hermesGuard } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface ProviderOut {
  slug: string;
  name: string;
  current: boolean;
  models: string[];
  /** listed by Hermes but flagged unavailable (shown greyed, same inventory as the Hermes dashboard/webapp) */
  unavailable: string[];
}
interface ModelsOut {
  current: { model: string; provider: string };
  providers: ProviderOut[];
  fetchedAt: number;
}

const TTL_MS = 10 * 60 * 1000;
let cache: { at: number; data: ModelsOut } | null = null;
let inflight: Promise<ModelsOut | null> | null = null;

const ID_RE = /^[A-Za-z0-9._:/@+-]{1,200}$/;

function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

const CLAUDE_RE = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-[])/;

/**
 * Claude providers list every historical version; the picker only needs the newest of each family
 * (e.g. Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2). Other providers and non-matching ids pass through.
 */
function latestClaudeOnly(ids: string[]): string[] {
  const best = new Map<string, number>();
  const score = (id: string): [string, number] | null => {
    const m = CLAUDE_RE.exec(id);
    return m ? [m[1], Number(m[2]) * 100 + Number(m[3] ?? 0)] : null;
  };
  for (const id of ids) {
    const s = score(id);
    if (s && s[1] > (best.get(s[0]) ?? -1)) best.set(s[0], s[1]);
  }
  return ids.filter((id) => {
    const s = score(id);
    return !s || best.get(s[0]) === s[1];
  });
}

async function load(): Promise<ModelsOut | null> {
  // /api/model/options = the dashboard/TUI picker inventory (providers the
  // owner has configured + their model catalogs). Credentials are never part
  // of it. It may fetch remote catalogs, hence the cache.
  const res = await hermesFetch('/api/model/options?include_unconfigured=0', { timeoutMs: 45000 });
  if (!res.ok) return null;
  const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw) return null;
  const providers: ProviderOut[] = [];
  for (const p of Array.isArray(raw.providers) ? (raw.providers as Record<string, unknown>[]) : []) {
    if (!p || typeof p !== 'object') continue;
    const slug = str(p.slug, 80);
    if (!slug || p.authenticated !== true) continue;
    const unavailable = new Set(Array.isArray(p.unavailable_models) ? (p.unavailable_models as unknown[]).map((m) => String(m)) : []);
    let all = (Array.isArray(p.models) ? (p.models as unknown[]) : [])
      .map((m) => (typeof m === 'string' ? m : m && typeof m === 'object' ? str((m as { id?: unknown }).id) : ''))
      .filter((m) => m && ID_RE.test(m))
      .slice(0, 500);
    if (slug === 'anthropic' || slug.startsWith('claude-')) all = latestClaudeOnly(all);
    const models = all.filter((m) => !unavailable.has(m));
    const unavail = all.filter((m) => unavailable.has(m));
    if (!models.length && !unavail.length) continue;
    providers.push({ slug, name: str(p.name, 120) || slug, current: p.is_current === true, models, unavailable: unavail });
  }
  providers.sort((a, b) => Number(b.current) - Number(a.current));
  return {
    current: { model: str(raw.model), provider: str(raw.provider, 80) },
    providers,
    fetchedAt: Date.now(),
  };
}

/** GET /api/hermes/models[?refresh=1] — models the owner can pick per chat turn. */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  const refresh = req.nextUrl.searchParams.get('refresh') === '1';
  if (!refresh && cache && Date.now() - cache.at < TTL_MS) return NextResponse.json(cache.data);
  try {
    if (!inflight) {
      inflight = load().finally(() => {
        inflight = null;
      });
    }
    const data = await inflight;
    if (!data) {
      if (cache) return NextResponse.json(cache.data);
      return NextResponse.json({ error: tr('hermes.api.models_down') }, { status: 502 });
    }
    cache = { at: Date.now(), data };
    return NextResponse.json(data);
  } catch {
    if (cache) return NextResponse.json(cache.data);
    return gatewayDown();
  }
}

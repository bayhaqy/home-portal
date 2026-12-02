import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { isWebappError, webappClient, webappMediaIndex } from '@/lib/hermes-webapp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path?: string[] }> };

/**
 * /api/hermes/webapp/<x...>  ->  Hermes upstream /api/<x...> (the same REST surface the browser Desktop
 * at webapp.example.com uses: cron jobs, skills, memory status, usage analytics, audio relay).
 * Same guard as every Hermes route (admin + 'hermes' permission + MFA session; CSRF on mutations).
 * The browser never sees an upstream host, credential or cookie; everything not on the allowlist in
 * server/hermes-webapp-client.js is refused there. Audit details carry ids/lengths only.
 * Internal routes: `_status` (availability), `_media-index` (cross-session gallery refs).
 */
async function run(req: NextRequest, ctx: Ctx, mutating: boolean) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating });
  if (g.res) return g.res;
  const { path } = await ctx.params;
  const segments = path ?? [];
  if (segments.length < 1 || segments.length > 5) return NextResponse.json({ error: tr('hermes.api.not_found') }, { status: 404 });
  const noStore = { 'cache-control': 'no-store' };
  try {
    if (segments[0] === '_status' && req.method === 'GET') {
      return NextResponse.json(await webappClient().availability(), { headers: noStore });
    }
    if (segments[0] === '_media-index' && req.method === 'GET') {
      const n = Math.min(30, Math.max(1, Number(req.nextUrl.searchParams.get('sessions')) || 12));
      return NextResponse.json(await webappMediaIndex(n), { headers: noStore });
    }
    let body: unknown = undefined;
    if (mutating) body = await req.json().catch(() => ({}));
    const query: Record<string, string> = {};
    req.nextUrl.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    const out = await webappClient().call({ method: req.method, path: `/api/${segments.join('/')}`, query, body });
    if (out.audit && out.status < 400) hermesAudit(req, g.user, out.audit.action, out.audit.detail);
    return NextResponse.json(out.body, { status: out.status, headers: noStore });
  } catch (e) {
    console.error('[hermes.webapp]', e instanceof Error ? e.message : 'error');
    if (isWebappError(e)) return NextResponse.json({ error: e.status >= 500 ? tr('hermes.api.server_error') : e.message }, { status: e.status });
    return NextResponse.json({ error: tr('hermes.api.server_error') }, { status: 500 });
  }
}

export const GET = (req: NextRequest, ctx: Ctx) => run(req, ctx, false);
export const POST = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const PUT = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const PATCH = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const DELETE = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);

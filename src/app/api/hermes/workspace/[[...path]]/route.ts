import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { workspaceApi } from '@/lib/hermes-workspace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path?: string[] }> };

/**
 * /api/hermes/workspace/** — goals, ideas, settings, gallery, status of the Hermes Workspace.
 * Same guard as every Hermes route (admin + 'hermes' permission + MFA session; CSRF on mutations).
 * All logic lives in server/hermes-workspace-api.js; audit details carry ids/sizes only.
 */
async function run(req: NextRequest, ctx: Ctx, mutating: boolean) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating });
  if (g.res) return g.res;
  const { path } = await ctx.params;
  const segments = (path ?? []).map((s) => s.slice(0, 40));
  if (segments.length > 3) return NextResponse.json({ error: tr('hermes.api.not_found') }, { status: 404 });
  let body: unknown = undefined;
  if (mutating) body = await req.json().catch(() => ({}));
  const query: Record<string, string> = {};
  req.nextUrl.searchParams.forEach((v, k) => {
    query[k] = v.slice(0, 120);
  });
  try {
    const out = await workspaceApi({ method: req.method, segments, query, body });
    if (out.audit && out.status < 400) hermesAudit(req, g.user, out.audit.action, out.audit.detail);
    return NextResponse.json(out.body, { status: out.status });
  } catch {
    return NextResponse.json({ error: tr('hermes.api.server_error') }, { status: 500 });
  }
}

export const GET = (req: NextRequest, ctx: Ctx) => run(req, ctx, false);
export const POST = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const PUT = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const PATCH = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);
export const DELETE = (req: NextRequest, ctx: Ctx) => run(req, ctx, true);

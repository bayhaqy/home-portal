import { NextRequest, NextResponse } from 'next/server';
import { hermesAudit, hermesGuard } from '@/lib/hermes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/hermes/voice/live/stop {seconds, reason?} -> audit trail only (`hermes.voice.live.stop`, duration and
 * a fixed reason code; no content). The session itself is closed by the browser over the data channel.
 */
export async function POST(req: NextRequest) {
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const b = (await req.json().catch(() => ({}))) as { seconds?: unknown; reason?: unknown };
  const seconds = typeof b.seconds === 'number' && Number.isFinite(b.seconds) ? Math.min(24 * 3600, Math.max(0, Math.round(b.seconds))) : 0;
  const reason = typeof b.reason === 'string' && /^(user|max|idle|error|closed)$/.test(b.reason) ? b.reason : 'user';
  hermesAudit(req, g.user, 'hermes.voice.live.stop', `duration=${seconds}s reason=${reason}`);
  return NextResponse.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}

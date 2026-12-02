import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesGuard } from '@/lib/hermes';
import { webappClient } from '@/lib/hermes-webapp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/hermes/voice/engines -> which OPTIONAL engines Mode Suara can use besides the browser's.
 * `hermes`: speech-to-text / text-to-speech relayed by the owner's Hermes gateway (the same
 * /api/audio/* routers the browser Desktop at webapp.example.com uses), reached server-side through
 * server/hermes-webapp-client.js. Available = that Hermes surface answers right now. No audio is
 * generated or sent by this check. `local` stays unavailable (kept for older clients).
 */
export async function GET(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req);
  if (g.res) return g.res;
  let ok = false;
  let reason: string | undefined;
  try {
    const a = await webappClient().availability();
    ok = a.web.available;
    if (!ok) reason = tr('hermes.api.webapp_down');
  } catch {
    reason = tr('hermes.api.hermes_down');
  }
  const hermes = { available: ok, reason };
  return NextResponse.json(
    { stt: { hermes, local: { available: false, reason: tr('hermes.api.unused') } }, tts: { hermes, local: { available: false, reason: tr('hermes.api.unused') } } },
    { headers: { 'cache-control': 'no-store' } },
  );
}

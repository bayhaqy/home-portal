import { NextRequest, NextResponse } from 'next/server';
import { reqT } from '@/lib/i18n/core';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { hermesRuns } from '@/lib/hermes-runs';
import type { SendMode } from '@/lib/hermes-run-types';
import { failResponse, readJson } from '../../runs/shared';
import { buildVoiceInstructions } from '../voice-policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODES = new Set(['auto', 'queue', 'steer', 'interrupt']);
const MAX_TEXT = 4000;
const MAX_FRAME_CHARS = 700_000; // ~500 KB of JPEG as base64: a 640 px frame is ~40-80 KB
const FRAME_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

/**
 * POST /api/hermes/voice/runs {sessionId, message, mode?, lang?, frame?: "data:image/jpeg;base64,…"}
 * Same as POST /api/hermes/runs (shared run manager, same guard: admin + hermes permission + MFA + CSRF),
 * but the run carries the voice instructions (voice-policy.ts) and at most ONE camera frame, which is only
 * forwarded to Hermes as an image part of this message. Content/frames are never audited or logged.
 */
export async function POST(req: NextRequest) {
  const tr = reqT(req);
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  if (typeof body.sessionId !== 'string') return NextResponse.json({ error: tr('hermes.api.session_id_required') }, { status: 400 });
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) return NextResponse.json({ error: tr('hermes.api.empty_msg_dot') }, { status: 400 });
  if (message.length > MAX_TEXT) return NextResponse.json({ error: tr('hermes.api.utter_long') }, { status: 413 });
  const mode: SendMode = typeof body.mode === 'string' && MODES.has(body.mode) ? (body.mode as SendMode) : 'auto';
  let images: { dataUrl: string }[] = [];
  if (typeof body.frame === 'string' && body.frame) {
    if (body.frame.length > MAX_FRAME_CHARS || !FRAME_RE.test(body.frame)) return NextResponse.json({ error: tr('hermes.api.bad_frame') }, { status: 400 });
    images = [{ dataUrl: body.frame }];
  }
  try {
    const out = await hermesRuns().start({
      sessionId: body.sessionId,
      message,
      mode,
      images,
      title: typeof body.title === 'string' ? body.title : undefined,
      instructions: buildVoiceInstructions({ camera: images.length > 0, lang: typeof body.lang === 'string' ? body.lang : undefined, live: body.live === true, context: typeof body.context === 'string' ? body.context : undefined }),
      userId: g.user.id,
      username: g.user.username,
    });
    hermesAudit(req, g.user, 'hermes.voice.turn', `run=${out.runId} session=${out.sessionId} len=${message.length} mode=${out.mode} frame=${images.length}${body.live === true ? ' live=1' : ''}`);
    return NextResponse.json(out, { status: 202 });
  } catch (e) {
    return failResponse(e, req);
  }
}

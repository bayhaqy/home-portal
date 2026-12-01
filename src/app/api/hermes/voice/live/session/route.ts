import { NextRequest, NextResponse } from 'next/server';
import { hermesAudit, hermesGuard } from '@/lib/hermes';
import { isWebappError, webappClient } from '@/lib/hermes-webapp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// In-memory sliding window: starting a billed live session at most 5x per 10 minutes (single-owner portal).
const WINDOW_MS = 10 * 60_000;
const MAX_STARTS = 5;
const starts: number[] = [];

/**
 * POST /api/hermes/voice/live/session {sdp} -> {sessionId, sdp: <answer>}
 * Exchanges the browser's WebRTC offer for a GPT-Live session answer using the OpenAI key that lives in Hermes
 * (server-side only: this route returns just the session id and the SDP answer). Starting a session is billed
 * (~$0.05/min) on that key, so: admin + hermes permission + MFA + CSRF, rate-limited, audited
 * (`hermes.voice.live.start`, no content). The client must call it only after an explicit tap on "Mulai Live".
 */
export async function POST(req: NextRequest) {
  const g = hermesGuard(req, { mutating: true });
  if (g.res) return g.res;
  const now = Date.now();
  while (starts.length && now - starts[0] > WINDOW_MS) starts.shift();
  if (starts.length >= MAX_STARTS) {
    return NextResponse.json({ error: 'Terlalu sering memulai Mode Live. Tunggu beberapa menit.' }, { status: 429, headers: { 'retry-after': '120' } });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Permintaan tidak valid' }, { status: 400 });
  }
  const sdp = body && typeof body === 'object' ? (body as { sdp?: unknown }).sdp : undefined;
  if (typeof sdp !== 'string') return NextResponse.json({ error: 'Penawaran WebRTC wajib diisi' }, { status: 400 });
  const noStore = { 'cache-control': 'no-store' };
  try {
    // a check first: never forward an offer (and never count a start) when no key is configured
    const st = await webappClient().call({ method: 'GET', path: '/api/audio/voice-live/status' });
    if (st.status === 200 && !(st.body as { available?: boolean }).available) {
      return NextResponse.json({ error: 'Mode Live belum aktif: kunci OpenAI belum diatur di Hermes.' }, { status: 503, headers: noStore });
    }
    const out = await webappClient().call({ method: 'POST', path: '/api/audio/voice-live/session', body: { sdp } }, { internal: true });
    if (out.status !== 200) {
      const msg = String((out.body as { error?: string } | null)?.error ?? '').slice(0, 200);
      return NextResponse.json({ error: msg || 'GPT-Live gagal dimulai.' }, { status: out.status >= 400 && out.status < 600 ? out.status : 502, headers: noStore });
    }
    const b = out.body as { session?: { id?: string }; transport?: { sdp?: string } };
    if (!b?.transport?.sdp) return NextResponse.json({ error: 'GPT-Live tidak memberi jawaban.' }, { status: 502, headers: noStore });
    starts.push(now);
    hermesAudit(req, g.user, 'hermes.voice.live.start', `session=${(b.session?.id ?? '').slice(0, 40)}`);
    return NextResponse.json({ sessionId: b.session?.id ?? '', sdp: b.transport.sdp }, { headers: noStore });
  } catch (e) {
    console.error('[hermes.voice.live]', e instanceof Error ? e.message : 'error');
    if (isWebappError(e)) return NextResponse.json({ error: e.status >= 500 ? 'Terjadi kesalahan pada server' : e.message }, { status: e.status, headers: noStore });
    return NextResponse.json({ error: 'Terjadi kesalahan pada server' }, { status: 500, headers: noStore });
  }
}

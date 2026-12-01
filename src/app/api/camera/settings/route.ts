import { NextRequest, NextResponse } from 'next/server';
import { camera, cameraAudit, cameraGuard, NO_STORE, readJson } from '@/lib/camera';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const g = cameraGuard(req);
  if (g.res) return g.res;
  return NextResponse.json({ settings: camera().getSettings() }, { headers: NO_STORE });
}

/** PUT /api/camera/settings {…partial…} -> status. Values are validated/clamped by the manager. */
export async function PUT(req: NextRequest) {
  const g = cameraGuard(req, { mutating: true });
  if (g.res) return g.res;
  const body = await readJson(req);
  delete body.armed; // arming has its own endpoint (and audit entry)
  const before = camera().getSettings() as unknown as Record<string, unknown>;
  const status = camera().updateSettings(body);
  const after = status.settings as unknown as Record<string, unknown>;
  const changed = Object.keys(body).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  // microphone policy: its own audit entries (values only, never audio)
  if (changed.includes('audio')) cameraAudit(req, g.user, after.audio ? 'camera.mic.enabled' : 'camera.mic.disabled', after.audio ? 'Rekam suara server diaktifkan' : 'Rekam suara server dimatikan', 'warning');
  if (changed.includes('soundTrigger')) cameraAudit(req, g.user, 'camera.sound.trigger', `suara sebagai pemicu ${after.soundTrigger ? 'aktif' : 'mati'} (ambang ${String(after.soundThresholdDb)} dB, jeda ${String(after.soundCooldownSec)} dtk)`, 'warning');
  if (changed.includes('talk')) cameraAudit(req, g.user, after.talk ? 'camera.talk.enabled' : 'camera.talk.disabled', after.talk ? 'Bicara ke laptop (interkom) diaktifkan' : 'Bicara ke laptop (interkom) dimatikan', 'warning');
  if (changed.includes('audioFilter')) cameraAudit(req, g.user, 'camera.audio.filter', `peredam bising server: ${String(after.audioFilter)}`);
  if (changed.length) {
    // face settings are biometric policy: record the new values too (numbers/booleans only)
    const vals = changed.filter((k) => k.startsWith('face')).map((k) => `${k}=${String(after[k])}`);
    cameraAudit(req, g.user, 'camera.settings', `diubah: ${changed.join(', ')}${vals.length ? ` (${vals.join(', ')})` : ''}`, vals.length ? 'warning' : 'info');
  }
  return NextResponse.json(status);
}

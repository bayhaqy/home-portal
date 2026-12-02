import { NextRequest, NextResponse } from 'next/server';
import { power, POWER_ID_RE } from '@/lib/power';
import { logAudit, auditCtx } from '@/lib/audit';
import { reqT } from '@/lib/i18n/core';
import { NO_STORE, powerFail, powerGuard } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function snapshot() {
  const { c, db } = power();
  return {
    profiles: c.listDevices(db),
    tariff: c.getTariff(db),
    presets: c.TARIFF_PRESETS,
    suggestion: c.calSuggest(c.getSetting(db, 'calibration', null)),
  };
}

export async function GET(req: NextRequest) {
  const g = powerGuard(req);
  if (g.res) return g.res;
  try {
    return NextResponse.json(snapshot(), { headers: NO_STORE });
  } catch (err) {
    return powerFail(req, err);
  }
}

/**
 * PUT { tariff?: {...}, profile?: { id?, name, idle_w, max_w, extra_w }, applySuggestion?: deviceId }
 * Admin only. Calibration is only ever applied here, on an explicit request.
 */
export async function PUT(req: NextRequest) {
  const g = powerGuard(req, { mutating: true });
  if (g.res) return g.res;
  const t = reqT(req);
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: t('power.err.bad_request') }, { status: 400, headers: NO_STORE });
    }
    const { c, db } = power();
    const bad = (field: string) =>
      NextResponse.json({ error: t('power.err.invalid_field', { field }), field }, { status: 400, headers: NO_STORE });
    const ctx = auditCtx(req);

    if (body.tariff !== undefined) {
      const cur = c.getTariff(db);
      const v = c.validateTariff(body.tariff, cur);
      if (!v.ok) return bad(v.field);
      c.saveTariff(db, v.value);
      logAudit({
        userId: g.user.id, username: g.user.username, action: 'power.tariff.update', category: 'system', ...ctx,
        detail: `preset=${v.value.preset} Rp${v.value.price_per_kwh}/kWh ppj=${v.value.ppj_pct}% tetap=Rp${v.value.fixed_monthly}`,
      });
    }

    if (body.profile !== undefined) {
      const p = body.profile as Record<string, unknown> | null;
      const id = typeof p?.id === 'string' ? p.id : 'local';
      if (!POWER_ID_RE.test(id)) return bad('id');
      const existing = c.getDevice(db, id);
      if (!existing && c.listDevices(db).length >= c.MAX_DEVICES) return bad('id');
      const v = c.validateProfile(p, existing ?? { name: id, idle_w: 15, max_w: 65, extra_w: 0 });
      if (!v.ok) return bad(v.field);
      c.saveDevice(db, id, v.value);
      logAudit({
        userId: g.user.id, username: g.user.username, action: 'power.profile.update', category: 'system', ...ctx,
        detail: `${id}: "${v.value.name}" idle=${v.value.idle_w}W max=${v.value.max_w}W extra=${v.value.extra_w}W`,
      });
    }

    if (body.applySuggestion !== undefined) {
      const id = typeof body.applySuggestion === 'string' ? body.applySuggestion : '';
      const dev = POWER_ID_RE.test(id) ? c.getDevice(db, id) : null;
      const sug = c.calSuggest(c.getSetting(db, 'calibration', null));
      if (!dev || !sug || sug.idle_w === null || sug.max_w === null) return bad('suggestion');
      const v = c.validateProfile({ idle_w: sug.idle_w, max_w: sug.max_w }, dev);
      if (!v.ok) return bad(v.field);
      c.saveDevice(db, id, v.value);
      logAudit({
        userId: g.user.id, username: g.user.username, action: 'power.profile.calibration', category: 'system', ...ctx,
        detail: `${id}: idle=${v.value.idle_w}W max=${v.value.max_w}W (dari ${sug.samples} sampel baterai)`,
      });
    }
    return NextResponse.json(snapshot(), { headers: NO_STORE });
  } catch (err) {
    return powerFail(req, err);
  }
}

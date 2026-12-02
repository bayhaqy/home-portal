'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const core = require('../power-core');
const { createMonitor } = require('../power-monitor');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
// 2026-03-10 00:00 WIB = 2026-03-09 17:00 UTC
const T0 = Date.UTC(2026, 2, 9, 17, 0, 0);
const S = (min, watts, measured = false) => ({ ts: T0 + min * 60000, watts, measured });

test('trapezoid: constant 60 W for 1 h = 0.06 kWh', () => {
  const r = core.integrateSamples([S(0, 60), S(5, 60), S(10, 60)].concat(Array.from({ length: 10 }, (_, i) => S(15 + i * 5, 60))));
  near(r.kwh, 0.06, 1e-9); // 60 min of coverage, no gap (5 min steps are not > 5 min)
});

test('trapezoid: linear ramp averages the endpoints', () => {
  const r = core.integrateSamples([S(0, 10), S(4, 30)]); // avg 20 W for 4 min
  near(r.kwh, (20 * 4) / 60 / 1000);
});

test('gap > 5 min counts no energy and is reported as gap', () => {
  const r = core.integrateSamples([S(0, 100), S(10, 100)]);
  assert.equal(r.kwh, 0);
  assert.equal(r.gapS, 600);
  const ok = core.integrateSamples([S(0, 100), S(5, 100)]);
  near(ok.kwh, (100 * 5) / 60 / 1000);
  assert.equal(ok.gapS, 0);
});

test('segment is split at hour boundaries and day key follows WIB', () => {
  const a = { ts: T0 - 2 * 60000, watts: 60, measured: false };
  const b = { ts: T0 + 2 * 60000, watts: 60, measured: false };
  const pieces = core.integrateSegment(a, b);
  assert.equal(pieces.length, 2);
  near(pieces[0].wh, 2); // 60 W * 2 min
  near(pieces[1].wh, 2);
  assert.equal(core.dayKey(T0 - 1), '2026-03-09');
  assert.equal(core.dayKey(T0), '2026-03-10');
});

test('measured energy only when both ends are measured', () => {
  const m = core.integrateSegment(S(0, 20, true), S(1, 20, true));
  assert.ok(m[0].measuredWh > 0);
  const e = core.integrateSegment(S(0, 20, true), S(1, 20, false));
  assert.equal(e[0].measuredWh, 0);
});

test('estimate and resolveWatts', () => {
  const p = { idle_w: 10, max_w: 50, extra_w: 20 };
  near(core.estimateWatts(p, 0.5, null), 20 + 10 + 20);
  near(core.estimateWatts(p, 2, 15), 20 + 50 + 15); // cpu clamped
  const bat = { present: true, acOnline: false, dischargeW: 18.5, chargeW: null };
  assert.deepEqual(core.resolveWatts({ profile: p, battery: bat, gpuW: 30, cpuUtil: 0.9 }), { watts: 18.5, source: 'battery', measured: true, onBattery: true });
  const ac = { present: true, acOnline: true, dischargeW: null, chargeW: 12 };
  const r = core.resolveWatts({ profile: p, battery: ac, gpuW: 10, cpuUtil: 0 });
  assert.equal(r.source, 'estimate+gpu');
  assert.equal(r.measured, false);
  near(r.watts, 40);
  // on battery but no discharge rate -> estimate, still flagged on battery
  const nr = core.resolveWatts({ profile: p, battery: { present: true, acOnline: false, dischargeW: null, chargeW: null }, gpuW: null, cpuUtil: 0 });
  assert.equal(nr.source, 'estimate');
  assert.equal(nr.onBattery, true);
});

test('parseBattery', () => {
  assert.deepEqual(core.parseBattery('{"n":1,"s":{"PowerOnline":false,"Discharging":true,"Charging":false,"DischargeRate":15250,"ChargeRate":0}}'),
    { present: true, acOnline: false, dischargeW: 15.25, chargeW: null });
  assert.deepEqual(core.parseBattery('﻿{"n":1,"s":{"PowerOnline":true,"Discharging":false,"DischargeRate":0,"ChargeRate":30000}}'),
    { present: true, acOnline: true, dischargeW: null, chargeW: 30 });
  assert.equal(core.parseBattery('{"n":0,"s":null}').present, false); // desktop
  assert.equal(core.parseBattery('garbage').present, false);
  assert.equal(core.parseBattery('{"n":1,"s":{"PowerOnline":false,"DischargeRate":9999999}}').dischargeW, null);
  assert.equal(core.parseBattery(undefined).present, false);
});

test('parseNvidia', () => {
  assert.equal(core.parseNvidia('23.45\n'), 23.45);
  assert.equal(core.parseNvidia('10.00\r\n20.50\r\n'), 30.5);
  assert.equal(core.parseNvidia('[N/A]'), null);
  assert.equal(core.parseNvidia(''), null);
});

test('cpuUtilFromSnapshots', () => {
  const mk = (idle, busy) => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }];
  near(core.cpuUtilFromSnapshots(mk(0, 0), mk(75, 25)), 0.25);
  assert.equal(core.cpuUtilFromSnapshots(null, mk(1, 1)), null);
  assert.equal(core.cpuUtilFromSnapshots(mk(5, 5), mk(5, 5)), null);
});

test('calibration suggests idle/max from a linear relation, only with enough data', () => {
  let cal = null;
  for (let i = 0; i < 20; i++) cal = core.calUpdate(cal, i / 20, 10 + 40 * (i / 20));
  assert.equal(core.calSuggest(cal), null); // < 30 samples
  for (let i = 0; i < 40; i++) cal = core.calUpdate(cal, (i % 20) / 20, 10 + 40 * ((i % 20) / 20));
  const s = core.calSuggest(cal);
  near(s.idle_w, 10, 0.2);
  near(s.max_w, 50, 0.2);
  let flat = null;
  for (let i = 0; i < 60; i++) flat = core.calUpdate(flat, 0.1, 14);
  const f = core.calSuggest(flat);
  assert.equal(f.idle_w, null);
  near(f.mean_w, 14, 0.1);
});

test('tariff math and validation', () => {
  const t = { preset: '1300', price_per_kwh: 1444.7, ppj_pct: 10, fixed_monthly: 5000 };
  near(core.energyCost(10, t), 10 * 1444.7 * 1.1);
  near(core.monthCost(10, t), 10 * 1444.7 * 1.1 + 5000);
  assert.equal(core.monthCost(0, t), 0);
  assert.equal(core.TARIFF_PRESETS.find((p) => p.id === '3500').price, 1699.53);
  assert.equal(core.validateTariff({ price_per_kwh: -1 }, t).ok, false);
  assert.equal(core.validateTariff({ ppj_pct: 101 }, t).field, 'ppj_pct');
  assert.equal(core.validateTariff({ preset: 'bogus' }, t).field, 'preset');
  const v = core.validateTariff({ preset: 'other', price_per_kwh: '1500,5' }, t);
  assert.equal(v.ok, true);
  assert.equal(v.value.price_per_kwh, 1500.5);
  assert.equal(core.validateProfile({ idle_w: 50, max_w: 40 }, { name: 'x', idle_w: 10, max_w: 60, extra_w: 0 }).field, 'max_w');
  assert.equal(core.validateProfile({ name: '' }, { name: 'x', idle_w: 10, max_w: 60, extra_w: 0 }).field, 'name');
});

test('projectMonth', () => {
  const p = core.projectMonth({ mtdKwh: 3, elapsedDays: 10, remainingDays: 20 });
  near(p.projectedKwh, 9);
  assert.equal(p.confidence, 'ok');
  assert.equal(core.projectMonth({ mtdKwh: 1, elapsedDays: 0.5, remainingDays: 30 }).confidence, 'low');
});

function mem() {
  const db = new DatabaseSync(':memory:');
  core.ensureSchema(db);
  return db;
}

test('applySample builds hourly + daily rollups with gaps, summary and timeline', () => {
  const db = mem();
  core.ensureDevice(db, 'local', { name: 'Test PC' }, T0);
  let prev = null;
  // 1 h of 60 W estimate sampled every minute starting at T0 (00:00 WIB)
  for (let m = 0; m <= 60; m++) {
    const s = { ts: T0 + m * 60000, watts: 60, source: 'estimate', measured: false, onBattery: false, cpuUtil: 0.1, gpuW: null };
    core.applySample(db, 'local', s, prev);
    prev = { ts: s.ts, watts: s.watts, measured: false };
  }
  // 20 min gap then 2 measured samples 1 min apart at 20 W
  const g0 = T0 + 80 * 60000;
  for (let m = 0; m < 2; m++) {
    const s = { ts: g0 + m * 60000, watts: 20, source: 'battery', measured: true, onBattery: true, cpuUtil: 0.2, gpuW: null };
    core.applySample(db, 'local', s, prev);
    prev = { ts: s.ts, watts: s.watts, measured: true };
  }
  const day = db.prepare('SELECT * FROM power_daily WHERE device_id = ?').get('local');
  assert.equal(day.day, '2026-03-10');
  near(day.wh, 60 + 20 / 60, 1e-6);
  near(day.measured_wh, 20 / 60, 1e-6);
  near(day.gap_s, 20 * 60, 1e-6);
  assert.equal(day.samples, 63);
  const hours = db.prepare('SELECT COUNT(*) AS n FROM power_hourly').get().n;
  assert.equal(hours, 2);

  const now = g0 + 2 * 60000;
  const tariff = { preset: 'other', price_per_kwh: 1000, ppj_pct: 0, fixed_monthly: 0 };
  core.saveTariff(db, tariff);
  const tl = core.timeline(db, { view: 'day', year: 2026, month: 3, tariff, nowMs: now });
  assert.equal(tl.rows.length, 31);
  const d10 = tl.rows[9];
  near(d10.kwh, (60 + 20 / 60) / 1000, 1e-4);
  assert.equal(d10.cost, Math.round(d10.kwh * 1000));
  assert.equal(tl.rows[10].future, true);
  const months = core.timeline(db, { view: 'month', year: 2026, tariff, nowMs: now });
  assert.equal(months.rows.length, 12);
  near(months.rows[2].kwh, d10.kwh, 1e-4);
  const years = core.timeline(db, { view: 'year', tariff, nowMs: now });
  assert.equal(years.rows[years.rows.length - 1].label, '2026');

  const sm = core.summary(db, { nowMs: now });
  assert.equal(sm.live.measured, true);
  assert.equal(sm.live.on_battery, true);
  assert.equal(sm.live.fresh, true);
  assert.equal(sm.month.key, '2026-03');
  assert.ok(sm.month.projected_kwh > sm.month.kwh);
  assert.equal(sm.devices.length, 1);

  const ser = core.wattSeries(db, { range: '1h', nowMs: now });
  assert.ok(ser.points.length > 0);
  assert.equal(core.wattSeries(db, { range: 'bogus' }), null);

  // retention: raw older than 14 d dropped, daily kept
  core.prune(db, T0 + 20 * 86400000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM power_samples').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM power_daily').get().n, 1);
});

// ---- sampler with injected outputs
function fakeExec(map) {
  return (file, args, opts, cb) => {
    const h = map[file];
    if (!h) { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; return cb(e); }
    if (h instanceof Error) return cb(h);
    cb(null, h);
  };
}
let cpuTick = 0;
function fakeCpus() {
  cpuTick += 1;
  return [{ times: { user: cpuTick * 20, nice: 0, sys: 0, idle: cpuTick * 80, irq: 0 } }];
}

test('sampler: on battery uses the measured discharge rate and feeds calibration', async () => {
  const db = mem();
  let t = T0;
  const m = createMonitor({
    db, now: () => t, cpus: fakeCpus, log: () => {},
    execFile: fakeExec({ 'powershell.exe': '{"n":1,"s":{"PowerOnline":false,"Discharging":true,"DischargeRate":14000,"ChargeRate":0}}' }),
  });
  m.baseline();
  const s1 = await m.sampleOnce();
  assert.equal(s1.source, 'battery');
  assert.equal(s1.watts, 14);
  t += 60000;
  await m.sampleOnce();
  const st = core.getSetting(db, 'status');
  assert.equal(st.sources.battery, true);
  assert.equal(st.sources.nvidia, false);
  assert.equal(core.getSetting(db, 'calibration').n, 2);
  assert.equal(db.prepare('SELECT measured_wh FROM power_daily').get().measured_wh > 0, true);
  // profile untouched by calibration
  assert.equal(core.getDevice(db, 'local').idle_w, 15);
});

test('sampler: on AC with nvidia falls back to the profile estimate plus GPU watts', async () => {
  const db = mem();
  const m = createMonitor({
    db, now: () => T0, cpus: fakeCpus, log: () => {},
    execFile: fakeExec({
      'powershell.exe': '{"n":1,"s":{"PowerOnline":true,"Discharging":false,"DischargeRate":0,"ChargeRate":0}}',
      'nvidia-smi': '12.5\n',
    }),
  });
  m.baseline();
  const s = await m.sampleOnce();
  assert.equal(s.source, 'estimate+gpu');
  assert.equal(s.measured, false);
  near(s.watts, 15 + 50 * 0.2 + 12.5, 1e-6); // defaults idle 15 / max 65, cpu 20 %
});

test('sampler degrades gracefully when PowerShell and nvidia-smi are missing', async () => {
  const db = mem();
  const m = createMonitor({ db, now: () => T0, cpus: fakeCpus, log: () => {}, execFile: fakeExec({}) });
  m.baseline();
  const s = await m.sampleOnce();
  assert.equal(s.source, 'estimate');
  const c = await m.collect();
  assert.equal(c.sources.battery, false);
  assert.equal(c.sources.nvidia, false);
});

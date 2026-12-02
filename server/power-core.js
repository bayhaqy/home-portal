'use strict';
// Electricity usage ("Listrik / Power"): pure math + SQLite helpers shared by the sampler
// (server/power-monitor.js, runs in the server.js process) and the Next.js API (src/lib/power.ts).
// No Windows access here, so everything in this file is unit-testable (server/tests/power.test.js).
//
// Honesty rule: Windows cannot read wall watts. A reading is 'measured' only when it comes from the
// battery discharge rate (the laptop runs on battery, so that IS the system draw). Everything else is a
// profile-based estimate (idle + (max-idle) * cpu), optionally plus the NVIDIA GPU power reading.

const HOUR_MS = 3600000;
const DAY_MS = 86400000;
/** Portal is run in Asia/Jakarta (WIB, UTC+7, no DST); day/month buckets follow it. */
const TZ_OFFSET_MS = 7 * HOUR_MS;
/** A gap longer than this between two samples counts as no usage (sleep/off/portal down). */
const GAP_MAX_MS = 5 * 60 * 1000;
const RETENTION = { rawDays: 14, hourlyDays: 400 };
const MAX_DEVICES = 8;

const TARIFF_PRESETS = [
  { id: '450', label: '450 VA', price: 415 },
  { id: '900', label: '900 VA', price: 1352 },
  { id: '1300', label: '1300 VA', price: 1444.7 },
  { id: '2200', label: '2200 VA', price: 1444.7 },
  { id: '3500', label: '3500-5500 VA', price: 1699.53 },
  { id: 'other', label: 'other', price: null },
];

// ---------------------------------------------------------------- time helpers

function hourStart(ms) {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}
/** 'YYYY-MM-DD' of a timestamp in WIB. */
function dayKey(ms) {
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
}
/** Epoch ms of 00:00 WIB of a 'YYYY-MM-DD' key. */
function dayStartMs(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - TZ_OFFSET_MS;
}
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function pad2(n) {
  return String(n).padStart(2, '0');
}

// ---------------------------------------------------------------- energy integration

/**
 * Trapezoid integration of one segment between two consecutive samples, split at hour boundaries
 * (watts interpolated linearly). A segment longer than gapMaxMs is a gap: no energy, only gap seconds.
 * a, b: { ts (ms), watts, measured (bool) }. Returns [{ hour, wh, measuredWh, coveredS, gapS }].
 */
function integrateSegment(a, b, gapMaxMs = GAP_MAX_MS) {
  const dt = b.ts - a.ts;
  if (!(dt > 0)) return [];
  const gap = dt > gapMaxMs;
  const measured = !gap && !!a.measured && !!b.measured;
  const out = [];
  let t = a.ts;
  while (t < b.ts) {
    const h = hourStart(t);
    const end = Math.min(b.ts, h + HOUR_MS);
    const secs = (end - t) / 1000;
    if (gap) {
      out.push({ hour: h, wh: 0, measuredWh: 0, coveredS: 0, gapS: secs });
    } else {
      const wa = a.watts + (b.watts - a.watts) * ((t - a.ts) / dt);
      const wb = a.watts + (b.watts - a.watts) * ((end - a.ts) / dt);
      const wh = (((wa + wb) / 2) * (end - t)) / HOUR_MS;
      out.push({ hour: h, wh, measuredWh: measured ? wh : 0, coveredS: secs, gapS: 0 });
    }
    t = end;
  }
  return out;
}

/** kWh of a plain list of samples (helper for tests and ad-hoc checks). */
function integrateSamples(samples, gapMaxMs = GAP_MAX_MS) {
  let wh = 0, measuredWh = 0, gapS = 0, coveredS = 0;
  for (let i = 1; i < samples.length; i++) {
    for (const p of integrateSegment(samples[i - 1], samples[i], gapMaxMs)) {
      wh += p.wh; measuredWh += p.measuredWh; gapS += p.gapS; coveredS += p.coveredS;
    }
  }
  return { kwh: wh / 1000, measuredKwh: measuredWh / 1000, gapS, coveredS };
}

// ---------------------------------------------------------------- watts model

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
function round(v, d) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

/** Profile estimate: extra + idle + (max-idle)*cpu (+ measured GPU watts). */
function estimateWatts(profile, cpuUtil, gpuW) {
  const idle = Number(profile.idle_w) || 0;
  const max = Math.max(idle, Number(profile.max_w) || 0);
  const extra = Number(profile.extra_w) || 0;
  const cpu = clamp(Number.isFinite(cpuUtil) ? cpuUtil : 0, 0, 1);
  return extra + idle + (max - idle) * cpu + (Number.isFinite(gpuW) && gpuW > 0 ? gpuW : 0);
}

/**
 * Decide the system watts of one sample.
 * battery: result of parseBattery(); gpuW: number|null; cpuUtil: 0..1.
 * -> { watts, source: 'battery' | 'estimate+gpu' | 'estimate', measured: bool, onBattery: bool }
 */
function resolveWatts({ profile, battery, gpuW, cpuUtil }) {
  const onBattery = !!(battery && battery.present && battery.acOnline === false);
  if (onBattery && battery.dischargeW != null) {
    return { watts: battery.dischargeW, source: 'battery', measured: true, onBattery };
  }
  const hasGpu = Number.isFinite(gpuW) && gpuW > 0;
  return {
    watts: estimateWatts(profile, cpuUtil, hasGpu ? gpuW : null),
    source: hasGpu ? 'estimate+gpu' : 'estimate',
    measured: false,
    onBattery,
  };
}

// ---------------------------------------------------------------- parsing (inject fake outputs in tests)

/** CPU utilisation 0..1 between two os.cpus() snapshots; null when there is no usable delta. */
function cpuUtilFromSnapshots(prev, cur) {
  if (!Array.isArray(prev) || !Array.isArray(cur) || prev.length === 0 || prev.length !== cur.length) return null;
  let idle = 0, total = 0;
  for (let i = 0; i < cur.length; i++) {
    const p = prev[i].times, c = cur[i].times;
    const ti = (c.idle - p.idle);
    const tt = (c.user - p.user) + (c.nice - p.nice) + (c.sys - p.sys) + (c.irq - p.irq) + ti;
    if (tt < 0 || ti < 0) return null;
    idle += ti; total += tt;
  }
  if (total <= 0) return null;
  return clamp(1 - idle / total, 0, 1);
}

/**
 * Output of the PowerShell/CIM probe: JSON { n: <Win32_Battery count>, s: <BatteryStatus row|null> }.
 * Rates are mW; implausible values (<=0 or >300 W) are ignored.
 */
function parseBattery(text) {
  const empty = { present: false, acOnline: null, dischargeW: null, chargeW: null };
  if (typeof text !== 'string') return empty;
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j < i) return empty;
  let o;
  try { o = JSON.parse(text.slice(i, j + 1)); } catch { return empty; }
  if (!o || typeof o !== 'object') return empty;
  const s = o.s && typeof o.s === 'object' ? o.s : null;
  const present = Number(o.n) > 0 || !!s;
  if (!present) return empty;
  const w = (mw) => {
    const v = Math.abs(Number(mw));
    return Number.isFinite(v) && v > 0 && v <= 300000 ? round(v / 1000, 2) : null;
  };
  let acOnline = null;
  if (s && typeof s.PowerOnline === 'boolean') acOnline = s.PowerOnline;
  else if (s && typeof s.Discharging === 'boolean' && s.Discharging) acOnline = false;
  return {
    present: true,
    acOnline,
    dischargeW: s ? w(s.DischargeRate) : null,
    chargeW: s ? w(s.ChargeRate) : null,
  };
}

/** nvidia-smi `power.draw` csv (one line per GPU, W). Sum of valid GPUs, null if none ("[N/A]" etc.). */
function parseNvidia(text) {
  if (typeof text !== 'string') return null;
  let sum = 0, n = 0;
  for (const line of text.split(/\r?\n/)) {
    const v = Number(line.trim());
    if (line.trim() !== '' && Number.isFinite(v) && v >= 0 && v < 2000) { sum += v; n++; }
  }
  return n > 0 ? round(sum, 2) : null;
}

// ---------------------------------------------------------------- calibration (suggestion only)

function calUpdate(cal, x, y) {
  const c = cal && typeof cal === 'object'
    ? { n: Number(cal.n) || 0, sx: Number(cal.sx) || 0, sy: Number(cal.sy) || 0, sxx: Number(cal.sxx) || 0, sxy: Number(cal.sxy) || 0, minX: Number.isFinite(cal.minX) ? cal.minX : 1, maxX: Number.isFinite(cal.maxX) ? cal.maxX : 0 }
    : { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0, minX: 1, maxX: 0 };
  c.n += 1; c.sx += x; c.sy += y; c.sxx += x * x; c.sxy += x * y;
  c.minX = Math.min(c.minX, x); c.maxX = Math.max(c.maxX, x);
  if (c.n > 5000) { c.n /= 2; c.sx /= 2; c.sy /= 2; c.sxx /= 2; c.sxy /= 2; } // slowly forget old data
  return c;
}

/** Least squares watts = idle + (max-idle)*cpu over battery-measured samples. Never applied automatically. */
function calSuggest(cal) {
  if (!cal || !(cal.n >= 30)) return null;
  const n = cal.n;
  const mx = cal.sx / n, my = cal.sy / n;
  const vx = cal.sxx / n - mx * mx;
  const base = { samples: Math.round(n), mean_w: round(my, 1), idle_w: null, max_w: null, cpu_min: round(cal.minX, 2), cpu_max: round(cal.maxX, 2), confidence: 'low' };
  if (!(vx >= 0.0025)) return base; // CPU barely varied: a slope would be noise
  const b = (cal.sxy / n - mx * my) / vx;
  const a = my - b * mx;
  const idle = a, max = a + b;
  if (!(idle > 0.5 && max > idle && max < 1000)) return base;
  return { ...base, idle_w: round(idle, 1), max_w: round(max, 1), confidence: cal.maxX - cal.minX >= 0.4 && n >= 200 ? 'good' : 'low' };
}

// ---------------------------------------------------------------- tariff math

function toNum(v) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v.replace(',', '.'));
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function defaultTariff() {
  return { preset: '1300', price_per_kwh: 1444.7, ppj_pct: 0, fixed_monthly: 0 };
}

/** Validate user input against the current tariff. -> { ok: true, value } | { ok: false, field } */
function validateTariff(input, current) {
  const cur = current || defaultTariff();
  const inp = input && typeof input === 'object' ? input : {};
  const preset = inp.preset === undefined ? cur.preset : String(inp.preset);
  if (!TARIFF_PRESETS.some((p) => p.id === preset)) return { ok: false, field: 'preset' };
  const price = toNum(inp.price_per_kwh === undefined ? cur.price_per_kwh : inp.price_per_kwh);
  if (price === null || price < 0 || price > 100000) return { ok: false, field: 'price_per_kwh' };
  const ppj = toNum(inp.ppj_pct === undefined ? cur.ppj_pct : inp.ppj_pct);
  if (ppj === null || ppj < 0 || ppj > 100) return { ok: false, field: 'ppj_pct' };
  const fixed = toNum(inp.fixed_monthly === undefined ? cur.fixed_monthly : inp.fixed_monthly);
  if (fixed === null || fixed < 0 || fixed > 100000000) return { ok: false, field: 'fixed_monthly' };
  return { ok: true, value: { preset, price_per_kwh: round(price, 2), ppj_pct: round(ppj, 2), fixed_monthly: Math.round(fixed) } };
}

/** Energy charge incl. PPJ percent (no fixed charge). */
function energyCost(kwh, t) {
  return kwh * t.price_per_kwh * (1 + (t.ppj_pct || 0) / 100);
}
/** Cost of a month with this consumption: energy + the fixed monthly charge (only if the month has usage). */
function monthCost(kwh, t) {
  return energyCost(kwh, t) + (kwh > 0 ? t.fixed_monthly || 0 : 0);
}
/** Linear projection of a month: usage so far scaled by the elapsed fraction. */
function projectMonth({ mtdKwh, elapsedDays, remainingDays }) {
  if (!(elapsedDays > 0)) return { projectedKwh: mtdKwh, confidence: 'low' };
  const perDay = mtdKwh / elapsedDays;
  return { projectedKwh: mtdKwh + perDay * Math.max(0, remainingDays), confidence: elapsedDays >= 2 ? 'ok' : 'low' };
}

// ---------------------------------------------------------------- validation of the device profile

function validateProfile(input, current) {
  const inp = input && typeof input === 'object' ? input : {};
  const cur = current || { name: 'PC', idle_w: 15, max_w: 65, extra_w: 0 };
  const name = typeof inp.name === 'string' ? inp.name.trim() : cur.name;
  if (name.length < 1 || name.length > 40 || /[\u0000-\u001f]/.test(name)) return { ok: false, field: 'name' };
  const idle = toNum(inp.idle_w === undefined ? cur.idle_w : inp.idle_w);
  if (idle === null || idle < 0 || idle > 2000) return { ok: false, field: 'idle_w' };
  const max = toNum(inp.max_w === undefined ? cur.max_w : inp.max_w);
  if (max === null || max < idle || max > 3000) return { ok: false, field: 'max_w' };
  const extra = toNum(inp.extra_w === undefined ? cur.extra_w : inp.extra_w);
  if (extra === null || extra < 0 || extra > 2000) return { ok: false, field: 'extra_w' };
  return { ok: true, value: { name, idle_w: round(idle, 1), max_w: round(max, 1), extra_w: round(extra, 1) } };
}

// ---------------------------------------------------------------- SQLite

const SCHEMA = `
CREATE TABLE IF NOT EXISTS power_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  idle_w REAL NOT NULL DEFAULT 15,
  max_w REAL NOT NULL DEFAULT 65,
  extra_w REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS power_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS power_samples (
  ts INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  watts REAL NOT NULL,
  source TEXT NOT NULL,
  on_battery INTEGER NOT NULL DEFAULT 0,
  cpu_util REAL,
  gpu_w REAL,
  PRIMARY KEY (device_id, ts)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_power_samples_ts ON power_samples(ts);
CREATE TABLE IF NOT EXISTS power_hourly (
  device_id TEXT NOT NULL,
  hour_ts INTEGER NOT NULL,
  wh REAL NOT NULL DEFAULT 0,
  measured_wh REAL NOT NULL DEFAULT 0,
  covered_s REAL NOT NULL DEFAULT 0,
  gap_s REAL NOT NULL DEFAULT 0,
  samples INTEGER NOT NULL DEFAULT 0,
  max_w REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, hour_ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS power_daily (
  device_id TEXT NOT NULL,
  day TEXT NOT NULL,
  wh REAL NOT NULL DEFAULT 0,
  measured_wh REAL NOT NULL DEFAULT 0,
  covered_s REAL NOT NULL DEFAULT 0,
  gap_s REAL NOT NULL DEFAULT 0,
  samples INTEGER NOT NULL DEFAULT 0,
  max_w REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, day)
) WITHOUT ROWID;
`;

const schemaDone = new WeakSet();
function ensureSchema(db) {
  if (schemaDone.has(db)) return;
  db.exec(SCHEMA);
  schemaDone.add(db);
}

function getSetting(db, key, fallback = null) {
  const r = db.prepare('SELECT value FROM power_settings WHERE key = ?').get(key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
function setSetting(db, key, value) {
  db.prepare('INSERT INTO power_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

function listDevices(db) {
  return db.prepare('SELECT id, name, idle_w, max_w, extra_w FROM power_devices ORDER BY created_at, id').all();
}
function getDevice(db, id) {
  return db.prepare('SELECT id, name, idle_w, max_w, extra_w FROM power_devices WHERE id = ?').get(id) || null;
}
/** Insert a device with defaults when missing (never overwrites a user's profile). */
function ensureDevice(db, id, defaults, nowMs = Date.now()) {
  const d = { name: 'PC', idle_w: 15, max_w: 65, extra_w: 0, ...(defaults || {}) };
  db.prepare('INSERT OR IGNORE INTO power_devices(id, name, idle_w, max_w, extra_w, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(id, d.name, d.idle_w, d.max_w, d.extra_w, nowMs);
  return getDevice(db, id);
}
function saveDevice(db, id, p, nowMs = Date.now()) {
  ensureDevice(db, id, p, nowMs);
  db.prepare('UPDATE power_devices SET name = ?, idle_w = ?, max_w = ?, extra_w = ? WHERE id = ?').run(p.name, p.idle_w, p.max_w, p.extra_w, id);
  return getDevice(db, id);
}

function getTariff(db) {
  const t = getSetting(db, 'tariff', null);
  const v = validateTariff(t || {}, defaultTariff());
  return v.ok ? v.value : defaultTariff();
}
function saveTariff(db, t) {
  setSetting(db, 'tariff', t);
}

/** Last raw sample of a device (to continue integration after a restart). */
function lastSample(db, deviceId) {
  const r = db.prepare('SELECT ts, watts, source FROM power_samples WHERE device_id = ? ORDER BY ts DESC LIMIT 1').get(deviceId);
  return r ? { ts: r.ts, watts: r.watts, measured: r.source === 'battery' } : null;
}

const UPSERT_HOURLY = `INSERT INTO power_hourly(device_id, hour_ts, wh, measured_wh, covered_s, gap_s, samples, max_w)
  VALUES(?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(device_id, hour_ts) DO UPDATE SET wh = wh + excluded.wh, measured_wh = measured_wh + excluded.measured_wh,
    covered_s = covered_s + excluded.covered_s, gap_s = gap_s + excluded.gap_s, samples = samples + excluded.samples,
    max_w = MAX(max_w, excluded.max_w)`;
const UPSERT_DAILY = `INSERT INTO power_daily(device_id, day, wh, measured_wh, covered_s, gap_s, samples, max_w)
  VALUES(?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(device_id, day) DO UPDATE SET wh = wh + excluded.wh, measured_wh = measured_wh + excluded.measured_wh,
    covered_s = covered_s + excluded.covered_s, gap_s = gap_s + excluded.gap_s, samples = samples + excluded.samples,
    max_w = MAX(max_w, excluded.max_w)`;

/**
 * Store one sample and roll its energy into hourly + daily buckets (incremental, so the daily table
 * survives raw/hourly retention). prev = previous sample of the device ({ts, watts, measured}) or null.
 * sample = { ts, watts, source, measured, onBattery, cpuUtil, gpuW }.
 */
function applySample(db, deviceId, sample, prev) {
  ensureSchema(db);
  const pieces = prev && sample.ts > prev.ts ? integrateSegment(prev, sample) : [];
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT OR REPLACE INTO power_samples(ts, device_id, watts, source, on_battery, cpu_util, gpu_w) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(sample.ts, deviceId, sample.watts, sample.source, sample.onBattery ? 1 : 0, sample.cpuUtil ?? null, sample.gpuW ?? null);
    const hourly = new Map();
    const daily = new Map();
    const acc = (m, key, p) => {
      const r = m.get(key) || { wh: 0, mwh: 0, cs: 0, gs: 0, n: 0, mx: 0 };
      r.wh += p.wh; r.mwh += p.measuredWh; r.cs += p.coveredS; r.gs += p.gapS;
      m.set(key, r);
      return r;
    };
    for (const p of pieces) {
      acc(hourly, p.hour, p);
      acc(daily, dayKey(p.hour), p);
    }
    // the sample itself counts once, in the hour/day it lands in
    const sh = acc(hourly, hourStart(sample.ts), { wh: 0, measuredWh: 0, coveredS: 0, gapS: 0 });
    sh.n += 1; sh.mx = Math.max(sh.mx, sample.watts);
    const sd = acc(daily, dayKey(sample.ts), { wh: 0, measuredWh: 0, coveredS: 0, gapS: 0 });
    sd.n += 1; sd.mx = Math.max(sd.mx, sample.watts);
    const uh = db.prepare(UPSERT_HOURLY);
    for (const [h, r] of hourly) uh.run(deviceId, h, r.wh, r.mwh, r.cs, r.gs, r.n, r.mx);
    const ud = db.prepare(UPSERT_DAILY);
    for (const [d, r] of daily) ud.run(deviceId, d, r.wh, r.mwh, r.cs, r.gs, r.n, r.mx);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

/** Retention: raw 14 d, hourly 400 d, daily forever. */
function prune(db, nowMs = Date.now()) {
  ensureSchema(db);
  db.prepare('DELETE FROM power_samples WHERE ts < ?').run(nowMs - RETENTION.rawDays * DAY_MS);
  db.prepare('DELETE FROM power_hourly WHERE hour_ts < ?').run(nowMs - RETENTION.hourlyDays * DAY_MS);
}

// ---------------------------------------------------------------- queries for the API

const RANGES = {
  '1h': { spanMs: HOUR_MS, bucketMs: 60 * 1000 },
  '24h': { spanMs: DAY_MS, bucketMs: 5 * 60 * 1000 },
  '7d': { spanMs: 7 * DAY_MS, bucketMs: 30 * 60 * 1000 },
};

function deviceClause(device) {
  return device && device !== 'all' ? { sql: ' AND device_id = ?', args: [device] } : { sql: '', args: [] };
}

/** Watts over time as buckets; empty buckets are simply missing (the client draws them as gaps). */
function wattSeries(db, { range, device, nowMs = Date.now() }) {
  ensureSchema(db);
  const cfg = RANGES[range];
  if (!cfg) return null;
  const from = nowMs - cfg.spanMs;
  const dc = deviceClause(device);
  const rows = db.prepare(
    `SELECT device_id, CAST(ts / ? AS INTEGER) AS b, AVG(watts) AS w, MAX(watts) AS mx, AVG(CASE WHEN source = 'battery' THEN 1.0 ELSE 0.0 END) AS m
       FROM power_samples WHERE ts >= ? AND ts <= ?${dc.sql} GROUP BY device_id, b ORDER BY b`,
  ).all(cfg.bucketMs, from, nowMs, ...dc.args);
  const byBucket = new Map();
  for (const r of rows) {
    const cur = byBucket.get(r.b) || { w: 0, mx: 0, m: 0, n: 0 };
    cur.w += r.w; cur.mx += r.mx; cur.m += r.m; cur.n += 1;
    byBucket.set(r.b, cur);
  }
  const points = [...byBucket.entries()].sort((x, y) => x[0] - y[0]).map(([b, v]) => ({
    t: b * cfg.bucketMs, w: round(v.w, 2), max: round(v.mx, 2), measured: v.m / v.n >= 0.5,
  }));
  return { range, from, to: nowMs, bucketMs: cfg.bucketMs, points };
}

function sumDaily(rows) {
  const r = { wh: 0, mwh: 0, cs: 0, gs: 0, mx: 0 };
  for (const x of rows) { r.wh += x.wh; r.mwh += x.mwh; r.cs += x.cs; r.gs += x.gs; r.mx = Math.max(r.mx, x.mx); }
  return r;
}

function usageRow(key, label, r, tariff, extra) {
  const kwh = r.wh / 1000;
  return {
    key, label, kwh: round(kwh, 4), measured_kwh: round(r.mwh / 1000, 4), gap_h: round(r.gs / 3600, 2),
    covered_h: round(r.cs / 3600, 2), max_w: round(r.mx, 1), cost: Math.round(extra && extra.fixed ? monthCost(kwh, tariff) : energyCost(kwh, tariff)),
  };
}

/**
 * Timeline of kWh and Rp. view: 'day' (days of year-month), 'month' (months of year), 'year' (all years).
 * Day cost = energy only; month/year cost includes the fixed monthly charge for each month with usage.
 */
function timeline(db, { view, year, month, device, tariff, nowMs = Date.now() }) {
  ensureSchema(db);
  const dc = deviceClause(device);
  const t = tariff || getTariff(db);
  const nowKey = dayKey(nowMs);
  const sel = `SELECT day, SUM(wh) AS wh, SUM(measured_wh) AS mwh, SUM(covered_s) AS cs, SUM(gap_s) AS gs, MAX(max_w) AS mx
       FROM power_daily WHERE day >= ? AND day <= ?${dc.sql} GROUP BY day ORDER BY day`;
  if (view === 'day') {
    const n = daysInMonth(year, month);
    const first = `${year}-${pad2(month)}-01`, last = `${year}-${pad2(month)}-${pad2(n)}`;
    const map = new Map(db.prepare(sel).all(first, last, ...dc.args).map((r) => [r.day, r]));
    const rows = [];
    for (let d = 1; d <= n; d++) {
      const key = `${year}-${pad2(month)}-${pad2(d)}`;
      const r = map.get(key) || { wh: 0, mwh: 0, cs: 0, gs: 0, mx: 0 };
      rows.push({ ...usageRow(key, String(d), r, t), future: key > nowKey, has_data: map.has(key) });
    }
    return { view, year, month, rows };
  }
  if (view === 'month') {
    const all = db.prepare(sel).all(`${year}-01-01`, `${year}-12-31`, ...dc.args);
    const rows = [];
    for (let m = 1; m <= 12; m++) {
      const pre = `${year}-${pad2(m)}`;
      const r = sumDaily(all.filter((x) => x.day.startsWith(pre)));
      rows.push({ ...usageRow(pre, String(m), r, t, { fixed: true }), future: pre > nowKey.slice(0, 7), has_data: r.wh > 0 || r.gs > 0 });
    }
    return { view, year, rows };
  }
  // year
  const all = db.prepare(sel).all('0000-01-01', '9999-12-31', ...dc.args);
  const curYear = Number(nowKey.slice(0, 4));
  const firstYear = all.length ? Math.min(Number(all[0].day.slice(0, 4)), curYear) : curYear;
  const rows = [];
  for (let y = firstYear; y <= curYear; y++) {
    const ofYear = all.filter((x) => x.day.startsWith(`${y}-`));
    const r = sumDaily(ofYear);
    const kwh = r.wh / 1000;
    let cost = energyCost(kwh, t);
    const months = new Map();
    for (const x of ofYear) months.set(x.day.slice(0, 7), (months.get(x.day.slice(0, 7)) || 0) + x.wh);
    for (const wh of months.values()) if (wh > 0) cost += t.fixed_monthly || 0;
    rows.push({ ...usageRow(String(y), String(y), r, t), cost: Math.round(cost), future: false, has_data: ofYear.length > 0 });
  }
  return { view, rows };
}

/** Month-to-date, projection, today, per-device split and latest reading for the page header cards. */
function summary(db, { device, nowMs = Date.now() }) {
  ensureSchema(db);
  const tariff = getTariff(db);
  const dc = deviceClause(device);
  const todayKey = dayKey(nowMs);
  const ym = todayKey.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const monthStart = dayStartMs(`${ym}-01`);
  const monthEnd = monthStart + daysInMonth(y, m) * DAY_MS;
  const monthRows = db.prepare(
    `SELECT device_id, day, SUM(wh) AS wh, SUM(measured_wh) AS mwh, SUM(covered_s) AS cs, SUM(gap_s) AS gs, MAX(max_w) AS mx
       FROM power_daily WHERE day >= ? AND day <= ?${dc.sql} GROUP BY device_id, day ORDER BY day`,
  ).all(`${ym}-01`, `${ym}-31`, ...dc.args);
  const mtd = sumDaily(monthRows);
  const today = sumDaily(monthRows.filter((r) => r.day === todayKey));
  const mtdKwh = mtd.wh / 1000;
  const firstDay = monthRows.length ? monthRows[0].day : null;
  const from = firstDay ? Math.max(monthStart, dayStartMs(firstDay)) : monthStart;
  const proj = projectMonth({ mtdKwh, elapsedDays: (nowMs - from) / DAY_MS, remainingDays: (monthEnd - nowMs) / DAY_MS });
  const projectedKwh = round(proj.projectedKwh, 4);
  const devices = listDevices(db);
  const perDevice = devices.map((d) => {
    const r = sumDaily(monthRows.filter((x) => x.device_id === d.id));
    return { id: d.id, name: d.name, kwh: round(r.wh / 1000, 4), cost: Math.round(energyCost(r.wh / 1000, tariff)) };
  });
  const lastRow = db.prepare(
    `SELECT device_id, ts, watts, source, on_battery, cpu_util, gpu_w FROM power_samples WHERE 1 = 1${dc.sql} ORDER BY ts DESC LIMIT 1`,
  ).get(...dc.args);
  const fresh = lastRow && nowMs - lastRow.ts <= GAP_MAX_MS;
  return {
    now: nowMs,
    tariff,
    live: lastRow
      ? { ts: lastRow.ts, fresh: !!fresh, watts: round(lastRow.watts, 2), measured: lastRow.source === 'battery', source: lastRow.source, on_battery: !!lastRow.on_battery, cpu_util: lastRow.cpu_util, gpu_w: lastRow.gpu_w }
      : null,
    today: { kwh: round(today.wh / 1000, 4), measured_kwh: round(today.mwh / 1000, 4), cost: Math.round(energyCost(today.wh / 1000, tariff)) },
    month: {
      key: ym,
      kwh: round(mtdKwh, 4),
      measured_kwh: round(mtd.mwh / 1000, 4),
      energy_cost: Math.round(energyCost(mtdKwh, tariff)),
      fixed: mtdKwh > 0 ? tariff.fixed_monthly : 0,
      cost: Math.round(monthCost(mtdKwh, tariff)),
      projected_kwh: projectedKwh,
      projected_cost: Math.round(monthCost(projectedKwh, tariff)),
      confidence: proj.confidence,
      gap_h: round(mtd.gs / 3600, 2),
      day_of_month: Number(todayKey.slice(8)),
      days_in_month: daysInMonth(y, m),
    },
    devices: perDevice,
    status: getSetting(db, 'status', null),
  };
}

module.exports = {
  HOUR_MS, DAY_MS, TZ_OFFSET_MS, GAP_MAX_MS, RETENTION, MAX_DEVICES, TARIFF_PRESETS, RANGES,
  hourStart, dayKey, dayStartMs, daysInMonth,
  integrateSegment, integrateSamples, estimateWatts, resolveWatts,
  cpuUtilFromSnapshots, parseBattery, parseNvidia,
  calUpdate, calSuggest,
  defaultTariff, validateTariff, validateProfile, energyCost, monthCost, projectMonth,
  ensureSchema, getSetting, setSetting, listDevices, getDevice, ensureDevice, saveDevice,
  getTariff, saveTariff, lastSample, applySample, prune, wattSeries, timeline, summary,
};

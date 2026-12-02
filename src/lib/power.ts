// Server-only helpers for /power and /api/power/*. The maths + SQL live in server/power-core.js
// (shared with the sampler in the server.js process, unit-tested in server/tests/power.test.js).
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDb } from './db';

export interface PowerProfile {
  id: string;
  name: string;
  idle_w: number;
  max_w: number;
  extra_w: number;
}
export interface PowerTariff {
  preset: string;
  price_per_kwh: number;
  ppj_pct: number;
  fixed_monthly: number;
}
export interface TariffPreset {
  id: string;
  label: string;
  price: number | null;
}
export interface PowerSuggestion {
  samples: number;
  mean_w: number;
  idle_w: number | null;
  max_w: number | null;
  cpu_min: number;
  cpu_max: number;
  confidence: 'low' | 'good';
}
export interface PowerSummary {
  now: number;
  tariff: PowerTariff;
  live: {
    ts: number;
    fresh: boolean;
    watts: number;
    measured: boolean;
    source: string;
    on_battery: boolean;
    cpu_util: number | null;
    gpu_w: number | null;
  } | null;
  today: { kwh: number; measured_kwh: number; cost: number };
  month: {
    key: string;
    kwh: number;
    measured_kwh: number;
    energy_cost: number;
    fixed: number;
    cost: number;
    projected_kwh: number;
    projected_cost: number;
    confidence: 'ok' | 'low';
    gap_h: number;
    day_of_month: number;
    days_in_month: number;
  };
  devices: { id: string; name: string; kwh: number; cost: number }[];
  status: { ts: number; sources: { battery: boolean; nvidia: boolean; cpu: boolean }; source: string; interval_s: number } | null;
}
export interface WattSeries {
  range: string;
  from: number;
  to: number;
  bucketMs: number;
  points: { t: number; w: number; max: number; measured: boolean }[];
}
export interface TimelineRow {
  key: string;
  label: string;
  kwh: number;
  measured_kwh: number;
  gap_h: number;
  covered_h: number;
  max_w: number;
  cost: number;
  future: boolean;
  has_data: boolean;
}
export interface Timeline {
  view: 'day' | 'month' | 'year';
  year?: number;
  month?: number;
  rows: TimelineRow[];
}
type Ok<T> = { ok: true; value: T };
type Bad = { ok: false; field: string };

interface Core {
  TARIFF_PRESETS: TariffPreset[];
  MAX_DEVICES: number;
  ensureSchema(db: unknown): void;
  listDevices(db: unknown): PowerProfile[];
  getDevice(db: unknown, id: string): PowerProfile | null;
  saveDevice(db: unknown, id: string, p: Omit<PowerProfile, 'id'>): PowerProfile;
  getTariff(db: unknown): PowerTariff;
  saveTariff(db: unknown, t: PowerTariff): void;
  getSetting(db: unknown, key: string, fallback?: unknown): unknown;
  calSuggest(cal: unknown): PowerSuggestion | null;
  validateTariff(input: unknown, current: PowerTariff): Ok<PowerTariff> | Bad;
  validateProfile(input: unknown, current: Omit<PowerProfile, 'id'>): Ok<Omit<PowerProfile, 'id'>> | Bad;
  summary(db: unknown, o: { device?: string }): PowerSummary;
  wattSeries(db: unknown, o: { range: string; device?: string }): WattSeries | null;
  timeline(db: unknown, o: { view: string; year?: number; month?: number; device?: string }): Timeline;
}

let core: Core | null = null;
function loadCore(): Core {
  if (core) return core;
  const root = process.cwd();
  const req = createRequire(path.join(root, 'package.json'));
  core = req(path.join(root, 'server', 'power-core.js')) as Core;
  return core;
}

/** Core bound to the shared DB with the (idempotent) schema created. */
export function power() {
  const c = loadCore();
  const db = getDb();
  c.ensureSchema(db);
  return { c, db };
}

export const POWER_ID_RE = /^[a-z0-9_-]{1,32}$/;

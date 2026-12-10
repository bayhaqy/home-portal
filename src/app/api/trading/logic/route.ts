import { NextResponse, type NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { guard } from '@/lib/security';
import { featureOn } from '@/lib/features';
import { STATE_DIR, loadTradingData } from '@/lib/trading';
import { flattenConfig, groupRows, changedKeys, type ConfigRow } from '@/lib/trading/config-view';

export const dynamic = 'force-dynamic';

const STATE_FILES = ['heartbeat.json', 'open_positions.json', 'account_snapshot.json', 'daily_strategy.json', 'equity_history.json', 'trade_ledger.json', 'analysis_notes.json'];

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function fileInfo(name: string) {
  try {
    const st = fs.statSync(path.join(STATE_DIR, name));
    return { name, exists: true, updatedAtMs: st.mtimeMs };
  } catch {
    return { name, exists: false, updatedAtMs: null };
  }
}

function hashShort(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
}

interface HistoryEntry { wib: string | null; hashShort: string | null; changedKeys: string[] }

function readHistory(): HistoryEntry[] {
  const file = path.join(STATE_DIR, 'config-history.jsonl');
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const entries: Record<string, unknown>[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { const v = JSON.parse(t); if (v && typeof v === 'object') entries.push(v); } catch { /* skip bad line */ }
  }
  return entries.slice(-20).map((e, i, arr) => {
    const wib = typeof e.wib === 'string' ? e.wib : typeof e.ts === 'string' ? e.ts : typeof e.time === 'string' ? e.time : null;
    const hash = typeof e.hash === 'string' ? e.hash.slice(0, 12) : e.config ? hashShort(JSON.stringify(e.config)) : null;
    let changed: string[] = [];
    if (Array.isArray(e.changed_keys)) changed = e.changed_keys.map(String);
    else if (Array.isArray(e.changed)) changed = e.changed.map(String);
    else if (e.config && i > 0 && arr[i - 1].config) changed = changedKeys(arr[i - 1].config, e.config);
    return { wib, hashShort: hash, changedKeys: changed.slice(0, 24) };
  }).reverse();
}

function setupRows(setup: unknown): ConfigRow[] {
  return flattenConfig(setup).slice(0, 14);
}

/**
 * Bot configuration viewer data: the JSON config the bot publishes in
 * TRADING_DIR (effective-config.json, else config.json), its change
 * history, the daily plan, and state-file freshness. Values are shown
 * as-is with generic labels; no strategy rules are encoded here.
 */
export async function GET(req: NextRequest) {
  const g = guard(req, { perm: 'trading' });
  if (g.res) return g.res;
  if (!featureOn('trading')) return NextResponse.json({ error: 'Trading module is disabled' }, { status: 404 });

  let configName: string | null = null;
  let configText: string | null = null;
  for (const name of ['effective-config.json', 'config.json']) {
    try { configText = fs.readFileSync(path.join(STATE_DIR, name), 'utf8'); configName = name; break; } catch { /* try next */ }
  }
  let config: unknown = null;
  if (configText) { try { config = JSON.parse(configText); } catch { config = null; } }
  const groups = config ? groupRows(flattenConfig(config)) : [];

  const data = await loadTradingData();
  const ds = data.strategy as unknown as Record<string, unknown> | null;
  const plan = ds ? {
    date: typeof ds.date === 'string' ? ds.date : null,
    regime: typeof ds.market_regime === 'string' ? ds.market_regime.slice(0, 40) : null,
    setups: Array.isArray(ds.setups) ? ds.setups.slice(0, 12).map((s) => ({
      symbol: typeof (s as Record<string, unknown>)?.symbol === 'string' ? String((s as Record<string, unknown>).symbol) : '-',
      rows: setupRows(s),
    })) : [],
  } : null;

  const files = [...STATE_FILES, ...(configName ? [configName] : ['effective-config.json'])].map(fileInfo);
  const hb = files.find((f) => f.name === 'heartbeat.json');

  return NextResponse.json({
    available: config != null,
    file: configName ? { name: configName, updatedAtMs: fileInfo(configName).updatedAtMs, hashShort: configText ? hashShort(configText) : null } : null,
    groups,
    history: readHistory(),
    plan,
    files,
    heartbeatAgeMs: hb?.updatedAtMs ? Date.now() - hb.updatedAtMs : null,
  });
}

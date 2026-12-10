/**
 * Generic helpers for displaying a bot configuration file.
 *
 * The Logic page shows whatever JSON configuration the user's bot
 * publishes in TRADING_DIR (effective-config.json or config.json). These
 * helpers only flatten and label the values; they deliberately carry no
 * curated descriptions of any particular strategy or rule set.
 */

export interface ConfigRow {
  key: string;
  label: string;
  value: string;
  kind: 'boolean' | 'number' | 'text' | 'list';
}

export interface ConfigGroup {
  name: string;
  rows: ConfigRow[];
}

/** Turn a config key like "max_risk_per_trade_pct" into "Max risk per trade pct". */
export function prettifyKey(key: string): string {
  const leaf = key.split('.').pop() ?? key;
  const words = leaf.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : leaf;
}

function fmtValue(v: unknown): { value: string; kind: ConfigRow['kind'] } {
  if (typeof v === 'boolean') return { value: v ? 'true' : 'false', kind: 'boolean' };
  if (typeof v === 'number') return { value: String(v), kind: 'number' };
  if (Array.isArray(v)) {
    const items = v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x)));
    return { value: items.join(', '), kind: 'list' };
  }
  const s = String(v ?? '');
  return { value: s.length > 240 ? `${s.slice(0, 240)}...` : s, kind: 'text' };
}

/** Flatten a nested config object into dotted-key rows (depth-limited). */
export function flattenConfig(config: unknown, prefix = '', depth = 0): ConfigRow[] {
  const rows: ConfigRow[] = [];
  if (config == null || typeof config !== 'object' || depth > 4) return rows;
  for (const [k, v] of Object.entries(config as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v != null && typeof v === 'object' && !Array.isArray(v)) {
      rows.push(...flattenConfig(v, key, depth + 1));
    } else {
      const { value, kind } = fmtValue(v);
      rows.push({ key, label: prettifyKey(key), value, kind });
    }
  }
  return rows;
}

/** Group flattened rows by their first key segment. */
export function groupRows(rows: ConfigRow[]): ConfigGroup[] {
  const groups = new Map<string, ConfigRow[]>();
  for (const row of rows) {
    const name = row.key.split('.')[0] || 'general';
    const list = groups.get(name) ?? [];
    list.push(row);
    groups.set(name, list);
  }
  return [...groups.entries()].map(([name, list]) => ({ name: prettifyKey(name), rows: list }));
}

/** Keys whose flattened value differs between two config snapshots. */
export function changedKeys(before: unknown, after: unknown): string[] {
  const a = new Map(flattenConfig(before).map((r) => [r.key, r.value]));
  const b = new Map(flattenConfig(after).map((r) => [r.key, r.value]));
  const changed = new Set<string>();
  for (const [k, v] of b) if (a.get(k) !== v) changed.add(k);
  for (const k of a.keys()) if (!b.has(k)) changed.add(k);
  return [...changed].sort();
}

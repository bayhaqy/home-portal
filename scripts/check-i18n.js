'use strict';
// Verifies the UI dictionaries stay in sync (run by `npm test`, or `npm run check:i18n`):
//   1. src/lib/i18n/en.ts and src/lib/i18n/id.ts define exactly the same keys,
//   2. both define the same {placeholders} for every key and no value is empty,
//   3. every dotted message key referenced as a string literal in src/ exists in en.ts.
// The dictionaries are plain `'key': 'value',` lines, so no TypeScript tooling is needed here.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dictDir = path.join(root, 'src', 'lib', 'i18n');

function parseDict(file) {
  let text = fs.readFileSync(path.join(dictDir, file), 'utf8');
  // Namespace files (ns/*.ts) export both `en` and `id`; take the block for this language.
  const lang = file.replace('.ts', '');
  const nsDir = path.join(dictDir, 'ns');
  if (fs.existsSync(nsDir)) {
    for (const f of fs.readdirSync(nsDir).filter((x) => x.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(nsDir, f), 'utf8');
      const m = new RegExp('export const ' + lang + ' = \\{([\\s\\S]*?)^\\}', 'm').exec(src);
      if (m) text += '\n' + m[1];
    }
  }
  const map = new Map();
  const dups = [];
  const re = /^\s*'((?:[^'\\]|\\.)+)':\s*'((?:[^'\\]|\\.)*)',\s*$/gm;
  let m;
  while ((m = re.exec(text))) {
    if (map.has(m[1])) dups.push(m[1]);
    map.set(m[1], m[2]);
  }
  return { map, dups };
}

const en = parseDict('en.ts');
const id = parseDict('id.ts');
const errors = [];

for (const [name, d] of [['en.ts', en], ['id.ts', id]]) {
  for (const k of d.dups) errors.push(`${name}: duplicate key ${k}`);
}
for (const k of en.map.keys()) if (!id.map.has(k)) errors.push(`missing in id.ts: ${k}`);
for (const k of id.map.keys()) if (!en.map.has(k)) errors.push(`missing in en.ts: ${k}`);

const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(',');
for (const [k, v] of en.map) {
  const w = id.map.get(k);
  if (w === undefined) continue;
  if (v.trim() === '' || w.trim() === '') errors.push(`empty value: ${k}`);
  if (vars(v) !== vars(w)) errors.push(`placeholder mismatch: ${k} (en {${vars(v)}} vs id {${vars(w)}})`);
}

// Keys used in code (string literals shaped like "namespace.key") must exist.
const prefixes = new Set([...en.map.keys()].map((k) => k.split('.')[0]));
const used = new Set();
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !p.startsWith(dictDir + path.sep)) {
      const text = fs.readFileSync(p, 'utf8');
      for (const m of text.matchAll(/['"`]([a-z][a-z0-9]*(?:\.[a-z0-9_]+)+)['"`]/g)) {
        if (prefixes.has(m[1].split('.')[0])) used.add(m[1]);
      }
    }
  }
}
walk(path.join(root, 'src'));
const unknown = [...used].filter((k) => !en.map.has(k));
// Dotted literals that are not message keys (audit actions such as "auth.login") share prefixes with
// real namespaces, so only report keys whose namespace is dictionary-owned AND that are called via t().
for (const k of unknown) {
  const re = new RegExp(`\\bt\\(\\s*['"\`]${k.replace(/\./g, '\\.')}['"\`]`);
  let called = false;
  (function scan(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) scan(p);
      else if (!called && /\.(ts|tsx)$/.test(e.name) && re.test(fs.readFileSync(p, 'utf8'))) called = true;
    }
  })(path.join(root, 'src'));
  if (called) errors.push(`unknown key used via t(): ${k}`);
}

if (errors.length) {
  console.error('i18n check FAILED:\n  ' + errors.join('\n  '));
  process.exit(1);
}
console.log(`i18n check OK: ${en.map.size} keys in en.ts and id.ts, ${used.size} referenced in src/`);

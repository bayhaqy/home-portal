const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'src', 'app', 'docs', 'search.ts')).href);
const MD = '# T\n\nintro\n\n## 1. Satu {#satu}\n\nPara **Café** `kode` [link](#x).\n\n### Sub Bagian\n- item Résumé\n\n## Dua {#dua}\n\n| a | b |\n|---|---|\n| x | y.z |\n';

test('normalize strips diacritics and case', async () => {
  const { normalize } = await load();
  assert.strictEqual(normalize('CAFÉ Résumé'), 'cafe resume');
});

test('buildIndex anchors match render ids and strips markdown', async () => {
  const { buildIndex } = await load();
  const idx = buildIndex(MD);
  assert.ok(idx.some((e) => e.anchor === 'satu' && e.text === 'Para Café kode link.'));
  assert.ok(idx.some((e) => e.anchor === 'satu-sub-bagian' && e.text === 'item Résumé'));
  assert.ok(idx.some((e) => e.sectionId === 'dua' && e.text === 'x | y.z'));
});

test('search is diacritic-insensitive, AND semantics, regex-safe', async () => {
  const { buildIndex, search } = await load();
  const idx = buildIndex(MD);
  assert.strictEqual(search(idx, 'cafe').total, 1);
  assert.strictEqual(search(idx, 'RESUME item').total, 1);
  assert.strictEqual(search(idx, 'cafe zzz').total, 0);
  assert.strictEqual(search(idx, 'y.z').total, 1);
  assert.strictEqual(search(idx, '(').total, 0);
  assert.strictEqual(search(idx, '   ').total, 0);
});

test('findRanges maps back to original text', async () => {
  const { findRanges } = await load();
  assert.deepStrictEqual(findRanges('Un Café bon', ['cafe']), [[3, 7]]);
});

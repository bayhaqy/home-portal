'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MAX_FACT, MAX_LIST, cleanContent, cleanCategory, cleanId, cleanLimit, parseReply } = require('../hermes-memory');

test('cleanContent trims, strips NUL, enforces length', () => {
  assert.equal(cleanContent('  halo\0 dunia '), 'halo dunia');
  assert.equal(cleanContent('   '), null);
  assert.equal(cleanContent(5), null);
  assert.equal(cleanContent('x'.repeat(MAX_FACT)).length, MAX_FACT);
  assert.equal(cleanContent('x'.repeat(MAX_FACT + 1)), null);
});

test('cleanCategory accepts safe slugs only', () => {
  assert.equal(cleanCategory(' Project '), 'project');
  assert.equal(cleanCategory('user_pref-1'), 'user_pref-1');
  for (const bad of ['', '-x', 'a b', 'x"; drop', 'a'.repeat(33), 'é', null, 3]) assert.equal(cleanCategory(bad), null);
});

test('cleanId / cleanLimit', () => {
  assert.equal(cleanId('12'), 12);
  assert.equal(cleanId(7), 7);
  for (const bad of ['0', '-1', '1.5', 'abc', 1.5, null, '9'.repeat(20)]) assert.equal(cleanId(bad), null);
  assert.equal(cleanLimit('50'), 50);
  assert.equal(cleanLimit(99999), MAX_LIST);
  assert.equal(cleanLimit(undefined), MAX_LIST);
});

test('parseReply reads the last marker line, ignoring noise', () => {
  assert.deepEqual(parseReply('warn\n\n@@HM@@{"ok":true,"id":3}\n'), { ok: true, id: 3 });
  assert.equal(parseReply('nothing'), null);
  assert.equal(parseReply('@@HM@@{bad'), null);
});

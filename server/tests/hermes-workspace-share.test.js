'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderSnapshot, skillContent, createSharer, SKILL_NAME } = require('../hermes-workspace-share');

const goals = [
  { id: 1, title: 'Belajar\nGo', status: 'doing', category: 'Belajar', due: '2026-12-01', progress: 50, notes: 'catatan', tasks: [{ id: 1, title: 'Bab 1', done: true }, { id: 2, title: 'Bab 2', done: false }] },
  { id: 2, title: 'Selesai', status: 'done', category: 'Lainnya', due: null, progress: 100, tasks: [] },
  { id: 3, title: 'Batal', status: 'dropped', category: 'Lainnya', due: null, progress: 0, tasks: [] },
];
const ideas = [{ id: 5, text: 'Ide A', category: 'Bisnis', promoted_goal_id: null }, { id: 6, text: 'Sudah jadi goal', category: 'Bisnis', promoted_goal_id: 2 }];

test('snapshot lists open goals with tasks, closed ones briefly, unpromoted ideas only, single-line titles', () => {
  const md = renderSnapshot({ goals, ideas, now: Date.UTC(2026, 10, 29) });
  assert.match(md, /HANYA-BACA/);
  assert.match(md, /Goals aktif \(1\)/);
  assert.match(md, /\[#1\] Belajar Go \(dikerjakan, Belajar, tenggat 2026-12-01, 50% selesai\)/);
  assert.match(md, /\[x\] Bab 1/);
  assert.match(md, /\[ \] Bab 2/);
  assert.match(md, /Baru selesai[\s\S]*\[#2\] Selesai/);
  assert.ok(!md.includes('Batal'), 'dropped goals are not shared');
  assert.match(md, /Ide terbaru \(1\)/);
  assert.ok(!md.includes('Sudah jadi goal'));
});

test('skill content is a valid Hermes skill pointing at the snapshot and forbidding edits', () => {
  const c = skillContent('C:\\x\\data\\hermes-workspace-snapshot.md');
  assert.ok(c.startsWith('---\nname: ' + SKILL_NAME + '\n'));
  assert.match(c, /description: "[^"\n]{20,300}"/);
  assert.match(c, /C:\/x\/data\/hermes-workspace-snapshot\.md/);
  assert.match(c, /Jangan mengubah berkas/);
  assert.ok(c.length < 6000);
  assert.ok(SKILL_NAME.length <= 64 && /^[a-z0-9][a-z0-9-]*$/.test(SKILL_NAME));
});

test('sharer: debounced atomic write, skips unchanged content, never throws', async () => {
  const writes = [];
  const fsImpl = {
    mkdirSync() {},
    writeFileSync(f, d) { writes.push(['w', f, d.length]); },
    renameSync(a, b) { writes.push(['r', a, b]); },
  };
  let data = { goals: [goals[0]], ideas: [] };
  const store = { listGoals: () => data.goals, listIdeas: () => data.ideas };
  const s = createSharer({ store, file: 'C:\\snap.md', debounceMs: 5, fsImpl });
  s.touch();
  s.touch();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(writes.map((w) => w[0]), ['w', 'r'], 'one write for a burst');
  assert.equal(writes[1][1], 'C:\\snap.md.tmp');
  s.flushNow();
  assert.equal(writes.length, 2, 'unchanged -> no rewrite');
  data = { goals: [goals[0], goals[1]], ideas: [] };
  s.flushNow();
  assert.equal(writes.length, 4);
  const bad = createSharer({ store: { listGoals() { throw new Error('x'); }, listIdeas: () => [] }, file: 'f', fsImpl });
  assert.doesNotThrow(() => bad.flushNow());
});

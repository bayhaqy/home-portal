'use strict';
// Makes the portal's Goals / Ideas visible to Hermes itself (so the browser Desktop's agent and any other
// Hermes surface see the same data), WITHOUT writing into Hermes' own stores:
//   * the portal keeps a read-only markdown snapshot in data/hermes-workspace-snapshot.md (atomic write,
//     debounced, refreshed on every goal/idea/task change and on marker application);
//   * an OPT-IN Hermes skill ("portal-workspace", installed through the Webapp's own
//     /api/skills route) tells any Hermes agent that the snapshot exists, how to read it, and that
//     changes must go through the portal chat markers (the snapshot is never edited by the agent).
// Why not Hermes' native /goal or kanban: see docs/HERMES-PARITY.md (different data models).
const fs = require('fs');
const path = require('path');

const SKILL_NAME = 'portal-workspace';
const SNAPSHOT_FILE = 'hermes-workspace-snapshot.md';

const oneLine = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const STATUS = { todo: 'rencana', doing: 'dikerjakan', done: 'selesai', dropped: 'batal' };

/** Pure: markdown view of open goals (+ a few recent closed) and recent ideas. No secrets by construction. */
function renderSnapshot({ goals, ideas, now = Date.now() }) {
  const lines = [];
  lines.push('# Goals dan Ide pemilik (portal home.example.com)');
  lines.push('');
  lines.push(`Diperbarui: ${new Date(now).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB. Berkas ini HANYA-BACA: dibuat otomatis oleh portal.`);
  lines.push('Untuk menambah/mengubah goal atau ide, minta pemilik membuka chat Hermes di portal (penanda [[GOAL_ADD ...]] dll.) atau sampaikan ke pemilik.');
  lines.push('');
  const open = goals.filter((g) => g.status === 'todo' || g.status === 'doing');
  const closed = goals.filter((g) => g.status === 'done').slice(0, 8);
  lines.push(`## Goals aktif (${open.length})`);
  if (!open.length) lines.push('_Tidak ada._');
  for (const g of open.slice(0, 60)) {
    const due = g.due ? `, tenggat ${g.due}` : '';
    lines.push(`- [#${g.id}] ${oneLine(g.title, 160)} (${STATUS[g.status] || g.status}, ${oneLine(g.category, 40)}${due}, ${g.progress}% selesai)`);
    for (const t of (g.tasks || []).slice(0, 20)) lines.push(`  - [${t.done ? 'x' : ' '}] ${oneLine(t.title, 140)}`);
    if (g.notes) lines.push(`  > ${oneLine(g.notes, 200)}`);
  }
  if (closed.length) {
    lines.push('');
    lines.push('## Baru selesai');
    for (const g of closed) lines.push(`- [#${g.id}] ${oneLine(g.title, 120)}`);
  }
  lines.push('');
  const liveIdeas = ideas.filter((i) => !i.promoted_goal_id).slice(0, 40);
  lines.push(`## Ide terbaru (${liveIdeas.length})`);
  if (!liveIdeas.length) lines.push('_Tidak ada._');
  for (const i of liveIdeas) lines.push(`- [#${i.id}] ${oneLine(i.text, 220)} (${oneLine(i.category, 40)})`);
  lines.push('');
  return lines.join('\n');
}

function skillContent(snapshotPath) {
  const p = String(snapshotPath).replace(/\\/g, '/');
  return `---
name: ${SKILL_NAME}
description: "Goals dan ide milik pemilik yang dikelola di portal home.example.com. Gunakan saat pemilik bertanya tentang goals, rencana, tugas, atau ide yang pernah ia catat."
version: 1.0.0
author: portal
license: MIT
platforms: [windows]
---

# Goals dan Ide (portal)

Pemilik mencatat goals (dengan langkah, kategori, tenggat) dan ide di portal rumahnya. Portal menyimpan salinan HANYA-BACA yang selalu diperbarui di berkas berikut:

\`${p}\`

Cara memakai:
1. Baca berkas itu (alat baca berkas) setiap kali pemilik menyinggung goals, rencana, tenggat, atau ide.
2. Jangan mengubah berkas itu; perubahan akan ditimpa. Untuk menambah atau mengubah goal/ide, minta pemilik memakai chat Hermes di portal (portal mengubah goal lewat penanda khusus) atau sampaikan ringkasannya kepada pemilik.
3. Jangan mengutip isi berkas ke kanal publik/pesan keluar kecuali pemilik memintanya.
`;
}

/** Debounced atomic writer. `touch()` is cheap and safe to call after every mutation. */
function createSharer({ store, file, debounceMs = 3000, fsImpl = fs, now = () => Date.now() }) {
  let timer = null;
  let last = '';
  function write() {
    timer = null;
    let md;
    try {
      md = renderSnapshot({ goals: store.listGoals({}), ideas: store.listIdeas({}), now: now() });
    } catch (_) {
      return;
    }
    // ignore the timestamp line when deciding whether anything changed
    const key = md.split('\n').slice(3).join('\n');
    if (key === last) return;
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fsImpl.writeFileSync(tmp, md, 'utf8');
      fsImpl.renameSync(tmp, file);
      last = key;
    } catch (_) { /* best effort; never breaks the portal */ }
  }
  return {
    file,
    touch() {
      if (timer) return;
      timer = setTimeout(write, debounceMs);
      if (timer.unref) timer.unref();
    },
    flushNow() {
      if (timer) { clearTimeout(timer); timer = null; }
      write();
    },
    close() { if (timer) clearTimeout(timer); timer = null; },
  };
}

module.exports = { renderSnapshot, skillContent, createSharer, SKILL_NAME, SNAPSHOT_FILE };

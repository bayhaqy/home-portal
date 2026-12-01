'use strict';
// Pure logic of the Hermes Workspace (no I/O): marker parser/validator, digest builder,
// quiet-hours / daily-cap / debounce decisions. Unit tested in server/tests/hermes-workspace.test.js.

const TZ = 'Asia/Jakarta';
const NOTHING = '[[NOTHING]]';
const WAKE_PREFIX = '⏰ [Workspace]';
const GOAL_STATUS = ['todo', 'doing', 'done', 'dropped'];

const DEFAULT_SETTINGS = {
  proactiveEnabled: true,
  intervalMin: 30,
  quietEnabled: true,
  quietStart: '22:00',
  quietEnd: '06:00',
  dailyCap: 12,
  cameraAlerts: true,
  cameraAlertsInQuiet: false,
  mediaCleanupEnabled: true, // daily auto-delete of old Hermes media (hermes-media-cleanup.js)
  mediaRetentionDays: 30,
  mediaMaxMb: 2048, // 0 = no size cap
  eventAlerts: true,
  briefingEnabled: true,
  briefingMorning: '07:00',
  briefingEvening: '20:30',
  pushEnabled: true,
  pushPreview: true,
  categories: ['Kerja', 'Pribadi', 'Keuangan', 'Kesehatan', 'Rumah', 'Belajar', 'Lainnya'],
};

const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const isHHMM = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Validate + normalise a settings patch over `base`. Throws Error(message) for bad input. */
function normalizeSettings(patch, base = DEFAULT_SETTINGS) {
  const s = Object.assign({}, base);
  const p = patch && typeof patch === 'object' ? patch : {};
  for (const k of ['proactiveEnabled', 'quietEnabled', 'cameraAlerts', 'cameraAlertsInQuiet', 'eventAlerts', 'briefingEnabled', 'pushEnabled', 'pushPreview']) {
    if (p[k] !== undefined) s[k] = !!p[k];
  }
  if (p.intervalMin !== undefined) s.intervalMin = clampInt(p.intervalMin, 15, 1440, base.intervalMin);
  if (p.dailyCap !== undefined) s.dailyCap = clampInt(p.dailyCap, 0, 50, base.dailyCap);
  if (p.mediaCleanupEnabled !== undefined) s.mediaCleanupEnabled = !!p.mediaCleanupEnabled;
  if (p.mediaRetentionDays !== undefined) s.mediaRetentionDays = clampInt(p.mediaRetentionDays, 1, 365, base.mediaRetentionDays);
  if (p.mediaMaxMb !== undefined) s.mediaMaxMb = Number(p.mediaMaxMb) === 0 ? 0 : clampInt(p.mediaMaxMb, 100, 51200, base.mediaMaxMb);
  for (const k of ['quietStart', 'quietEnd', 'briefingMorning', 'briefingEvening']) {
    if (p[k] !== undefined) {
      if (!isHHMM(p[k])) throw new Error('Format jam harus HH:MM');
      s[k] = p[k];
    }
  }
  if (p.categories !== undefined) {
    if (!Array.isArray(p.categories)) throw new Error('Kategori harus berupa daftar');
    const seen = new Set();
    const out = [];
    for (const c of p.categories) {
      const t = normCategory(c);
      if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
    }
    if (!out.some((c) => c.toLowerCase() === 'lainnya')) out.push('Lainnya');
    s.categories = out.slice(0, 24);
  }
  return s;
}

function normCategory(c) {
  const t = cleanText(c, 30).replace(/[^\p{L}\p{N} _&/-]/gu, '').trim();
  return t || '';
}

// ------------------------------------------------------------------ time helpers (Asia/Jakarta)
const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
});
function wib(ms) {
  const o = {};
  for (const p of FMT.formatToParts(new Date(ms))) o[p.type] = p.value;
  const day = `${o.year}-${o.month}-${o.day}`;
  return { day, hh: Number(o.hour), mm: Number(o.minute), minutes: Number(o.hour) * 60 + Number(o.minute), stamp: `${day}T${o.hour}:${o.minute}`, weekday: o.weekday };
}
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** True when `ms` falls in the quiet window (handles windows that wrap midnight). */
function inQuietHours(ms, s) {
  if (!s.quietEnabled) return false;
  const a = toMin(s.quietStart);
  const b = toMin(s.quietEnd);
  if (a === b) return false;
  const m = wib(ms).minutes;
  return a < b ? m >= a && m < b : m >= a || m < b;
}

/**
 * Decide whether a wake may go out now. state: {dayKey, dayCount, lastWakeAt, lastCameraWakeAt}.
 * ctx: {now, reason: 'interval'|'camera'|'goal'|'manual', mainBusy}.
 * -> {ok:true} | {ok:false, why}
 */
function wakeDecision(s, state, ctx) {
  const { now, reason, mainBusy } = ctx;
  if (mainBusy) return { ok: false, why: 'busy' };
  if (reason === 'manual') return { ok: true };
  if (reason === 'briefing') {
    if (!s.proactiveEnabled || !s.briefingEnabled) return { ok: false, why: 'off' };
    return inQuietHours(now, s) ? { ok: false, why: 'quiet' } : { ok: true };
  }
  if (reason === 'event' && !s.eventAlerts) return { ok: false, why: 'event_off' };
  if (!s.proactiveEnabled && reason !== 'camera') return { ok: false, why: 'off' };
  if (reason === 'camera' && !s.cameraAlerts) return { ok: false, why: 'camera_off' };
  if (inQuietHours(now, s)) {
    if (!(reason === 'camera' && s.cameraAlertsInQuiet)) return { ok: false, why: 'quiet' };
  }
  const today = wib(now).day;
  const count = state.dayKey === today ? state.dayCount : 0;
  if (count >= s.dailyCap) return { ok: false, why: 'cap' };
  if (reason === 'camera' && state.lastCameraWakeAt && now - state.lastCameraWakeAt < 10 * 60 * 1000) return { ok: false, why: 'camera_gap' };
  return { ok: true };
}

/**
 * Daily briefing due now? -> 'pagi' | 'malam' | null. Fires once per kind per WIB day, within 3 h after the
 * configured time (so a late boot does not send a morning greeting at 15:00).
 */
function briefingDue(s, state, now) {
  if (!s.proactiveEnabled || !s.briefingEnabled) return null;
  const w = wib(now);
  const done = (state && state.briefDone) || {};
  for (const [kind, key] of [['pagi', 'briefingMorning'], ['malam', 'briefingEvening']]) {
    const t = toMin(s[key]);
    if (w.minutes >= t && w.minutes < t + 180 && done[kind] !== w.day) return kind;
  }
  return null;
}

/** Next scheduled interval wake (ms) or null when proactive is off. */
function nextWakeAt(s, state, now) {
  if (!s.proactiveEnabled) return null;
  const base = state.lastCheckAt || state.lastWakeAt || state.bootAt || now;
  let t = base + s.intervalMin * 60 * 1000;
  if (t < now) t = now;
  // push out of quiet hours (coarse: step by 15 minutes, max a day)
  for (let i = 0; i < 96 && inQuietHours(t, s); i++) t += 15 * 60 * 1000;
  return t;
}

/**
 * Debounce/merge: signals collected in `pending` ([{kind, at, reason}]) become one wake once the
 * newest has been quiet for `windowMs`. -> {fire:boolean, reasons:string[] }
 */
function mergePending(pending, now, windowMs = 30_000, maxAgeMs = 30 * 60_000) {
  const live = pending.filter((p) => now - p.at < maxAgeMs);
  if (!live.length) return { fire: false, reasons: [], live };
  const newest = Math.max(...live.map((p) => p.at));
  if (now - newest < windowMs) return { fire: false, reasons: [], live };
  const reasons = [...new Set(live.map((p) => p.reason))];
  return { fire: true, reasons, live };
}

// ------------------------------------------------------------------ markers
const MARKER_KEYS = {
  GOAL_ADD: ['title', 'category', 'due', 'notes', 'priority'],
  GOAL_UPDATE: ['id', 'status', 'title', 'category', 'due', 'notes', 'priority'],
  TASK_ADD: ['goal', 'title'],
  TASK_DONE: ['id'],
  IDEA_ADD: ['text'],
};
const MARKER_RE = /\[\[\s*(GOAL_ADD|GOAL_UPDATE|TASK_ADD|TASK_DONE|IDEA_ADD)\b([^\]]*)\]\]/g;
const MAX_MARKERS = 10;

/** Replace fenced / inline code with spaces of equal length so markers inside it are ignored. */
function maskCode(text) {
  return text
    .replace(/```[\s\S]*?(```|$)/g, (m) => ' '.repeat(m.length))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}

function parseArgs(kind, raw) {
  const keys = MARKER_KEYS[kind];
  const re = new RegExp(`(?:^|\\s)(${keys.join('|')})=`, 'g');
  const hits = [];
  let m;
  while ((m = re.exec(raw))) hits.push({ key: m[1], start: m.index + m[0].length, from: m.index });
  const out = {};
  hits.forEach((h, i) => {
    let v = raw.slice(h.start, i + 1 < hits.length ? hits[i + 1].from : raw.length).trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2) || (v.startsWith('“') && v.endsWith('”'))) v = v.slice(1, -1);
    if (!(h.key in out)) out[h.key] = v;
  });
  return out;
}

function validDue(v) {
  if (!v) return null;
  const s = String(v).trim().replace(' ', 'T');
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return undefined;
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59)) return undefined;
  return s;
}

const idOk = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

/** Validate one parsed marker -> {ok:true, op} | {ok:false, error}. */
function validateMarker(kind, a) {
  const priority = (v) => {
    if (v === undefined || v === '') return undefined;
    const map = { low: 1, rendah: 1, normal: 2, medium: 2, sedang: 2, high: 3, tinggi: 3 };
    const n = map[String(v).toLowerCase()] ?? Number(v);
    return n >= 1 && n <= 3 && Number.isInteger(n) ? n : NaN;
  };
  if (kind === 'IDEA_ADD') {
    const text = cleanText(a.text, 500);
    return text ? { ok: true, op: { kind, text } } : { ok: false, error: 'text kosong' };
  }
  if (kind === 'TASK_ADD') {
    const title = cleanText(a.title, 160);
    const g = String(a.goal || '').toLowerCase() === 'last' ? 'last' : idOk(a.goal);
    if (!title) return { ok: false, error: 'title kosong' };
    if (g === null) return { ok: false, error: 'goal tidak valid' };
    return { ok: true, op: { kind, goal: g, title } };
  }
  if (kind === 'TASK_DONE') {
    const id = idOk(a.id);
    return id ? { ok: true, op: { kind, id } } : { ok: false, error: 'id tidak valid' };
  }
  const due = a.due === undefined ? undefined : a.due === '' || a.due === 'none' ? null : validDue(a.due);
  if (due === undefined && a.due !== undefined) return { ok: false, error: 'due tidak valid' };
  const pr = priority(a.priority);
  if (Number.isNaN(pr)) return { ok: false, error: 'priority tidak valid' };
  const category = a.category === undefined ? undefined : normCategory(a.category);
  const notes = a.notes === undefined ? undefined : cleanText(a.notes, 600);
  if (kind === 'GOAL_ADD') {
    const title = cleanText(a.title, 120);
    if (!title) return { ok: false, error: 'title kosong' };
    return { ok: true, op: { kind, title, category: category || '', due: due ?? null, notes: notes || '', priority: pr ?? 2 } };
  }
  // GOAL_UPDATE
  const id = idOk(a.id);
  if (!id) return { ok: false, error: 'id tidak valid' };
  if (a.status !== undefined && !GOAL_STATUS.includes(String(a.status).toLowerCase())) return { ok: false, error: 'status tidak valid' };
  const patch = {};
  if (a.status !== undefined) patch.status = String(a.status).toLowerCase();
  if (a.title !== undefined) { const t = cleanText(a.title, 120); if (!t) return { ok: false, error: 'title kosong' }; patch.title = t; }
  if (category !== undefined) patch.category = category;
  if (due !== undefined) patch.due = due;
  if (notes !== undefined) patch.notes = notes;
  if (pr !== undefined) patch.priority = pr;
  if (!Object.keys(patch).length) return { ok: false, error: 'tidak ada perubahan' };
  return { ok: true, op: { kind, id, patch } };
}

/** Parse markers out of final agent text. -> {ops:[valid ops], rejected:[{kind,error}], visible: text without markers} */
function parseMarkers(text) {
  const src = String(text == null ? '' : text);
  if (!src.includes('[[')) return { ops: [], rejected: [], visible: src };
  const masked = maskCode(src);
  const ops = [];
  const rejected = [];
  let count = 0;
  let visible = '';
  let last = 0;
  MARKER_RE.lastIndex = 0;
  let m;
  while ((m = MARKER_RE.exec(masked))) {
    visible += src.slice(last, m.index);
    last = m.index + m[0].length;
    if (++count > MAX_MARKERS) { rejected.push({ kind: m[1], error: 'melebihi batas penanda' }); continue; }
    const inner = src.slice(m.index, m.index + m[0].length).replace(/^\[\[\s*[A-Z_]+/, '').replace(/\]\]$/, '');
    const r = validateMarker(m[1], parseArgs(m[1], inner));
    if (r.ok) ops.push(r.op);
    else rejected.push({ kind: m[1], error: r.error });
  }
  visible += src.slice(last);
  visible = visible.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { ops, rejected, visible };
}

/** True when the visible answer is exactly the suppress token. */
function isNothing(text) {
  const v = parseMarkers(text).visible.replace(/[`*_\s]/g, '');
  return v === NOTHING || v === '[[NOTHING]].' ;
}

// ------------------------------------------------------------------ digest
const DAYS_ID = { Mon: 'Senin', Tue: 'Selasa', Wed: 'Rabu', Thu: 'Kamis', Fri: 'Jumat', Sat: 'Sabtu', Sun: 'Minggu' };

function goalDueState(g, nowW) {
  if (!g.due || g.status === 'done' || g.status === 'dropped') return null;
  const dayOnly = g.due.length <= 10;
  if (dayOnly) return g.due < nowW.day ? 'overdue' : g.due === nowW.day ? 'today' : null;
  return g.due < nowW.stamp ? 'overdue' : g.due.slice(0, 10) === nowW.day ? 'today' : null;
}

function goalLine(g) {
  const bits = [`#${g.id} ${g.title}`];
  if (g.category) bits.push(g.category);
  if (g.due) bits.push(`tenggat ${g.due.replace('T', ' ')}`);
  if (g.total) bits.push(`${g.done}/${g.total} langkah`);
  return `- ${bits.join(' · ')}`;
}

/**
 * input: {now, goals:[{id,title,category,status,due,done,total,priority}], ideas:[{id,text,category,created_at}],
 *         camera:{count,lastAt,lastType}|null, sinceMs, signals:[string]}
 * -> {text, hasContent}
 */
function buildDigest(input) {
  const now = input.now;
  const w = wib(now);
  const lines = [`Waktu: ${DAYS_ID[w.weekday] || w.weekday}, ${w.day} ${String(w.hh).padStart(2, '0')}:${String(w.mm).padStart(2, '0')} WIB`];
  let content = 0;
  const open = (input.goals || []).filter((g) => g.status === 'todo' || g.status === 'doing');
  const overdue = open.filter((g) => goalDueState(g, w) === 'overdue');
  const today = open.filter((g) => goalDueState(g, w) === 'today');
  const doing = open.filter((g) => g.status === 'doing' && !overdue.includes(g) && !today.includes(g));
  const section = (title, arr, max) => {
    if (!arr.length) return;
    content += arr.length;
    lines.push(`${title} (${arr.length}):`);
    for (const g of arr.slice(0, max)) lines.push(goalLine(g));
    if (arr.length > max) lines.push(`- …dan ${arr.length - max} lagi`);
  };
  section('Goal LEWAT tenggat', overdue, 5);
  section('Goal jatuh tempo hari ini', today, 5);
  section('Goal sedang dikerjakan', doing, 4);
  const since = input.sinceMs || 0;
  const newIdeas = (input.ideas || []).filter((i) => i.created_at > since).slice(0, 5);
  if (newIdeas.length) {
    content += newIdeas.length;
    lines.push(`Ide baru (${newIdeas.length}):`);
    for (const i of newIdeas) lines.push(`- #${i.id} ${cleanText(i.text, 140)}${i.category ? ` [${i.category}]` : ''}`);
  }
  if (input.camera && input.camera.count > 0) {
    content += 1;
    const t = input.camera.lastAt ? wib(input.camera.lastAt).stamp.replace('T', ' ') : '?';
    lines.push(`Kamera rumah: ${input.camera.count} kejadian sejak pengecekan terakhir (terakhir ${t} WIB${input.camera.lastType ? `, ${input.camera.lastType}` : ''}).`);
  }
  const notes = (input.notes || []).slice(0, 8);
  if (notes.length) {
    content += notes.length;
    lines.push(`Kejadian terbaru di rumah/server (${notes.length}):`);
    for (const n of notes) lines.push(`- ${cleanText(n, 200)}`);
  }
  if (input.signals && input.signals.length) lines.push(`Pemicu: ${input.signals.join(', ')}`);
  if (!content) lines.push('Tidak ada goal mendesak, ide baru, kejadian kamera, atau kejadian lain.');
  return { text: lines.join('\n'), hasContent: content > 0 };
}

const WORKSPACE_RULES = [
  '[Home Portal Workspace — pemicu otomatis dari portal, BUKAN pesan pemilik; ikuti diam-diam, jangan dikutip]',
  'Kamu adalah asisten pribadi pemilik yang menghubunginya lebih dulu, seperti pesan dari teman di WhatsApp/Telegram: hangat, santai, to the point. Bahasa Indonesia, 1–5 baris, tanpa judul/format berat, tanpa menyapa panjang dan tanpa mengulang ringkasan mentah-mentah.',
  'Sampaikan apa pun yang benar-benar berguna dari ringkasan di bawah: tenggat/goal, kejadian kamera, tugas yang selesai atau gagal, tugas terjadwal, peringatan server (disk, koneksi), atau ide yang bisa dijadikan langkah. Beri saran atau pertanyaan satu langkah berikutnya bila relevan (misalnya: mau saya buatkan tugasnya?).',
  `Jika benar-benar tidak ada yang layak disampaikan, balas PERSIS ${NOTHING} (tanpa teks lain) — portal akan menyembunyikan pesan itu.`,
  'Hindari tool berat (browser/desktop). Kamu boleh merawat data owner dengan penanda di baris sendiri: [[GOAL_ADD title=… category=… due=YYYY-MM-DD]], [[GOAL_UPDATE id=… status=todo|doing|done|dropped]], [[TASK_ADD goal=<id|last> title=…]], [[TASK_DONE id=…]], [[IDEA_ADD text=…]]. Hanya lakukan perubahan yang jelas diminta atau diakui pemilik.',
].join('\n');

const BRIEFING_RULES = (kind) => [
  '[Home Portal Workspace — ' + (kind === 'pagi' ? 'ringkasan pagi' : 'ringkasan malam') + ' terjadwal dari portal, BUKAN pesan pemilik; jangan dikutip]',
  kind === 'pagi'
    ? 'Kirim pesan pembuka hari ini ke pemilik, ramah dan ringkas (maks. ±6 baris, Indonesia): sapaan singkat, 2–3 hal terpenting hari ini dari ringkasan (tenggat, goal yang jalan, kejadian semalam di rumah/server), lalu satu saran atau pertanyaan untuk memulai.'
    : 'Kirim rangkuman malam ke pemilik, ramah dan ringkas (maks. ±6 baris, Indonesia): apa yang selesai atau berubah hari ini, apa yang masih terbuka untuk besok, dan kejadian penting di rumah/server. Tutup dengan satu kalimat penutup yang hangat.',
  'JANGAN membalas [[NOTHING]] — ini pesan terjadwal yang memang harus dikirim; jika data sedikit, tetap sapa singkat. Hindari tool berat. Penanda data ([[GOAL_ADD …]] dsb.) hanya bila pemilik sudah memintanya.',
].join('\n');

module.exports = {
  TZ, NOTHING, WAKE_PREFIX, GOAL_STATUS, DEFAULT_SETTINGS, WORKSPACE_RULES, BRIEFING_RULES, briefingDue,
  normalizeSettings, normCategory, cleanText, wib, inQuietHours, wakeDecision, nextWakeAt, mergePending,
  parseMarkers, validateMarker, isNothing, buildDigest, goalDueState, validDue,
};

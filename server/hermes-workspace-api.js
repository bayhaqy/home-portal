'use strict';
// Request dispatcher for /api/hermes/workspace/** (called by the single Next route handler after
// auth + CSRF). Pure w.r.t. HTTP: returns {status, body, audit?: {action, detail}}.
// Audit details carry ids and sizes only, never text.
const core = require('./hermes-workspace-core');

const id = (s) => (/^\d{1,9}$/.test(String(s)) ? Number(s) : null);
const obj = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

async function handle(ws, input) {
  const out = await handleInner(ws, input);
  // any successful mutation refreshes the read-only snapshot Hermes' own agents can read
  if (ws.share && input.method !== 'GET' && out.status < 400 && input.segments[0] !== 'share') ws.share.touch();
  return out;
}

async function handleInner(ws, { method, segments, query, body }) {
  const st = ws.store;
  const [a, b, c] = segments;
  const ok = (data, audit) => ({ status: 200, body: data, audit });
  const bad = (status, error) => ({ status, body: { error } });
  try {
    if (!a) return method === 'GET' ? ok(ws.status()) : bad(405, 'Method not allowed');

    if (a === 'main' && method === 'POST') {
      const sessionId = await ws.ensureMain();
      return ok({ sessionId });
    }
    if (a === 'read' && method === 'POST') { st.patchState({ unread: 0 }); return ok({ ok: true }); }
    if (a === 'wake' && method === 'POST') {
      const r = await ws.wake('manual');
      return { status: r.started ? 202 : 409, body: r, audit: { action: 'hermes.workspace.wake.manual', detail: `started=${r.started}${r.why ? ` why=${r.why}` : ''}` } };
    }
    if (a === 'settings') {
      if (method === 'GET') return ok({ settings: st.getSettings(), defaults: core.DEFAULT_SETTINGS });
      if (method === 'PUT') {
        const s = st.putSettings(obj(body));
        return ok({ settings: s }, { action: 'hermes.workspace.settings', detail: `keys=${Object.keys(obj(body)).join(',')}` });
      }
    }
    if (a === 'cleanup' && method === 'POST') {
      if (!ws.mediaHome) return bad(409, 'Pembersihan belum aktif di server ini');
      const dryRun = obj(body).dryRun === true;
      const r = ws.cleanupMedia({ dryRun });
      if (dryRun) return ok({ deleted: 0, freedMb: 0, wouldDelete: r.count, wouldFreeMb: r.mb });
      return ok({ deleted: r.deleted, freedMb: r.freedMb });
    }
    if (a === 'storage' && method === 'GET') {
      const s = st.getSettings();
      const state = st.getState();
      const u = ws.mediaHome ? require('./hermes-media-cleanup').usage(ws.mediaHome) : { count: 0, mb: 0 };
      let camera = null;
      try {
        const c = ws.getCamera && ws.getCamera();
        if (c && typeof c.status === 'function') {
          const x = c.status();
          const bytes = x && x.storage && Number(x.storage.bytes);
          camera = {
            mb: Number.isFinite(bytes) ? Math.round((bytes / 1048576) * 10) / 10 : 0,
            count: x && x.storage && Number.isFinite(Number(x.storage.count)) ? Number(x.storage.count) : 0,
            retentionDays: typeof c.getSettings === 'function' ? Number((c.getSettings() || {}).retentionDays) || null : null,
          };
        }
      } catch (_) { camera = null; }
      return ok({
        hermesMediaMb: u.mb, hermesMediaCount: u.count, camera,
        lastCleanupAt: state.lastMediaCleanupAt || null, lastFreedMb: state.lastMediaCleanupFreed || 0,
        enabled: s.mediaCleanupEnabled, retentionDays: s.mediaRetentionDays, maxMb: s.mediaMaxMb,
      });
    }
    if (a === 'share') return share(ws, { method, b });
    if (a === 'push') return pushApi(ws, { method, b, body });
    if (a === 'gallery' && method === 'GET') {
      return ok(st.cameraList({ limit: Number(query.limit) || 60, before: Number(query.before) || undefined, type: query.type || undefined }));
    }

    if (a === 'goals') {
      if (!b) {
        if (method === 'GET') return ok({ goals: st.listGoals({ status: query.status, category: query.category }), categories: st.getSettings().categories });
        if (method === 'POST') {
          const g = st.addGoal(obj(body));
          if (g.cat_state === 'pending') ws.scheduleCategorise();
          return ok({ goal: g }, { action: 'hermes.workspace.goal.add', detail: `goal=${g.id} len=${g.title.length}` });
        }
      }
      const gid = id(b);
      if (gid == null) return bad(400, 'ID tidak valid');
      if (!c) {
        if (method === 'PATCH') {
          const p = obj(body);
          const g = st.updateGoal(gid, p);
          if (g.cat_state === 'pending') ws.scheduleCategorise();
          return ok({ goal: g }, { action: 'hermes.workspace.goal.update', detail: `goal=${gid} fields=${Object.keys(p).join(',')}` });
        }
        if (method === 'DELETE') {
          if (!st.deleteGoal(gid)) return bad(404, 'Goal tidak ditemukan');
          return ok({ ok: true }, { action: 'hermes.workspace.goal.delete', detail: `goal=${gid}` });
        }
      }
      if (c === 'tasks' && method === 'POST') {
        const t = st.addTask(gid, obj(body).title);
        return ok({ goal: st.getGoal(gid), task: t }, { action: 'hermes.workspace.task.add', detail: `task=${t.id} goal=${gid}` });
      }
    }

    if (a === 'tasks') {
      const tid = id(b);
      if (tid == null) return bad(400, 'ID tidak valid');
      if (method === 'PATCH') {
        const p = obj(body);
        return ok({ goal: st.updateTask(tid, p) }, { action: 'hermes.workspace.task.update', detail: `task=${tid} fields=${Object.keys(p).join(',')}` });
      }
      if (method === 'DELETE') {
        const g = st.deleteTask(tid);
        if (!g) return bad(404, 'Langkah tidak ditemukan');
        return ok({ goal: g }, { action: 'hermes.workspace.task.delete', detail: `task=${tid}` });
      }
    }

    if (a === 'ideas') {
      if (!b) {
        if (method === 'GET') return ok({ ideas: st.listIdeas({ category: query.category, search: query.q }), categories: st.getSettings().categories });
        if (method === 'POST') {
          const i = st.addIdea(obj(body));
          if (i.cat_state === 'pending') ws.scheduleCategorise();
          return ok({ idea: i }, { action: 'hermes.workspace.idea.add', detail: `idea=${i.id} len=${i.text.length}` });
        }
      }
      const iid = id(b);
      if (iid == null) return bad(400, 'ID tidak valid');
      if (!c) {
        if (method === 'PATCH') {
          const p = obj(body);
          const i = st.updateIdea(iid, p);
          if (i.cat_state === 'pending') ws.scheduleCategorise();
          return ok({ idea: i }, { action: 'hermes.workspace.idea.update', detail: `idea=${iid} fields=${Object.keys(p).join(',')}` });
        }
        if (method === 'DELETE') {
          if (!st.deleteIdea(iid)) return bad(404, 'Ide tidak ditemukan');
          return ok({ ok: true }, { action: 'hermes.workspace.idea.delete', detail: `idea=${iid}` });
        }
      }
      if (c === 'promote' && method === 'POST') {
        const r = st.promoteIdea(iid);
        if (r.goal.cat_state === 'pending') ws.scheduleCategorise();
        return ok(r, { action: 'hermes.workspace.idea.promote', detail: `idea=${iid} goal=${r.goal.id}` });
      }
    }
    return bad(404, 'Tidak ditemukan');
  } catch (e) {
    if (e && typeof e.status === 'number') return bad(e.status, e.message);
    return bad(500, 'Terjadi kesalahan pada server');
  }
}

/** GET share -> snapshot/skill status; POST share/skill -> install the opt-in Hermes skill (idempotent). */
async function share(ws, { method, b }) {
  const S = require('./hermes-workspace-share');
  const { client } = require('./hermes-webapp-client');
  const file = ws.share ? ws.share.file : null;
  if (!file) return { status: 404, body: { error: 'Berbagi belum aktif' } };
  const hasSkill = async () => {
    try {
      const r = await client().call({ method: 'GET', path: '/api/skills' });
      return r.status === 200 && Array.isArray(r.body) && r.body.some((s) => s.name === S.SKILL_NAME);
    } catch (_) { return null; }
  };
  if (!b && method === 'GET') {
    return { status: 200, body: { file, exists: require('fs').existsSync(file), skillName: S.SKILL_NAME, skillInstalled: await hasSkill() } };
  }
  if (b === 'skill' && method === 'POST') {
    ws.share.flushNow();
    if (await hasSkill()) return { status: 200, body: { ok: true, installed: true, already: true } };
    try {
      const r = await client().call({ method: 'POST', path: '/api/skills', body: { name: S.SKILL_NAME, content: S.skillContent(file), category: 'portal' } }, { internal: true });
      if (r.status >= 400) return { status: r.status, body: r.body };
      return { status: 200, body: { ok: true, installed: true }, audit: { action: 'hermes.workspace.share.skill', detail: `skill=${S.SKILL_NAME}` } };
    } catch (e) {
      return { status: e && e.status ? e.status : 502, body: { error: (e && e.message) || 'Gagal memasang skill' } };
    }
  }
  return { status: 405, body: { error: 'Method not allowed' } };
}

/** Web Push: GET -> {supported, publicKey, devices}; POST subscribe|unsubscribe|test. */
async function pushApi(ws, { method, b, body }) {
  if (!ws.push) return { status: 404, body: { error: 'Push belum aktif' } };
  const o = obj(body);
  if (method === 'GET' && !b) return { status: 200, body: { supported: true, publicKey: ws.push.publicKey(), devices: ws.push.count() } };
  if (method === 'POST' && b === 'subscribe') {
    ws.push.subscribe(o.subscription, o.ua);
    return { status: 200, body: { ok: true, devices: ws.push.count() }, audit: { action: 'hermes.workspace.push.subscribe', detail: `devices=${ws.push.count()}` } };
  }
  if (method === 'POST' && b === 'unsubscribe') {
    ws.push.unsubscribe(o.endpoint);
    return { status: 200, body: { ok: true, devices: ws.push.count() }, audit: { action: 'hermes.workspace.push.unsubscribe', detail: `devices=${ws.push.count()}` } };
  }
  if (method === 'POST' && b === 'test') {
    const r = await ws.push.notify({ title: 'Hermes', body: 'Tes notifikasi berhasil. Hermes akan mengabari tugas dan kejadian penting.', tag: 'hermes-test' });
    return { status: 200, body: r };
  }
  return { status: 405, body: { error: 'Method not allowed' } };
}

module.exports = { handle };

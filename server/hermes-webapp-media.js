'use strict';
// Cross-session media index for the portal Galeri: scans the newest sessions' transcripts (through the
// gateway API, read-only, internal routes of hermes-webapp-client) for local media files Hermes produced,
// so the gallery is not limited to the chat that happens to be open. Returns references only; the bytes
// are served (and path-checked) by /api/hermes/media as before.
const path = require('path');
const { hermesHome } = require('./hermes-conf');

const EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'],
  video: ['mp4', 'webm', 'ogv'],
  audio: ['mp3', 'ogg', 'opus', 'oga', 'wav', 'm4a', 'aac', 'flac'],
};
const KIND_OF = {};
for (const [k, list] of Object.entries(EXT)) for (const e of list) KIND_OF[e] = k;
const ALL = Object.keys(KIND_OF).join('|');
const WIN = new RegExp(`[A-Za-z]:[\\\\/][^\\s"'\`<>|,;)\\]]*?\\.(?:${ALL})\\b`, 'gi');

const norm = (p) => p.replace(/\\\\/g, '\\').replace(/\//g, '\\').toLowerCase();

/** Pure: local media refs (under `home`) mentioned in a text. */
function refsInText(text, home) {
  if (typeof text !== 'string' || !text) return [];
  const t = text.length > 300_000 ? text.slice(0, 300_000) : text;
  const root = norm(path.resolve(home));
  const out = [];
  for (const m of t.matchAll(WIN)) {
    const ref = m[0].replace(/\\\\/g, '\\');
    if (!norm(ref).startsWith(root + '\\') || ref.includes('..')) continue;
    if (!out.includes(ref)) out.push(ref);
  }
  return out;
}

function kindOf(ref) {
  const m = /\.([A-Za-z0-9]+)$/.exec(ref);
  return (m && KIND_OF[m[1].toLowerCase()]) || null;
}

async function mediaIndex(client, { sessions = 12, perSession = 120, max = 200, home = hermesHome() } = {}) {
  const list = await client.call({ method: 'GET', path: '/api/sessions', query: { limit: String(Math.min(30, sessions)) } }, { internal: true });
  const rows = list.status === 200 && list.body && Array.isArray(list.body.data) ? list.body.data : [];
  const items = [];
  const seen = new Set();
  let scanned = 0;
  for (const s of rows) {
    if (items.length >= max) break;
    const sid = s && typeof s.id === 'string' ? s.id : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(sid) || s.hidden) continue;
    let r;
    try {
      r = await client.call({ method: 'GET', path: `/api/sessions/${sid}/messages`, query: { limit: String(perSession), order: 'latest' } }, { internal: true });
    } catch (_) {
      continue;
    }
    scanned++;
    const msgs = r.status === 200 && r.body && Array.isArray(r.body.data) ? r.body.data : [];
    for (const m of msgs) {
      if (m.role !== 'tool' && m.role !== 'assistant') continue;
      const text = typeof m.content === 'string' ? m.content : '';
      for (const ref of refsInText(text, home)) {
        const key = norm(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          ref,
          name: path.win32.basename(ref),
          kind: kindOf(ref),
          sessionId: sid,
          sessionTitle: String(s.title || s.preview || '').slice(0, 80),
          ts: typeof m.timestamp === 'number' ? m.timestamp : null,
        });
        if (items.length >= max) break;
      }
    }
  }
  items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return { items, scanned };
}

module.exports = { mediaIndex, refsInText, kindOf };

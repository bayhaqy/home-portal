'use strict';
// Web Push for the Hermes Main chat (CommonJS). A phone/PC that subscribed gets a native notification
// even when the portal tab is closed (like Telegram/WhatsApp).
//  - VAPID keys are generated once and kept server-side in data/push-vapid.json (never sent anywhere
//    except the PUBLIC key to the page that subscribes).
//  - Subscriptions live in SQLite table push_subscriptions; dead endpoints (404/410) are dropped.
//  - Payloads are end-to-end encrypted by the push protocol; we still keep them short and let the owner
//    switch the text preview off (title only).
//  - Endpoints are validated: https + a known push-service host (no SSRF through a forged endpoint).
const fs = require('fs');
const path = require('path');

const HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.microsoft\.com$/];

function validEndpoint(ep) {
  if (typeof ep !== 'string' || ep.length > 700) return false;
  let u;
  try { u = new URL(ep); } catch (_) { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && HOSTS.some((re) => re.test(u.hostname));
}
const b64u = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16,200}$/.test(s);

function createPush({ db, dataDir, now = () => Date.now(), log = () => {}, webpush } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, ua TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, last_ok_at INTEGER, fails INTEGER NOT NULL DEFAULT 0)`);
  const wp = webpush || require('web-push');
  const keyFile = path.join(dataDir, 'push-vapid.json');
  let keys = null;
  function vapid() {
    if (keys) return keys;
    try { keys = JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch (_) { keys = null; }
    if (!keys || !keys.publicKey || !keys.privateKey) {
      keys = wp.generateVAPIDKeys();
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(keyFile, JSON.stringify(keys), { mode: 0o600 });
    }
    return keys;
  }
  const q = {
    upsert: db.prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, ua, created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, ua=excluded.ua, fails=0'),
    del: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
    all: db.prepare('SELECT * FROM push_subscriptions'),
    ok: db.prepare('UPDATE push_subscriptions SET last_ok_at = ?, fails = 0 WHERE endpoint = ?'),
    fail: db.prepare('UPDATE push_subscriptions SET fails = fails + 1 WHERE endpoint = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions'),
  };

  function subscribe(sub, ua) {
    const ep = sub && sub.endpoint;
    const k = sub && sub.keys;
    if (!validEndpoint(ep) || !k || !b64u(k.p256dh) || !b64u(k.auth)) { const e = new Error('Langganan push tidak valid'); e.status = 400; throw e; }
    if (q.count.get().n >= 20) { const e = new Error('Terlalu banyak perangkat terdaftar'); e.status = 409; throw e; }
    q.upsert.run(ep, k.p256dh, k.auth, String(ua || '').slice(0, 160), now());
    return { ok: true };
  }
  const unsubscribe = (endpoint) => { if (typeof endpoint === 'string') q.del.run(endpoint); return { ok: true }; };
  const count = () => q.count.get().n;

  /** payload: {title, body?, url?, tag?}. -> {sent, removed}. Never throws. */
  async function notify(payload) {
    const subs = q.all.all();
    if (!subs.length) return { sent: 0, removed: 0 };
    const k = vapid();
    const body = JSON.stringify({
      title: String(payload.title || 'Hermes').slice(0, 80),
      body: String(payload.body || '').slice(0, 220),
      url: typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/hermes',
      tag: String(payload.tag || 'hermes-main').slice(0, 40),
    });
    let sent = 0;
    let removed = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: { subject: (process.env.HOME_PUBLIC_ORIGIN || '').split(',')[0].trim() || 'https://localhost', publicKey: k.publicKey, privateKey: k.privateKey },
          TTL: 6 * 3600, urgency: 'normal', timeout: 10000,
        });
        sent++; q.ok.run(now(), s.endpoint);
      } catch (e) {
        const st = e && e.statusCode;
        if (st === 404 || st === 410) { q.del.run(s.endpoint); removed++; }
        else { q.fail.run(s.endpoint); if (s.fails >= 8) { q.del.run(s.endpoint); removed++; } log(`push failed (${st || 'net'})`); }
      }
    }));
    return { sent, removed };
  }

  return { publicKey: () => vapid().publicKey, subscribe, unsubscribe, count, notify, validEndpoint };
}

module.exports = { createPush, validEndpoint };

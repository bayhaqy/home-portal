// Broker-driven elevated restart (Stage 2).
// Protocol (server/elevated-broker.js): WS /pty + Authorization: Bearer <secret>;
// client -> {t:'spawn', shell, cols, rows}; server -> {t:'spawned',pid,elevated};
// stdout -> {t:'o',d}; input -> {t:'i',d}.
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const secret = fs.readFileSync(path.join(__dirname, '..', 'data', 'broker.secret'), 'utf8').trim();
const script = process.argv[2];
if (!script) { console.error('usage: node broker-restart.js "<cmd>"'); process.exit(1); }

const ws = new WebSocket('ws://127.0.0.1:3102/pty', { headers: { Authorization: `Bearer ${secret}` } });
let out = '';
ws.on('open', () => ws.send(JSON.stringify({ t: 'spawn', shell: 'cmd', cols: 200, rows: 50 })));
ws.on('message', (buf) => {
  const msg = JSON.parse(buf.toString());
  if (msg.t === 'spawned') {
    console.log('SPAWNED pid=%s elevated=%s', msg.pid, msg.elevated);
    setTimeout(() => ws.send(JSON.stringify({ t: 'i', d: script + '\r\n' })), 500);
    setTimeout(() => { console.log('--- OUT ---\n' + out); try { ws.close(); } catch (_) {} process.exit(0); }, 12000);
    return;
  }
  if (msg.t === 'o' && msg.d) out += msg.d;
  if (msg.t === 'error') console.error('BROKER ERROR ' + JSON.stringify(msg));
  if (msg.t === 'exit') { console.log('EXIT code=%s\n--- OUT ---\n%s', msg.code, out); process.exit(0); }
});
ws.on('error', (e) => { console.error('WS ERROR ' + e.message); process.exit(2); });
setTimeout(() => { console.log('--- OUT (hard timeout) ---\n' + out); process.exit(0); }, 15000);

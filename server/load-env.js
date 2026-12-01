'use strict';
// Minimal .env loader (no dependency). Real environment variables always win. Files, in order: .env.local, .env.
// Next also reads these at build time; this makes the same values visible to server.js and the ws modules.
const fs = require('fs');
const path = require('path');

for (const f of ['.env.local', '.env']) {
  let text;
  try {
    text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  } catch (_) {
    continue;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

'use strict';
// Installs the PINNED face models into tools/models/ (gitignored): YuNet detector + SFace embedder.
//   node scripts/install-face-models.js
// Each file is downloaded to a temp name, verified against its SHA-256 and only then moved into place.
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MODELS, modelsDir } = require('../server/camera-face-models');

const dest = modelsDir(path.join(__dirname, '..'));

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function download(url, file, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('too many redirects'));
    https.get(url, { headers: { 'user-agent': 'home-portal-installer' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), file, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const out = fs.createWriteStream(file);
      res.pipe(out);
      out.on('finish', () => out.close(resolve));
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}

(async () => {
  fs.mkdirSync(dest, { recursive: true });
  for (const [name, m] of Object.entries(MODELS)) {
    const target = path.join(dest, m.file);
    if (fs.existsSync(target) && sha256File(target) === m.sha256) { console.log(`${name}: already installed`); continue; }
    const tmp = target + '.part';
    console.log(`${name}: downloading (${m.license})...`);
    await download(m.url, tmp);
    const got = sha256File(tmp);
    if (got !== m.sha256) { fs.unlinkSync(tmp); throw new Error(`${name}: SHA-256 mismatch (${got})`); }
    fs.renameSync(tmp, target);
    console.log(`${name}: ok`);
  }
  console.log('Face models ready in tools/models/');
})().catch((e) => { console.error('Failed:', e.message); process.exit(1); });

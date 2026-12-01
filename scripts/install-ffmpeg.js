'use strict';
// Installs a PINNED Windows ffmpeg build into tools/ffmpeg/ (ffmpeg.exe + ffplay.exe, gitignored).
//   node scripts/install-ffmpeg.js
// Downloads into its own fresh directory, verifies SHA-256 (digest published by the GitHub release),
// extracts only bin/ffmpeg.exe and bin/ffplay.exe (the intercom plays audio through ffplay), then removes the download directory.
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const VERSION = '9.1';
const URL_ = 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip';
const SHA256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';

// Optional RNN noise model for ffmpeg's arnndn (camera setting 'Peredam bising server' > Kuat). Pinned by SHA-256.
const MODEL_URL = 'https://raw.githubusercontent.com/GregorR/rnnoise-models/master/somnolent-hogwash-2018-09-01/sh.rnnn';
const MODEL_SHA256 = '70bb6685eb0c2a1d18e2918dca3fbfbd39317010b1802eb1b6ea73a92f3fdec0';
const modelFile = path.join(__dirname, '..', 'tools', 'models', 'rnnoise-sh.rnnn');

const dest = path.join(__dirname, '..', 'tools', 'ffmpeg');
const BINS = ['ffmpeg.exe', 'ffplay.exe'];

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
      const h = crypto.createHash('sha256');
      res.on('data', (c) => h.update(c));
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(h.digest('hex'))));
      out.on('error', reject);
    }).on('error', reject);
  });
}

async function installModel() {
  if (fs.existsSync(modelFile)) return;
  fs.mkdirSync(path.dirname(modelFile), { recursive: true });
  const tmp = modelFile + '.part';
  const got = await download(MODEL_URL, tmp);
  if (got !== MODEL_SHA256) { fs.rmSync(tmp, { force: true }); throw new Error(`SHA-256 model tidak cocok (didapat ${got})`); }
  fs.renameSync(tmp, modelFile);
  console.log('Model peredam bising terpasang:', modelFile);
}

(async () => {
  try { await installModel(); } catch (e) { console.error('Model peredam bising dilewati:', e.message); }
  const missing = BINS.filter((b) => !fs.existsSync(path.join(dest, b)));
  if (!missing.length) { console.log('ffmpeg dan ffplay sudah terpasang di', dest); return; }
  const tmp = path.join(dest, `.dl-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const zip = path.join(tmp, 'ffmpeg.zip');
    console.log('Mengunduh ffmpeg', VERSION, '...');
    const got = await download(URL_, zip);
    if (got !== SHA256) throw new Error(`SHA-256 tidak cocok (didapat ${got})`);
    console.log('SHA-256 cocok. Mengekstrak', missing.join(', '), '...');
    for (const b of missing) {
      execFileSync(path.join(process.env.WINDIR || 'C:/Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp, '--strip-components=2', '*/bin/' + b], { stdio: 'inherit' });
      fs.renameSync(path.join(tmp, b), path.join(dest, b));
      console.log('Selesai:', path.join(dest, b));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error('Gagal:', e.message); process.exit(1); });

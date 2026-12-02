#!/usr/bin/env node
'use strict';
// Free text-to-image helper for the Hermes agent when no image provider is configured.
// Usage: node scripts/hermes-image.js "a ginger cat on a sofa" [--size 1024x1024]
// Downloads ONE image from image.pollinations.ai (the prompt text is the only data sent) into
// $HERMES_HOME/cache/images/ and prints a line `MEDIA:<absolute path>` that the portal chat shows inline
// with a download button. Fixed host, https only, size/time caps, content-type checked.
const fs = require('fs');
const path = require('path');
const { hermesHome } = require('../server/hermes-conf');

const MAX_BYTES = 15 * 1024 * 1024;
const args = process.argv.slice(2);
let size = '1024x1024';
const words = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--size' && args[i + 1]) size = args[++i];
  else words.push(args[i]);
}
const prompt = words.join(' ').trim().slice(0, 1500);
const m = /^(\d{3,4})x(\d{3,4})$/.exec(size);
if (!prompt || !m || +m[1] > 2048 || +m[2] > 2048) {
  console.error('usage: node scripts/hermes-image.js "prompt" [--size WxH, max 2048]');
  process.exit(2);
}

const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${m[1]}&height=${m[2]}&nologo=true&seed=${Date.now() % 100000}`;

async function once() {
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (r.status === 402) {
    // Free tier: 1 image every ~45 s per IP. Wait the advertised time and retry.
    const body = await r.text().catch(() => '');
    const wait = /Retry after (\d{1,3})s/i.exec(body);
    const e = new Error('free limit');
    e.waitMs = (wait ? Number(wait[1]) + 2 : 47) * 1000;
    throw e;
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[type];
  if (!ext) throw new Error(`unexpected content-type ${type || 'none'}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1000 || buf.length > MAX_BYTES) throw new Error(`unexpected size ${buf.length}`);
  return { buf, ext };
}

(async () => {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      const { buf, ext } = await once();
      const dir = path.join(hermesHome(), 'cache', 'images');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `gen-${Date.now()}${ext}`);
      fs.writeFileSync(file, buf);
      console.log(`MEDIA:${file}`);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, e && e.waitMs ? e.waitMs : 3000));
    }
  }
  console.error(`image generation failed: ${lastErr && lastErr.message}`);
  process.exit(1);
})();

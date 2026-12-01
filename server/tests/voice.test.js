'use strict';
// Run: node --test server/tests/voice.test.js
// Pure logic of Mode Suara (src/app/hermes/voice/*.ts): loaded through Node's native TypeScript stripping.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', '..', 'src', 'app', 'hermes', 'voice', f)).href);

test('cleanForSpeech: strips markdown, code, urls, markers, emoji', async () => {
  const { cleanForSpeech } = await load('text.ts');
  assert.equal(cleanForSpeech('## Judul\n- **Satu** item\n- dua `kode` item'), 'Judul. Satu item. dua kode item');
  assert.equal(cleanForSpeech('Lihat [dokumen ini](https://x.example/a?b=1) dan https://foo.bar/baz ya'), 'Lihat dokumen ini dan ya');
  assert.equal(cleanForSpeech('Hasil:\n```js\nconsole.log(1)\n```\nSelesai.'), 'Hasil:. Selesai.'.replace(':.', ':'));
  assert.equal(cleanForSpeech('Oke [[NEED_CREDENTIAL origin=https://a name=b]] silakan'), 'Oke silakan');
  assert.equal(cleanForSpeech('Siap 🎉 bos'), 'Siap bos');
  assert.equal(cleanForSpeech(''), '');
  assert.equal(cleanForSpeech(undefined), '');
  assert.equal(cleanForSpeech('| a | b |\n|---|---|\n| 1 | 2 |'), 'a, b. 1, 2');
});

test('SentenceChunker: emits sentences as they complete, keeps abbreviations and decimals', async () => {
  const { SentenceChunker } = await load('text.ts');
  const c = new SentenceChunker({ minChars: 5, firstMinChars: 5 });
  assert.deepEqual(c.push('Halo, apa kabar? Saya baik'), ['Halo, apa kabar?']);
  assert.deepEqual(c.push(' sekali hari ini. Harga 3.5 juta, kata Dr. Budi'), ['Saya baik sekali hari ini.']);
  assert.deepEqual(c.push(' kemarin.\n'), ['Harga 3.5 juta, kata Dr. Budi kemarin.']);
  assert.deepEqual(c.push('Sisa tanpa titik'), []);
  assert.deepEqual(c.flush(), ['Sisa tanpa titik']);
});

test('SentenceChunker: merges short sentences, first chunk may be short', async () => {
  const { SentenceChunker } = await load('text.ts');
  const c = new SentenceChunker({ minChars: 45, firstMinChars: 8 });
  assert.deepEqual(c.push('Oke siap. Sekarang saya jelaskan langkah pertama. '), ['Oke siap.']);
  assert.deepEqual(c.push('Lalu langkah kedua. Terakhir selesai. '), ['Sekarang saya jelaskan langkah pertama. Lalu langkah kedua.']);
  assert.deepEqual(c.flush(), ['Terakhir selesai.']);
});

test('SentenceChunker: never speaks code fences or half-streamed markers', async () => {
  const { SentenceChunker } = await load('text.ts');
  const c = new SentenceChunker({ minChars: 3, firstMinChars: 3 });
  assert.deepEqual(c.push('Ini kodenya. ```py\nprint(1)\nprint(2) '), ['Ini kodenya.']);
  assert.deepEqual(c.push('\n``` Sudah ya. '), ['Sudah ya.']);
  assert.deepEqual(c.push('Catat [[IDEA_ADD text=bel'), []);
  assert.deepEqual(c.push('i susu]] beres. '), ['Catat beres.']);
  assert.deepEqual(c.flush(), []);
});

test('SentenceChunker: splits very long sentences under maxChars', async () => {
  const { SentenceChunker } = await load('text.ts');
  const c = new SentenceChunker({ maxChars: 60, minChars: 5, firstMinChars: 5 });
  const long = Array.from({ length: 30 }, (_, i) => `kata${i}`).join(' ') + '.';
  const out = c.push(long + ' ').concat(c.flush());
  assert.ok(out.length >= 3);
  for (const p of out) assert.ok(p.length <= 60, p);
  assert.equal(out.join(' ').replace(/\s+/g, ' '), long);
});

test('remainderToSpeak: no double speaking of streamed text', async () => {
  const { remainderToSpeak } = await load('text.ts');
  assert.equal(remainderToSpeak('', 'Halo dunia.'), 'Halo dunia.');
  assert.equal(remainderToSpeak('Halo ', 'Halo dunia.'), 'dunia.');
  assert.equal(remainderToSpeak('Halo dunia.', 'Halo dunia.'), '');
  assert.equal(remainderToSpeak('Saya cek dulu.\n', '**Hasil** akhirnya 5.'), '**Hasil** akhirnya 5.');
  assert.equal(remainderToSpeak('Sebentar.\nHasilnya 5.', 'Hasilnya 5.'), '');
  assert.equal(remainderToSpeak('x', ''), '');
});

test('wantsLook detects camera requests', async () => {
  const { wantsLook } = await load('text.ts');
  assert.equal(wantsLook('coba lihat ini apa'), true);
  assert.equal(wantsLook('tolong perhatikan tulisannya'), true);
  assert.equal(wantsLook('jam berapa sekarang'), false);
});

test('turn state machine: full conversation loop and barge-in', async () => {
  const m = await load('machine.ts');
  let s = m.initialState;
  s = m.reduce(s, { type: 'START' });
  assert.equal(s.phase, 'listening');
  s = m.reduce(s, { type: 'HEARING', on: true });
  assert.equal(s.hearing, true);
  s = m.reduce(s, { type: 'UTTERANCE_SENT' });
  assert.deepEqual([s.phase, s.runActive, s.hearing], ['thinking', true, false]);
  s = m.reduce(s, { type: 'SPEAK_START' });
  assert.equal(s.phase, 'speaking');
  assert.equal(m.sendModeFor(s), 'interrupt');
  s = m.reduce(s, { type: 'SPEAK_IDLE' }); // tts drained but run still going
  assert.equal(s.phase, 'thinking');
  assert.equal(m.sendModeFor(s), 'steer');
  s = m.reduce(s, { type: 'SPEAK_START' });
  s = m.reduce(s, { type: 'RUN_END' });
  assert.equal(s.phase, 'speaking');
  assert.equal(m.sendModeFor(s), 'auto');
  s = m.reduce(s, { type: 'SPEAK_IDLE' });
  assert.equal(s.phase, 'listening');
  // barge-in
  s = m.reduce(s, { type: 'UTTERANCE_SENT' });
  s = m.reduce(s, { type: 'SPEAK_START' });
  s = m.reduce(s, { type: 'BARGE_IN' });
  assert.deepEqual([s.phase, s.hearing], ['thinking', true]);
  assert.equal(m.reduce(m.reduce(m.initialState, { type: 'START' }), { type: 'BARGE_IN' }).phase, 'listening');
  s = m.reduce(s, { type: 'STOP' });
  assert.equal(s.phase, 'idle');
  // idle ignores stray events
  assert.equal(m.reduce(m.initialState, { type: 'UTTERANCE_SENT' }).phase, 'idle');
});

test('recognizer / barge gating', async () => {
  const m = await load('machine.ts');
  const base = { phase: 'listening', muted: false, runActive: false, hearing: false };
  assert.equal(m.recognizerShouldRun(base, 'level'), true);
  assert.equal(m.recognizerShouldRun({ ...base, muted: true }, 'level'), false);
  assert.equal(m.recognizerShouldRun({ ...base, phase: 'speaking' }, 'level'), false);
  assert.equal(m.recognizerShouldRun({ ...base, phase: 'speaking' }, 'headphones'), true);
  assert.equal(m.recognizerShouldRun({ ...base, phase: 'idle' }, 'level'), false);
  assert.equal(m.levelBargeActive({ ...base, phase: 'speaking' }, 'level'), true);
  assert.equal(m.levelBargeActive({ ...base, phase: 'speaking' }, 'off'), false);
  assert.equal(m.levelBargeActive(base, 'level'), false);
});

test('Endpointer: detects speech start/end, ignores blips, adapts to noise floor', async () => {
  const { Endpointer, rmsFromBytes, bargeThreshold } = await load('vad.ts');
  const e = new Endpointer({ silenceMs: 500, minSpeechMs: 100, minLevel: 0.03 });
  let t = 0;
  const run = (level, ms) => {
    const ev = [];
    for (let i = 0; i < ms / 20; i++) {
      const r = e.update(level, (t += 20));
      if (r) ev.push(r);
    }
    return ev;
  };
  assert.deepEqual(run(0.005, 1000), []);
  assert.deepEqual(run(0.2, 40), []); // blip shorter than minSpeechMs
  assert.deepEqual(run(0.005, 200), []);
  assert.deepEqual(run(0.2, 600), ['start']);
  assert.deepEqual(run(0.005, 300), []); // pause shorter than silenceMs
  assert.deepEqual(run(0.2, 200), []);
  assert.deepEqual(run(0.005, 700), ['end']);
  // noisy room: floor rises, so a modest level no longer counts
  const n = new Endpointer({ minLevel: 0.02, ratio: 3 });
  for (let i = 0; i < 200; i++) n.update(0.05, i * 20);
  assert.ok(n.threshold > 0.1, String(n.threshold));
  assert.equal(rmsFromBytes([128, 128, 128]), 0);
  assert.ok(Math.abs(rmsFromBytes([255, 1, 255, 1]) - 0.99) < 0.02);
  assert.ok(bargeThreshold(100) < bargeThreshold(50) && bargeThreshold(50) < bargeThreshold(0));
  assert.equal(bargeThreshold(NaN), bargeThreshold(50));
});

test('silenceTimeoutFor adapts to the utterance', async () => {
  const { silenceTimeoutFor, isRealSpeech } = await load('vad.ts');
  assert.ok(silenceTimeoutFor('tolong carikan dan', 1000) > 1000);
  assert.ok(silenceTimeoutFor('jam berapa sekarang?', 1000) < 1000);
  assert.equal(silenceTimeoutFor('', 1000), 1000);
  assert.equal(silenceTimeoutFor('x', 99999) <= 3000 * 1.2 + 1, true);
  assert.equal(isRealSpeech('ya'), false);
  assert.equal(isRealSpeech('tunggu dulu'), true);
});

test('parseSettings: defaults, clamping, garbage input', async () => {
  const { parseSettings, DEFAULT_SETTINGS } = await load('settings.ts');
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings('{not json'), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings(JSON.stringify([1, 2])), DEFAULT_SETTINGS);
  const s = parseSettings({ rate: 99, pitch: -1, silenceMs: 5, bargeMode: 'nope', lang: 'en-US', cameraSource: 'server', speakTools: 'yes', bargeSensitivity: 33.4 });
  assert.equal(s.rate, 1.6);
  assert.equal(s.pitch, 0.5);
  assert.equal(s.silenceMs, 500);
  assert.equal(s.bargeMode, DEFAULT_SETTINGS.bargeMode);
  assert.equal(s.lang, 'en-US');
  assert.equal(s.cameraSource, 'server');
  assert.equal(s.speakTools, true);
  assert.equal(s.bargeSensitivity, 33);
  assert.equal(parseSettings({ lang: '<script>' }).lang, DEFAULT_SETTINGS.lang);
});

test('toolHint / fillerPhrase', async () => {
  const { toolHint, fillerPhrase } = await load('tool-hint.ts');
  assert.equal(toolHint('browser_exec'), 'membuka browser');
  assert.equal(toolHint('web_search'), 'membuka browser'); // browser rule first by design: "web"
  assert.equal(toolHint(''), 'bekerja');
  assert.match(fillerPhrase('membuka browser', 0), /membuka browser/);
  assert.match(fillerPhrase('bekerja', 0), /kerjakan/);
  assert.ok(fillerPhrase('x', 1) && fillerPhrase('x', 5));
});

'use strict';
// Run: node --test server/tests/camera-talk.test.js
// Pure logic for the camera intercom + the server-mic denoise filter: framing, jitter buffer, caps,
// session clock, settings clamping, ffplay/ffmpeg argument building.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../camera-talk-core');
const A = require('../camera-audio');
const { cleanSettings, DEFAULTS } = require('../camera');

const pcm = (ms, fill = 1) => { const b = Buffer.alloc(ms * T.BYTES_PER_MS); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(fill, i); return b; };

test('framing: encode/decode round trip and rejects bad messages', () => {
  const body = pcm(40, 1234);
  const msg = T.encodeFrame(7, body);
  assert.equal(msg.length, T.HEADER_BYTES + body.length);
  const f = T.decodeFrame(msg);
  assert.equal(f.seq, 7);
  assert.ok(f.pcm.equals(body));
  assert.equal(T.decodeFrame(Buffer.alloc(0)), null);
  assert.equal(T.decodeFrame(Buffer.alloc(5)), null); // header only
  const wrongType = Buffer.from(msg); wrongType[0] = 9;
  assert.equal(T.decodeFrame(wrongType), null);
  assert.equal(T.decodeFrame(msg.subarray(0, msg.length - 1)), null); // odd sample bytes
  assert.equal(T.decodeFrame(Buffer.alloc(T.MAX_MSG_BYTES + 2, 1)), null); // over the size cap
  assert.equal(T.decodeFrame(T.encodeFrame(2 ** 32 + 5, body)).seq, 5); // seq wraps as u32
});

test('floatToPcm16 clips and scales', () => {
  const b = T.floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
  assert.deepEqual([0, 2, 4, 6, 8, 10].map((o) => b.readInt16LE(o)), [0, 32767, -32768, 32767, -32768, 16384]);
});

test('JitterBuffer: waits for prefill, then paces at real time', () => {
  const jb = new T.JitterBuffer({ prefillMs: 80 });
  jb.push(0, pcm(40));
  assert.equal(jb.drain(0), null); // 40 ms < prefill
  jb.push(1, pcm(40));
  assert.equal(jb.drain(1000), null); // starts the clock: nothing due yet
  const a = jb.drain(1020); // 20 ms later
  assert.equal(a.length, 20 * T.BYTES_PER_MS);
  const b = jb.drain(1060);
  assert.equal(b.length, 40 * T.BYTES_PER_MS);
});

test('JitterBuffer: drops late/duplicate sequence numbers and counts losses', () => {
  const jb = new T.JitterBuffer();
  assert.equal(jb.push(5, pcm(20)), true);
  assert.equal(jb.push(5, pcm(20)), false);
  assert.equal(jb.push(4, pcm(20)), false);
  assert.equal(jb.push(8, pcm(20)), true);
  assert.deepEqual({ late: jb.stats.late, lost: jb.stats.lost }, { late: 2, lost: 2 });
});

test('JitterBuffer: underrun re-buffers instead of bursting; backlog is trimmed to keep latency bounded', () => {
  const jb = new T.JitterBuffer({ prefillMs: 60, maxMs: 300, keepMs: 100 });
  jb.push(0, pcm(60));
  jb.drain(0);
  const out = jb.drain(500); // far more due than queued
  assert.equal(out.length, 60 * T.BYTES_PER_MS);
  assert.equal(jb.stats.underruns, 1);
  assert.equal(jb.drain(520), null); // re-buffering
  for (let i = 1; i <= 20; i++) jb.push(i, pcm(40)); // 800 ms arrives at once
  assert.ok(jb.queued <= 300 * T.BYTES_PER_MS);
  assert.ok(jb.stats.dropped > 0);
  assert.equal(jb.queued % 2, 0); // never splits a sample
});

test('RateCap: real-time audio passes, a flood is refused, tokens refill', () => {
  const cap = new T.RateCap();
  let t = 1000;
  for (let i = 0; i < 100; i++) { assert.equal(cap.allow(1280, t), true); t += 40; } // 4 s of real-time audio
  const flood = new T.RateCap();
  let refused = 0;
  for (let i = 0; i < 200; i++) if (!flood.allow(3200, 5000)) refused++; // 640 KB in one instant
  assert.ok(refused > 150);
  assert.equal(flood.allow(3200, 5000 + 2000), true); // 2 s later it has refilled
});

test('SessionClock: 10 minutes, warning before the end, renew until the hard cap', () => {
  const c = new T.SessionClock(0);
  assert.equal(c.state(0), 'ok');
  assert.equal(c.state(T.SESSION_MS - T.WARN_MS + 1), 'warn');
  assert.equal(c.state(T.SESSION_MS), 'expired');
  assert.equal(c.renew(T.SESSION_MS - 5000), true);
  assert.equal(c.state(T.SESSION_MS + 1000), 'ok');
  assert.equal(c.renew(T.HARD_MS - 1000), false); // would run past one hour
  assert.equal(c.state(T.HARD_MS + 1), 'expired');
});

test('makeChime: short, quiet, no clipping', () => {
  const c = T.makeChime();
  assert.ok(c.length > 0 && c.length < 0.5 * T.RATE * 2);
  let peak = 0;
  for (let i = 0; i < c.length; i += 2) peak = Math.max(peak, Math.abs(c.readInt16LE(i)));
  assert.ok(peak > 3000 && peak < 0.4 * 32768);
});

test('buildPlayArgs: raw PCM from stdin, no window, volume clamped to 0..100 %', () => {
  const a = T.buildPlayArgs({ volume: 60 });
  assert.ok(a.includes('-nodisp') && a.includes('-autoexit'));
  assert.equal(a[a.indexOf('-i') + 1], 'pipe:0');
  assert.equal(a[a.indexOf('-sample_rate') + 1], '16000');
  assert.equal(a[a.indexOf('-af') + 1], 'volume=0.60');
  assert.equal(T.buildPlayArgs({ volume: 900 })[T.buildPlayArgs({ volume: 900 }).indexOf('-af') + 1], 'volume=1.00');
  assert.equal(T.buildPlayArgs({ volume: -5 })[T.buildPlayArgs({ volume: -5 }).indexOf('-af') + 1], 'volume=0.00');
  assert.equal(T.buildPlayArgs({ volume: 'x' })[T.buildPlayArgs({ volume: 'x' }).indexOf('-af') + 1], 'volume=0.60');
});

test('settings: talk fields are validated and clamped, defaults are private', () => {
  assert.equal(DEFAULTS.talk, false);
  assert.equal(DEFAULTS.talkChime, true);
  assert.equal(DEFAULTS.audioFilter, 'off');
  const s = cleanSettings({ talk: 'yes', talkChime: false, talkVolume: 400, audioFilter: 'rm -rf' });
  assert.equal(s.talk, false); // only a real boolean true enables it
  assert.equal(s.talkChime, false);
  assert.equal(s.talkVolume, 100);
  assert.equal(s.audioFilter, 'off');
  assert.equal(cleanSettings({ talk: true, talkVolume: -3, audioFilter: 'strong' }).talkVolume, 0);
  assert.equal(cleanSettings({ talk: true, audioFilter: 'strong' }).audioFilter, 'strong');
  assert.equal(cleanSettings({ talkVolume: 'abc' }).talkVolume, DEFAULTS.talkVolume);
});

test('buildAudioFilter: off is empty, light/strong are single comma chains, model path is escaped', () => {
  assert.equal(A.buildAudioFilter('off'), '');
  assert.equal(A.buildAudioFilter('bogus'), '');
  const light = A.buildAudioFilter('light');
  assert.match(light, /^highpass=.*,afftdn=/);
  const strong = A.buildAudioFilter('strong');
  assert.ok(!strong.includes('arnndn') && strong.includes('agate'));
  const withModel = A.buildAudioFilter('strong', { model: 'C:\\Tools\\me\\m.rnnn' });
  assert.ok(withModel.includes('arnndn=m=C\\:/Tools/me/m.rnnn'));
  assert.ok(!/[ ;[\]]/.test(withModel));
});

test('buildFfmpegArgs: the filter sits before the recording/PCM split (one process, one chain)', () => {
  const base = { device: 'Cam', audioDevice: 'Mic', udpPort: 5000, profile: 1, fps: 8, liveWidth: 640, segSec: 4, segStart: 1, segPattern: 'seg_%06d.ts' };
  const off = A.buildFfmpegArgs(base);
  const on = A.buildFfmpegArgs({ ...base, audioFilter: A.buildAudioFilter('light') });
  const g = (a) => a[a.indexOf('-filter_complex') + 1];
  assert.ok(g(off).includes('[0:a]asplit=2'));
  assert.ok(g(on).includes('[0:a]highpass=f=90,afftdn=nr=12:nf=-45:tn=1,asplit=2'));
  assert.equal(on.filter((x) => x === '-filter_complex').length, 1);
  // no audio -> no audio filter even when one is configured
  assert.ok(!g(A.buildFfmpegArgs({ ...base, audioDevice: null, audioFilter: 'highpass=f=90' })).includes('highpass'));
});

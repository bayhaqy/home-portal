'use strict';
// Run: node --test server/tests/camera-audio.test.js
// Pure logic for the camera microphone: device parsing, level math, sound trigger, ffmpeg args, settings clamping.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../camera-audio');
const { cleanSettings, DEFAULTS } = require('../camera');

const NEW_FMT = `[in#0 @ 0000] "FaceTime HD Camera" (video)
[in#0 @ 0000]   Alternative name "@device_pnp_x"
[in#0 @ 0000] "ByteCast VirtualCamera1" (none)
[in#0 @ 0000]   Alternative name "@device_sw_x"
[in#0 @ 0000] "Internal Microphone (Cirrus Logic CS4208 (AB 123))" (audio)
[in#0 @ 0000]   Alternative name "@device_cm_x"
[in#0 @ 0000] "ByteCast VirtualAudio" (none)
Error opening input file dummy.`;

const OLD_FMT = `[dshow @ 000] DirectShow video devices (some may be both video and audio devices)
[dshow @ 000]  "Integrated Camera"
[dshow @ 000]     Alternative name "@device_pnp_y"
[dshow @ 000] DirectShow audio devices
[dshow @ 000]  "Microphone Array (Realtek)"
[dshow @ 000]     Alternative name "@device_cm_y"
[dshow @ 000]  "Stereo Mix (Realtek)"`;

test('parseDshowDevices: new format keeps real audio/video, drops (none) virtual entries', () => {
  const d = A.parseDshowDevices(NEW_FMT);
  assert.deepEqual(d.video, ['FaceTime HD Camera']);
  assert.deepEqual(d.audio, ['Internal Microphone (Cirrus Logic CS4208 (AB 123))']);
});

test('parseDshowDevices: legacy section format and garbage input', () => {
  const d = A.parseDshowDevices(OLD_FMT);
  assert.deepEqual(d.video, ['Integrated Camera']);
  assert.deepEqual(d.audio, ['Microphone Array (Realtek)', 'Stereo Mix (Realtek)']);
  assert.deepEqual(A.parseDshowDevices(null), { video: [], audio: [] });
  assert.deepEqual(A.parseDshowDevices('nothing here'), { video: [], audio: [] });
});

test('pickAudioDevice: honours a present choice, prefers real microphones, null when none', () => {
  const list = ['Stereo Mix (Realtek)', 'Microphone Array (Realtek)', 'VB-Audio Virtual Cable'];
  assert.equal(A.pickAudioDevice(list, 'VB-Audio Virtual Cable'), 'VB-Audio Virtual Cable');
  assert.equal(A.pickAudioDevice(list, 'gone'), 'Microphone Array (Realtek)');
  assert.equal(A.pickAudioDevice(list, ''), 'Microphone Array (Realtek)');
  assert.equal(A.pickAudioDevice([], ''), null);
  assert.equal(A.pickAudioDevice(['bad:name'], 'bad:name'), null); // colon would break video=..:audio=..
});

function pcm(amp, n = 640) {
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin(i / 3)), i * 2);
  return b;
}

test('rmsDb: silence floor, full-scale ~ -3 dB, louder is higher', () => {
  assert.equal(A.rmsDb(Buffer.alloc(1280)), A.FLOOR_DB);
  assert.equal(A.rmsDb(Buffer.alloc(0)), A.FLOOR_DB);
  const loud = A.rmsDb(pcm(1));
  assert.ok(loud > -4 && loud < -2, `loud ${loud}`);
  assert.ok(A.rmsDb(pcm(0.1)) < A.rmsDb(pcm(0.5)));
  assert.ok(Math.abs(A.rmsDb(pcm(0.1)) - -23) < 1.5);
});

test('levelFraction maps -60..0 dB to 0..1 and survives junk', () => {
  assert.equal(A.levelFraction(-90), 0);
  assert.equal(A.levelFraction(0), 1);
  assert.equal(A.levelFraction(-30), 0.5);
  assert.equal(A.levelFraction(NaN), 0);
});

test('LevelMeter jumps up instantly and decays over time', () => {
  const m = new A.LevelMeter();
  assert.equal(m.push(-20, 1000), -20);
  assert.equal(m.push(-80, 1400), -30); // 0.4 s * 25 dB/s
  assert.equal(m.push(-10, 1500), -10);
  m.reset();
  assert.equal(m.db, A.FLOOR_DB);
});

test('SoundTrigger: short blips are ignored, sustained sound hits, cooldown blocks restarts', () => {
  const t = new A.SoundTrigger({ thresholdDb: -30, cooldownMs: 10000, sustainMs: 200 });
  t.feed(-10, 1000);
  assert.equal(t.hit(1000, false), false); // a single blip is not enough
  t.feed(-12, 1100);
  t.feed(-11, 1250);
  assert.equal(t.hit(1250, false), true); // sustained >= 200 ms
  t.feed(-60, 1300);
  assert.equal(t.hit(1900, false), false); // loudness is over (hold expired)
  assert.equal(t.hit(1300, true), true); // but within the hold window a running clip stays alive
  t.ended(2000);
  t.feed(-10, 2100);
  t.feed(-10, 2400);
  assert.equal(t.hit(2400, false), false); // cooldown
  t.feed(-10, 12100);
  t.feed(-10, 12400);
  assert.equal(t.hit(12400, false), true); // after cooldown
});

test('SoundTrigger: below threshold never hits; configure + reset', () => {
  const t = new A.SoundTrigger();
  for (let i = 0; i < 20; i++) t.feed(-50, i * 100);
  assert.equal(t.hit(2000, false), false);
  t.configure({ thresholdDb: -55 });
  for (let i = 0; i < 6; i++) t.feed(-50, 3000 + i * 100);
  assert.equal(t.hit(3500, false), true);
  t.reset();
  assert.equal(t.hit(3500, false), false);
});

const base = { device: 'FaceTime HD Camera', profile: 0, fps: 8, liveWidth: 640, segSec: 2, segStart: 5, segPattern: 'C:/x/seg_%06d.ts' };

test('buildFfmpegArgs: no audio device -> exactly the old video-only graph, no audio outputs', () => {
  const a = A.buildFfmpegArgs(base);
  assert.ok(a.includes('video=FaceTime HD Camera'));
  assert.ok(!a.join(' ').includes('aac'));
  assert.ok(!a.join(' ').includes('udp://'));
  assert.ok(!a.join(' ').includes('[0:a]'));
});

test('buildFfmpegArgs: audio on -> one dshow input with both devices, AAC in segments, PCM over loopback udp', () => {
  const a = A.buildFfmpegArgs({ ...base, audioDevice: 'Internal Microphone', udpPort: 40123 });
  const s = a.join(' ');
  assert.equal(a.filter((x) => x === '-i').length, 1); // single process, single input
  assert.ok(s.includes('video=FaceTime HD Camera:audio=Internal Microphone'));
  assert.ok(s.includes('-c:a aac'));
  assert.ok(s.includes('udp://127.0.0.1:40123?pkt_size=1280'));
  assert.ok(a.indexOf('C:/x/seg_%06d.ts') < a.findIndex((x) => x.startsWith('udp://'))); // segments output precedes pcm output
  // audio requested but no port -> falls back to video-only (never half-configured)
  assert.ok(!A.buildFfmpegArgs({ ...base, audioDevice: 'Mic' }).join(' ').includes('aac'));
});

test('cleanSettings: audio is off by default and strictly clamped', () => {
  assert.equal(DEFAULTS.audio, false);
  assert.equal(DEFAULTS.soundTrigger, false);
  assert.equal(cleanSettings({}).audio, false);
  assert.equal(cleanSettings({ audio: 'yes' }).audio, false); // only boolean true enables
  assert.equal(cleanSettings({ audio: true }).audio, true);
  const s = cleanSettings({ soundThresholdDb: 5, soundCooldownSec: 1, soundTrigger: 1, audioDevice: 'a:b' });
  assert.equal(s.soundThresholdDb, -10);
  assert.equal(s.soundCooldownSec, 5);
  assert.equal(s.soundTrigger, false);
  assert.equal(s.audioDevice, '');
  const t = cleanSettings({ soundThresholdDb: -999, soundCooldownSec: 99999, audioDevice: '  Internal Microphone  ' });
  assert.equal(t.soundThresholdDb, -70);
  assert.equal(t.soundCooldownSec, 600);
  assert.equal(t.audioDevice, 'Internal Microphone');
  assert.equal(cleanSettings({ audioDevice: 'x"y' }, { ...DEFAULTS, audioDevice: 'keep' }).audioDevice, 'keep');
});

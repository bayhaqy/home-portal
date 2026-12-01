'use strict';
// Pure logic for the camera intercom ("Bicara ke laptop"): framing, jitter buffer, caps, settings, ffplay args.
// No I/O so it is unit-testable (server/tests/camera-talk.test.js). The browser imports FRAME helpers from here too.
//
// Wire format (WebSocket /ws/camera-talk, browser -> server, binary):  [u8 0x01][u32 BE seq][s16le mono 16 kHz samples]
// Text JSON both ways carries control only: {t:'hello'|'renew'|'stop'|'ping'} / {t:'ready'|'expiring'|'ended'|'error'|'pong'}.

const RATE = 16000; // mono s16le
const BYTES_PER_MS = (RATE * 2) / 1000; // 32
const FRAME_MS = 20;
const FRAME_BYTES = FRAME_MS * BYTES_PER_MS; // 640
const HEADER_BYTES = 5;
const MSG_TYPE_PCM = 1;
const MAX_MSG_BYTES = HEADER_BYTES + 100 * BYTES_PER_MS; // a message carries at most 100 ms
const MAX_BYTES_PER_SEC = 40000; // 32 000 is real time; 25 % headroom
const BURST_BYTES = 80000; // 2.5 s of audio may arrive in a burst (network hiccup) before the bucket empties
const SESSION_MS = 10 * 60 * 1000; // one talk session; the talker must renew
const WARN_MS = 30 * 1000; // "expiring" notice this long before the end
const HARD_MS = 60 * 60 * 1000; // renewals stop after one hour in total
const IDLE_MS = 2 * 60 * 1000; // an open session with no audio at all for this long ends (push-to-talk idle)
const CHIME_GAP_MS = 30 * 1000; // the chime sounds when talking starts after at least this much silence
const TALKING_MS = 1500; // 'is talking' = audio frames within this window

const clampInt = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

/** Settings patch for the intercom (the camera settings manager merges this). Pure. */
function cleanTalk(p, base) {
  const out = {};
  if ('talk' in p) out.talk = p.talk === true;
  if ('talkChime' in p) out.talkChime = p.talkChime === true;
  if ('talkVolume' in p) out.talkVolume = clampInt(p.talkVolume, 0, 100, base.talkVolume);
  return out;
}

/** Build one PCM message. */
function encodeFrame(seq, pcm) {
  const out = Buffer.allocUnsafe(HEADER_BYTES + pcm.length);
  out[0] = MSG_TYPE_PCM;
  out.writeUInt32BE(seq >>> 0, 1);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length).copy(out, HEADER_BYTES);
  return out;
}

/** Parse one PCM message; null when it is malformed or over the size cap. */
function decodeFrame(buf) {
  if (!buf || buf.length <= HEADER_BYTES || buf.length > MAX_MSG_BYTES) return null;
  if (buf[0] !== MSG_TYPE_PCM) return null;
  const n = buf.length - HEADER_BYTES;
  if (n % 2) return null;
  return { seq: buf.readUInt32BE(1), pcm: buf.subarray(HEADER_BYTES) };
}

/** Float32 [-1,1] -> s16le Buffer (browser side helper, also used by tests). */
function floatToPcm16(f32) {
  const out = Buffer.allocUnsafe(f32.length * 2);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), i * 2);
  }
  return out;
}

/**
 * Receive-side jitter buffer. push(seq, pcm) as messages arrive; drain(now) (called every ~10-20 ms) returns the
 * PCM that is due, paced against the wall clock at exactly 16 kHz. Playback starts once `prefillMs` is queued; an
 * underrun re-buffers instead of playing silence; a backlog above `maxMs` drops the oldest audio so the delay never
 * keeps growing. Duplicate/late sequence numbers are dropped.
 */
class JitterBuffer {
  constructor(o = {}) {
    this.prefillBytes = Math.round((o.prefillMs ?? 80) * BYTES_PER_MS);
    this.maxBytes = Math.round((o.maxMs ?? 400) * BYTES_PER_MS);
    this.keepBytes = Math.round((o.keepMs ?? 160) * BYTES_PER_MS);
    this.reset();
  }

  reset() {
    this.q = [];
    this.queued = 0;
    this.last = -1;
    this.started = false;
    this.t0 = 0;
    this.sent = 0;
    this.stats = { late: 0, lost: 0, dropped: 0, underruns: 0 };
  }

  push(seq, pcm) {
    if (this.last >= 0) {
      if (seq <= this.last) { this.stats.late++; return false; }
      if (seq > this.last + 1) this.stats.lost += seq - this.last - 1;
    }
    this.last = seq;
    this.q.push(pcm);
    this.queued += pcm.length;
    if (this.queued > this.maxBytes) {
      // too far behind: keep only the newest `keepMs`
      let drop = this.queued - this.keepBytes;
      drop -= drop % 2;
      this.stats.dropped += drop;
      this.take(drop);
    }
    return true;
  }

  take(n) {
    const parts = [];
    let need = n;
    while (need > 0 && this.q.length) {
      const h = this.q[0];
      if (h.length <= need) { parts.push(h); need -= h.length; this.q.shift(); }
      else { parts.push(h.subarray(0, need)); this.q[0] = h.subarray(need); need = 0; }
    }
    const out = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    this.queued -= out.length;
    return out;
  }

  /** PCM due at `now` (ms) or null. */
  drain(now) {
    if (!this.started) {
      if (this.queued < this.prefillBytes) return null;
      this.started = true;
      this.t0 = now;
      this.sent = 0;
    }
    let due = Math.floor(((now - this.t0) * BYTES_PER_MS) / 2) * 2 - this.sent;
    if (due <= 0) return null;
    if (due > this.queued) {
      // underrun: play what is left, then re-buffer
      const out = this.queued ? this.take(this.queued - (this.queued % 2)) : null;
      this.stats.underruns++;
      this.started = false;
      return out && out.length ? out : null;
    }
    due -= due % 2;
    this.sent += due;
    return this.take(due);
  }
}

/** Token bucket on incoming bytes: allow(bytes, now) is false once the talker sends faster than the cap. */
class RateCap {
  constructor(perSec = MAX_BYTES_PER_SEC, burst = BURST_BYTES) {
    this.perSec = perSec;
    this.burst = burst;
    this.tokens = burst;
    this.at = 0;
  }

  allow(bytes, now) {
    if (this.at) this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.perSec);
    this.at = now;
    if (bytes > this.tokens) return false;
    this.tokens -= bytes;
    return true;
  }
}

/** Session length policy: 10 minutes, renewable until the one-hour hard cap. */
class SessionClock {
  constructor(now, o = {}) {
    this.sessionMs = o.sessionMs ?? SESSION_MS;
    this.warnMs = o.warnMs ?? WARN_MS;
    this.hardMs = o.hardMs ?? HARD_MS;
    this.startedAt = now;
    this.deadline = now + this.sessionMs;
  }

  /** false when the hard cap does not allow another full session */
  renew(now) {
    const next = now + this.sessionMs;
    if (next > this.startedAt + this.hardMs) {
      this.deadline = Math.min(this.deadline, this.startedAt + this.hardMs);
      return false;
    }
    this.deadline = next;
    return true;
  }

  state(now) {
    if (now >= this.deadline) return 'expired';
    return this.deadline - now <= this.warnMs ? 'warn' : 'ok';
  }
}

/** A short two-tone "someone is about to talk" chime as s16le @16 kHz (quiet; the volume filter still applies). */
function makeChime() {
  const tones = [[660, 70], [880, 100]];
  const parts = [];
  for (const [hz, ms] of tones) {
    const n = Math.round((ms * RATE) / 1000);
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / 120, (n - i) / 240); // soft attack and release, no clicks
      b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * 0.35 * env * 32767), i * 2);
    }
    parts.push(b);
  }
  parts.push(Buffer.alloc(Math.round(0.06 * RATE) * 2)); // short gap before the voice
  return Buffer.concat(parts);
}

/** ffplay command line: raw PCM on stdin, no window, lowest practical latency. volume 0..100 (hard-capped at 100 %). */
function buildPlayArgs(o = {}) {
  const v = clampInt(o.volume, 0, 100, 60) / 100;
  return [
    '-nodisp', '-autoexit', '-nostats', '-hide_banner', '-loglevel', 'error',
    '-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0',
    '-f', 's16le', '-sample_rate', String(RATE), '-ch_layout', 'mono', '-i', 'pipe:0',
    '-af', `volume=${v.toFixed(2)}`,
  ];
}

module.exports = {
  RATE, BYTES_PER_MS, FRAME_MS, FRAME_BYTES, HEADER_BYTES, MAX_MSG_BYTES, MAX_BYTES_PER_SEC, BURST_BYTES,
  SESSION_MS, WARN_MS, HARD_MS, IDLE_MS, CHIME_GAP_MS, TALKING_MS,
  cleanTalk, encodeFrame, decodeFrame, floatToPcm16, JitterBuffer, RateCap, SessionClock, makeChime, buildPlayArgs,
};

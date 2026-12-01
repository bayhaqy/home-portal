'use strict';
// Pure helpers for the camera microphone (server source). No I/O here so they are unit-testable.
//  - parseDshowDevices: ffmpeg `-list_devices true -f dshow` stderr -> {video, audio}
//  - pickAudioDevice:   choose the built-in microphone when none is configured
//  - rmsDb:             dBFS of a signed 16-bit little-endian PCM buffer
//  - LevelMeter:        peak-hold / decaying level for the UI meter
//  - SoundTrigger:      threshold + sustain + cooldown gate used by armed mode
//  - buildAudioFilter:  optional denoise chain (highpass + afftdn [+ arnndn model] + light gate) for the single ffmpeg process

const SAMPLE_RATE = 16000; // PCM side-channel: mono s16le @16 kHz (level + live listen)
const FLOOR_DB = -90;

const AUDIO_FILTERS = ['off', 'light', 'strong'];

/** Device names may not contain characters that would break the dshow `video=..:audio=..` spec. */
const validDeviceName = (d) => typeof d === 'string' && d.length <= 120 && !/["\0\r\n:]/.test(d);

/** Parses both the new ("name" (audio)) and the legacy (section header) ffmpeg dshow listings. */
function parseDshowDevices(stderr) {
  const video = [];
  const audio = [];
  let section = '';
  for (const raw of String(stderr || '').split(/\r?\n/)) {
    const line = raw.replace(/^\[[^\]]*\]\s*/, '');
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"(?:\s+\((video|audio|none)\))?\s*$/.exec(line.trim());
    if (!m) continue;
    const kind = m[2] || section;
    if (m[2] === 'none') continue; // virtual / unusable entries
    if (kind === 'video') video.push(m[1]);
    else if (kind === 'audio') audio.push(m[1]);
  }
  return { video: [...new Set(video)], audio: [...new Set(audio)] };
}

/** The configured device if still present, else the built-in mic, else the first real one, else null. */
function pickAudioDevice(list, wanted) {
  const names = (Array.isArray(list) ? list : []).filter(validDeviceName);
  if (wanted && names.includes(wanted)) return wanted;
  const real = names.filter((n) => !/virtual|obs|manycam|droidcam|stereo mix|voicemeeter/i.test(n));
  return real.find((n) => /microphone|mikrofon|mic\b|facetime|internal|built/i.test(n)) || real[0] || null;
}

/** dBFS (-90..0) of an s16le buffer. */
function rmsDb(buf) {
  const n = buf ? buf.length >> 1 : 0;
  if (!n) return FLOOR_DB;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = buf.readInt16LE(i * 2) / 32768;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / n);
  if (rms <= 0) return FLOOR_DB;
  return Math.max(FLOOR_DB, Math.min(0, 20 * Math.log10(rms)));
}

/** 0..1 for a level meter: -60 dBFS (silence) .. 0 dBFS. */
const levelFraction = (db) => (Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0);

/** Meter value for the UI: jumps up instantly, falls ~25 dB/s. */
class LevelMeter {
  constructor() { this.db = FLOOR_DB; this.at = 0; }

  push(db, now) {
    const dt = this.at ? Math.max(0, now - this.at) / 1000 : 0;
    this.at = now;
    const decayed = this.db - 25 * dt;
    this.db = Math.max(FLOOR_DB, db > decayed ? db : decayed);
    return this.db;
  }

  reset() { this.db = FLOOR_DB; this.at = 0; }
}

/**
 * Sound-level trigger. feed(db, now) records loudness; hit(now, active) says whether the gate input
 * should count as "sound" right now. A loud burst must last `sustainMs` to count (a door slam of 40 ms is
 * ignored), loudness keeps an already running recording alive, and after a sound-started recording
 * ends, `cooldownMs` must pass before sound may start the next one.
 */
class SoundTrigger {
  constructor(o = {}) {
    this.configure(o);
    this.reset();
  }

  configure(o = {}) {
    this.thresholdDb = Number.isFinite(o.thresholdDb) ? o.thresholdDb : -30;
    this.cooldownMs = Math.max(0, Number.isFinite(o.cooldownMs) ? o.cooldownMs : 30000);
    this.sustainMs = Math.max(0, Number.isFinite(o.sustainMs) ? o.sustainMs : 200);
    this.holdMs = 600;
  }

  reset() {
    this.loudSince = 0;
    this.lastLoud = 0;
    this.cooldownUntil = 0;
  }

  feed(db, now) {
    if (db >= this.thresholdDb) {
      if (!this.loudSince) this.loudSince = now;
      this.lastLoud = now;
    } else if (now - this.lastLoud > this.holdMs) {
      this.loudSince = 0;
    }
  }

  hit(now, active) {
    if (!this.lastLoud || now - this.lastLoud > this.holdMs) return false;
    if (active) return true;
    if (now < this.cooldownUntil) return false;
    return !!this.loudSince && this.lastLoud - this.loudSince >= this.sustainMs;
  }

  /** Call when a recording that sound helped start has ended. */
  ended(now) { this.cooldownUntil = now + this.cooldownMs; this.loudSince = 0; }
}

/** ffmpeg filter-graph escaping for a file path (Windows drive colon and backslashes). */
const graphPath = (p) => String(p).replace(/\\/g, '/').replace(/([:',[\];\\])/g, '\\$1');

/**
 * Optional server-side denoise for the microphone (applied once, before the recording/PCM split):
 *  off    no filter (default; zero CPU)
 *  light  highpass 90 Hz + afftdn (FFT noise reduction, tracks the noise floor)
 *  strong highpass 120 Hz + afftdn + arnndn RNN model when `model` (a .rnnn file) exists + a soft gate
 * Returns '' for off. Pure.
 */
function buildAudioFilter(mode, o = {}) {
  if (mode === 'light') return 'highpass=f=90,afftdn=nr=12:nf=-45:tn=1';
  if (mode !== 'strong') return '';
  const chain = ['highpass=f=120', 'afftdn=nr=18:nf=-42:tn=1'];
  if (o.model) chain.push(`arnndn=m=${graphPath(o.model)}:mix=0.9`);
  chain.push('agate=threshold=0.012:ratio=2:attack=15:release=300:range=0.25');
  return chain.join(',');
}

/**
 * The single ffmpeg command line. o: {device, audioDevice|null, profile, fps, liveWidth, segSec,
 * segStart, segPattern, udpPort, audioFilter?, input?}. `input` replaces the dshow input (tests use lavfi).
 * Outputs: 1 MJPEG on stdout, 2 rolling MPEG-TS segments (H.264 + AAC when audio is on),
 * 3 (audio only) raw 16 kHz mono PCM over loopback UDP for the level meter / sound trigger / live listen.
 */
function buildFfmpegArgs(o) {
  const audio = !!o.audioDevice && !!o.udpPort;
  const input = o.input || (() => {
    const a = ['-f', 'dshow'];
    if (o.profile === 0) a.push('-video_size', '1280x720', '-framerate', '30');
    if (audio) a.push('-audio_buffer_size', '50');
    a.push('-rtbufsize', '64M', '-i', audio ? `video=${o.device}:audio=${o.audioDevice}` : `video=${o.device}`);
    return a;
  })();
  let graph = `[0:v]split=2[a][b];[a]fps=${o.fps},scale=${o.liveWidth}:-2[live];[b]fps=15,scale=960:540[rec]`;
  if (audio) graph += `;[0:a]${o.audioFilter ? o.audioFilter + ',' : ''}asplit=2[as][ap];[as]aresample=async=1:first_pts=0[arec];[ap]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[apcm]`;
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...input,
    '-filter_complex', graph,
    '-map', '[live]', '-c:v', 'mjpeg', '-q:v', '8', '-f', 'image2pipe', 'pipe:1',
    '-map', '[rec]',
  ];
  if (audio) args.push('-map', '[arec]', '-c:a', 'aac', '-b:a', '64k', '-ac', '1');
  args.push(
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '31', '-g', String(o.segSec * 15), '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
    '-f', 'segment', '-segment_time', String(o.segSec), '-segment_format', 'mpegts', '-segment_start_number', String(o.segStart), '-reset_timestamps', '1',
    o.segPattern,
  );
  if (audio) args.push('-map', '[apcm]', '-c:a', 'pcm_s16le', '-f', 's16le', `udp://127.0.0.1:${o.udpPort}?pkt_size=1280`);
  return args;
}

module.exports = { buildFfmpegArgs, buildAudioFilter, AUDIO_FILTERS, SAMPLE_RATE, FLOOR_DB, validDeviceName, levelFraction, parseDshowDevices, pickAudioDevice, rmsDb, LevelMeter, SoundTrigger };

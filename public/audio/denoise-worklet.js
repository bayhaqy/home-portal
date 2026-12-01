/* AudioWorklet processors for the portal (loaded by src/lib/audio/denoise.ts; same-origin, no CDN).
 *
 *  - "rnnoise-denoise": RNNoise (WASM, 480-sample frames @ 48 kHz) noise suppression, mono in -> mono out.
 *      processorOptions: { wasm: ArrayBuffer }. Posts {t:'lv', i, o} (input/output dBFS, ~10 Hz) and {t:'err', m}.
 *      Latency is one frame (10 ms). If the WASM cannot start the processor passes audio through unchanged.
 *  - "pcm-capture": resamples the input to 16 kHz mono and posts 20 ms Int16 frames (640 bytes, transferred)
 *      as {t:'pcm', b: ArrayBuffer} plus {t:'lv', i} level messages. Used by the intercom sender.
 * Emscripten glue for rnnoise.wasm is reduced to its two imports (a.a = grow heap, a.b = memcpy_big).
 */
var FRAME = 480;
var dbOf = function (sumSq, n) { var r = Math.sqrt(sumSq / Math.max(1, n)); return r > 0 ? Math.max(-90, 20 * Math.log10(r)) : -90; };

class RnnoiseDenoise extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ready = false;
    this.inBuf = new Float32Array(FRAME);
    this.inPos = 0;
    this.outBuf = new Float32Array(8192);
    this.rd = 0;
    this.wr = 0;
    this.fill = 0;
    this.sumIn = 0;
    this.sumOut = 0;
    this.n = 0;
    this.sinceLv = 0;
    try {
      var self = this;
      var mem = null;
      var imports = {
        a: {
          a: function (req) {
            try { mem.grow(Math.ceil((req - mem.buffer.byteLength) / 65536)); return 1; } catch (e) { return 0; }
          },
          b: function (dest, src, num) { new Uint8Array(mem.buffer).copyWithin(dest, src, src + num); },
        },
      };
      var mod = new WebAssembly.Module(options.processorOptions.wasm);
      var inst = new WebAssembly.Instance(mod, imports);
      var x = inst.exports; // c memory, d ctors, e init, f create, g malloc, h destroy, i free, j process_frame
      mem = x.c;
      this.mem = mem;
      if (x.d) x.d();
      this.x = x;
      this.state = x.f(0);
      this.ptr = x.g(FRAME * 4);
      if (!this.state || !this.ptr) throw new Error('rnnoise init failed');
      this.ready = true;
    } catch (e) {
      this.port.postMessage({ t: 'err', m: String(e && e.message || e) });
    }
  }

  frame() {
    var view = new Float32Array(this.mem.buffer, this.ptr, FRAME);
    var i;
    for (i = 0; i < FRAME; i++) { var s = this.inBuf[i]; this.sumIn += s * s; view[i] = s * 32768; }
    this.x.j(this.state, this.ptr, this.ptr);
    for (i = 0; i < FRAME; i++) {
      var o = view[i] / 32768;
      this.sumOut += o * o;
      this.outBuf[this.wr] = o;
      this.wr = (this.wr + 1) & 8191;
    }
    this.fill += FRAME;
    this.n += FRAME;
  }

  process(inputs, outputs) {
    var inp = inputs[0] && inputs[0][0];
    var out = outputs[0];
    if (!out || !out[0]) return true;
    var len = out[0].length;
    var c;
    if (!inp) { for (c = 0; c < out.length; c++) out[c].fill(0); return true; }
    if (!this.ready) { for (c = 0; c < out.length; c++) out[c].set(inp); return true; }
    for (var i = 0; i < len; i++) {
      this.inBuf[this.inPos++] = inp[i];
      if (this.inPos === FRAME) { this.inPos = 0; this.frame(); }
    }
    var ch0 = out[0];
    for (var j = 0; j < len; j++) {
      if (this.fill > 0) { ch0[j] = this.outBuf[this.rd]; this.rd = (this.rd + 1) & 8191; this.fill--; } else ch0[j] = 0;
    }
    for (c = 1; c < out.length; c++) out[c].set(ch0);
    this.sinceLv += len;
    if (this.sinceLv >= 4800 && this.n > 0) {
      this.port.postMessage({ t: 'lv', i: dbOf(this.sumIn, this.n), o: dbOf(this.sumOut, this.n) });
      this.sumIn = this.sumOut = 0;
      this.n = 0;
      this.sinceLv = 0;
    }
    return true;
  }
}

class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000; // input samples per output sample
    this.pos = 0; // fractional read position inside the current input block (carried)
    this.acc = 0;
    this.accN = 0;
    this.frame = new Int16Array(320);
    this.fp = 0;
    this.sumSq = 0;
    this.sumN = 0;
    this.sinceLv = 0;
  }

  emit(v) {
    var s = v < -1 ? -1 : v > 1 ? 1 : v;
    this.frame[this.fp++] = s < 0 ? s * 32768 : s * 32767;
    this.sumSq += v * v;
    this.sumN++;
    if (this.fp === 320) {
      var b = this.frame.buffer;
      this.port.postMessage({ t: 'pcm', b: b }, [b]);
      this.frame = new Int16Array(320);
      this.fp = 0;
    }
  }

  process(inputs) {
    var inp = inputs[0] && inputs[0][0];
    if (!inp) return true;
    var len = inp.length;
    this.sinceLv += len;
    if (this.ratio === 1) {
      for (var i = 0; i < len; i++) this.emit(inp[i]);
    } else {
      // box-average decimation (cheap anti-alias) for any input rate
      for (var k = 0; k < len; k++) {
        this.acc += inp[k];
        this.accN++;
        this.pos += 1;
        if (this.pos >= this.ratio) { this.pos -= this.ratio; this.emit(this.acc / this.accN); this.acc = 0; this.accN = 0; }
      }
    }
    if (this.sinceLv >= sampleRate / 10 && this.sumN > 0) {
      this.port.postMessage({ t: 'lv', i: dbOf(this.sumSq, this.sumN) });
      this.sumSq = 0;
      this.sumN = 0;
      this.sinceLv = 0;
    }
    return true;
  }
}

registerProcessor('rnnoise-denoise', RnnoiseDenoise);
registerProcessor('pcm-capture', PcmCapture);

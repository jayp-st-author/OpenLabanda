/** Our AudioWorklet processors. Each is a self-contained module string; see engine/worklet.ts. */
import { defineWorklet } from '../engine/worklet.ts';

/** Seconds in which `ol-cycle` gets to another place. */
export const ARRIVE = 0.02;

/** Frames of delay through `ol-drive`. */
export const DRIVE_FRAMES = 32;

/**
 * Parameters are read once per block. Any message ends the processor.
 *
 * `currentFrame` and `sampleRate` belong to the browser, and asking it takes longer than working out a sample. So a loop over
 * samples never does.
 *
 * Whatever a processor does once every so many frames has to go by the frames of the song and not by its own count, or it
 * would sound different wherever playing starts. Those with `clocked` parameters are told the place, see `Graph.sync`.
 */
export const base = `
const k = (o) => Object.entries(o).map(([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }));
// In two parts, because a parameter only holds 24 bits.
const clocked = (o) => k({ ...o, song: 0, fine: 0 });
class Base extends AudioWorkletProcessor {
  constructor() { super(); this.dead = false; this.moved = false; this.port.onmessage = () => { this.dead = true; }; }
  /** The frame of the song this block begins with. \`moved\` tells whether it goes on from the last one. */
  clock(p) {
    const ahead = p.song[0] + p.fine[0];
    this.moved = ahead !== this.ahead;
    this.ahead = ahead;
    return currentFrame + ahead;
  }
}
const mod = (x, n) => ((x % n) + n) % n;
// One comparison and not one for each sign, which takes the loops of filters twice as long.
const quiet = (x) => (Math.abs(x) < 1e-15 ? 0 : x);
// Sound from outside may hold NaN or Infinity, which would never leave a filter or follower again.
const ok = (x) => (x - x === 0 ? x : 0);
/** Whether an input has no sound: no channels, or only zeros in them. */
const silent = (input) => {
  for (let c = 0; c < input.length; c++) { const x = input[c]; for (let i = 0; i < x.length; i++) if (x[i] !== 0) return false; }
  return true;
};
`;

/**
 * Gain computer for everything that turns sound up or down by its level. A node made with two inputs
 * listens to input 1 instead of input 0, also when nothing plays there. Levels are peaks in dBFS.
 *   thr/slope/knee  above thr, remove slope dB per dB
 *   expThr/expSlope below expThr, remove expSlope dB per dB; below shut, remove 80 dB
 *   range           most reduction of the compressor part
 * Options: ahead (look-ahead frames), gate (attack is the opening; the number is how many dB it takes away when shut,
 * instead of 80), ceiling (hard limit, linear).
 */
defineWorklet('ol-dynamics', `${base}
registerProcessor('ol-dynamics', class extends Base {
  static get parameterDescriptors() {
    return clocked({ thr: 0, slope: 0, knee: 0, makeup: 0, att: 0.005, rel: 0.1, range: 100, expThr: -200, expSlope: 0, shut: -200 });
  }
  constructor({ processorOptions: o }) {
    super();
    this.wait = o.ahead || 0;
    this.gate = !!o.gate; this.deep = o.gate || 80;
    this.ceiling = o.ceiling || Infinity;
    this.ring = [new Float32Array(this.wait + 1), new Float32Array(this.wait + 1)];
    this.at = 0;
    // The loudest peak of the last one to two buckets; long enough to bridge half a wave at 80 Hz.
    this.bucket = Math.ceil(Math.max(this.wait, Math.round(sampleRate * 0.0065)) / 4) * 4;
    this.now = 0; this.before = 0;
    this.gr = this.gate ? this.deep : 0;
    this.gain = -1;
    this.idle = 0;
  }
  process([main, key], [out], p) {
    if (this.dead) return false;
    // Without active sound a browser gives an input no channels: that is silence, not a missing input.
    const src = key || main;
    const thr = p.thr[0], slope = p.slope[0], knee = p.knee[0], range = p.range[0];
    const expThr = p.expThr[0], expSlope = p.expSlope[0], shut = p.shut[0], makeup = p.makeup[0];
    const up = 1 - Math.exp(-4 / (sampleRate * Math.max(1e-5, p.att[0])));
    const down = 1 - Math.exp(-4 / (sampleRate * Math.max(1e-5, p.rel[0])));
    const frames = out[0].length, size = this.wait + 1;
    let count = mod(this.clock(p), this.bucket);
    // With silence coming in and nothing but silence held, the output is silent whatever the gain does.
    let loud = false;
    for (const side of [main, src]) for (let c = 0; c < side.length && !loud; c++) for (let j = 0; j < frames; j++) if (side[c][j] !== 0) { loud = true; break; }
    this.idle = loud ? 0 : this.idle + frames;
    if (this.idle > size + 2 * this.bucket + frames && this.gain >= 0) {
      const over = -200 - thr;
      let r = over * 2 >= knee ? slope * over : over * 2 > -knee ? slope * (over + knee / 2) ** 2 / (2 * knee) : 0;
      if (r > range) r = range;
      if (-200 < expThr) r += expSlope * (expThr + 200);
      if (-200 < shut || r > this.deep) r = this.deep;
      for (let i = 0; i < frames; i += 4) {
        count += 4;
        if (count >= this.bucket) { count -= this.bucket; this.before = this.now; this.now = 0; }
        this.gr = quiet(this.gr + (r - this.gr) * ((r > this.gr) !== this.gate ? up : down));
      }
      this.gain = Math.pow(10, (makeup - this.gr) / 20);
      this.at = (this.at + frames) % size;
      return true;
    }
    for (let i = 0; i < frames; i += 4) {
      const end = Math.min(frames, i + 4);
      let peak = 0;
      for (let c = 0; c < src.length; c++) {
        for (let j = i; j < end; j++) { const v = Math.abs(ok(src[c][j])); if (v > peak) peak = v; }
      }
      if (peak > this.now) this.now = peak;
      const level = 20 * Math.log10(Math.max(this.now, this.before, 1e-10));
      count += 4;
      if (count >= this.bucket) { count -= this.bucket; this.before = this.now; this.now = 0; }
      const over = level - thr;
      let r = over * 2 >= knee ? slope * over : over * 2 > -knee ? slope * (over + knee / 2) ** 2 / (2 * knee) : 0;
      if (r > range) r = range;
      if (level < expThr) r += expSlope * (expThr - level);
      if (level < shut || r > this.deep) r = this.deep;
      const rising = r > this.gr;
      this.gr = quiet(this.gr + (r - this.gr) * (rising !== this.gate ? up : down));
      const target = Math.pow(10, (makeup - this.gr) / 20);
      if (this.gain < 0) this.gain = target;
      const step = (target - this.gain) / (end - i);
      for (let j = i; j < end; j++) {
        this.gain += step;
        for (let c = 0; c < out.length; c++) {
          const x = main[c] || main[0], ring = this.ring[c];
          ring[this.at] = x ? ok(x[j]) : 0;
          const y = ring[(this.at + 1) % size] * this.gain;
          out[c][j] = y > this.ceiling ? this.ceiling : y < -this.ceiling ? -this.ceiling : y;
        }
        this.at = (this.at + 1) % size;
      }
      this.gain = target;
    }
    return true;
  }
});`);

/**
 * A compressor that follows every sample, for the ones whose bite or smoothness comes from their timing.
 * Levels are peaks in dBFS, the louder side counts for both. The gain itself glides, not the level.
 * Option `back`: it listens to what it lets out, as old hardware does, so squeezing eases off by itself.
 */
defineWorklet('ol-squeeze', `${base}
registerProcessor('ol-squeeze', class extends Base {
  static get parameterDescriptors() { return k({ thr: 0, slope: 0, knee: 0, makeup: 0, att: 0.005, rel: 0.1 }); }
  constructor({ processorOptions: o }) { super(); this.back = !!o.back; this.g = 1; this.out = -1; }
  process([main, side], [out], p) {
    if (this.dead) return false;
    const thr = p.thr[0], slope = p.slope[0], knee = p.knee[0], makeup = Math.pow(10, p.makeup[0] / 20), frames = out[0].length;
    const fall = 1 - Math.exp(-1 / (sampleRate * Math.max(1e-5, p.att[0]))), rise = 1 - Math.exp(-1 / (sampleRate * Math.max(1e-5, p.rel[0])));
    // Below this nothing happens, which spares the logarithm.
    const from = Math.pow(10, (thr - knee / 2) / 20);
    // As in ol-dynamics: a side input without channels is silence, not a missing input.
    const left = main[0], right = main[1], ear = side || main, near = ear[0], far = ear[1] || near;
    if (this.out < 0) this.out = makeup;
    let loud = false;
    for (const x of [main, ear]) for (let c = 0; c < x.length && !loud; c++) for (let i = 0; i < frames; i++) if (x[c][i] !== 0) { loud = true; break; }
    // Nothing is held back here, so silence in is silence out and the gain only returns to where it rests.
    if (!loud) { this.g = 1 - (1 - this.g) * Math.pow(1 - rise, frames); this.out = makeup; return true; }
    const step = (makeup - this.out) / frames;
    let g = this.g;
    for (let i = 0; i < frames; i++) {
      const a = left ? ok(left[i]) : 0, b = right ? ok(right[i]) : a;
      const heard = near ? Math.max(Math.abs(ok(near[i])), Math.abs(ok(far[i]))) : 0;
      const level = heard * (this.back ? g : 1);
      let want = 1;
      if (level > from) {
        const over = 20 * Math.log10(level) - thr;
        want = Math.pow(10, -(over * 2 >= knee ? slope * over : slope * (over + knee / 2) ** 2 / (2 * knee)) / 20);
      }
      if (!this.back) g += (want - g) * (want < g ? fall : rise);
      this.out += step;
      out[0][i] = a * g * this.out;
      if (out[1]) out[1][i] = b * g * this.out;
      if (this.back) g += (want - g) * (want < g ? fall : rise);
    }
    this.g = g; this.out = makeup;
    return true;
  }
});`);

/**
 * How loud the sound is, both sides together, smoothed by a low-pass at `frequency`. Not a native filter, because
 * Chromium rounds what a filter feeds back to 32 bits: at 5 Hz a steady 1 comes out as 0.94, at 0.6 Hz as 4.3.
 * Option `damping`: the resonance of the low-pass in dB.
 */
defineWorklet('ol-level', `${base}
registerProcessor('ol-level', class extends Base {
  static get parameterDescriptors() { return k({ frequency: 5 }); }
  constructor({ processorOptions: o }) { super(); this.wide = 10 ** (-o.damping / 20) / 2; this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0; }
  process([main], [out], p) {
    if (this.dead) return false;
    let { x1, x2, y1, y2 } = this;
    if (!main.length && !x1 && !x2 && !y1 && !y2) return true;
    const w = 2 * Math.PI * Math.min(0.4999, p.frequency[0] / sampleRate), cos = Math.cos(w), alpha = Math.sin(w) * this.wide;
    const b = (1 - cos) / 2 / (1 + alpha), a1 = -2 * cos / (1 + alpha), a2 = (1 - alpha) / (1 + alpha);
    const left = main[0], right = main[1] || left;
    for (let i = 0; i < out[0].length; i++) {
      const x = left ? Math.min(1, Math.abs(ok(left[i]) + ok(right[i])) / 2) : 0;
      const y = quiet(b * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2);
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      for (let c = 0; c < out.length; c++) out[c][i] = y;
    }
    this.x1 = x1; this.x2 = x2; this.y1 = y1; this.y2 = y2;
    return true;
  }
});`);

/** Raises or lowers the start and the tail of each sound by comparing fast and slow level followers. */
defineWorklet('ol-transient', `${base}
registerProcessor('ol-transient', class extends Base {
  static get parameterDescriptors() { return k({ transient: 0, sustain: 0 }); }
  constructor() { super(); this.fast = 0; this.slow = 0; this.short = 0; this.long = 0; this.g = 0; }
  process([main], [out], p) {
    if (this.dead) return false;
    const c = (t) => 1 - Math.exp(-1 / (sampleRate * t));
    const a1 = c(0.0005), a2 = c(0.02), r1 = c(0.03), r2 = c(0.4), rise = c(0.0015);
    for (let i = 0; i < out[0].length; i++) {
      let x = 1e-6;
      for (let n = 0; n < main.length; n++) x = Math.max(x, Math.abs(ok(main[n][i])));
      // Same decay, different attack: they part on onsets.
      this.fast += (x - this.fast) * (x > this.fast ? a1 : r1);
      this.slow += (x - this.slow) * (x > this.slow ? a2 : r1);
      // Same attack, different decay: they part on tails.
      this.short += (x - this.short) * (x > this.short ? a1 : r1);
      this.long += (x - this.long) * (x > this.long ? a1 : r2);
      const onset = Math.min(1, Math.max(0, Math.log2(this.fast / this.slow) / 2));
      const tail = Math.min(1, Math.max(0, Math.log2(this.long / this.short) / 2));
      this.g = quiet(this.g + (p.transient[0] * onset + p.sustain[0] * tail - this.g) * rise);
      const gain = Math.pow(10, this.g / 20);
      for (let n = 0; n < out.length; n++) { const s = main[n] || main[0]; out[n][i] = s ? ok(s[i]) * gain : 0; }
    }
    return true;
  }
});`);

/**
 * Four-times oversampled waveshaper, so distortion doesn't alias. Its latency is the same in every
 * browser, which native oversampling isn't. Shapes: 0 smooth, 1 hard clip, 2 lopsided diode.
 */
defineWorklet('ol-drive', `${base}
const TAPS = 129, fir = new Float64Array(TAPS);
let total = 0;
for (let i = 0; i < TAPS; i++) {
  const x = i - 64, w = 0.42 + 0.5 * Math.cos(Math.PI * x / 65) + 0.08 * Math.cos(2 * Math.PI * x / 65);
  fir[i] = w * (x ? Math.sin(Math.PI * x / 4) / (Math.PI * x) : 0.25);
  total += fir[i];
}
for (let i = 0; i < TAPS; i++) fir[i] /= total;
// Every fourth tap is zero, except the middle one. The others make three filters of WIDE taps, one for each new
// sample between two old ones. The first and the last mirror each other and the second mirrors itself, so
// pairs of samples share their multiplications.
const WIDE = 32, HALF = 16, BLOCK = 128;
const side = new Float64Array(WIDE), mid = new Float64Array(HALF), even = new Float64Array(HALF), odd = new Float64Array(HALF);
for (let i = 0; i < WIDE; i++) side[i] = fir[4 * i + 1];
for (let i = 0; i < HALF; i++) { mid[i] = fir[4 * i + 2]; even[i] = (side[i] + side[WIDE - 1 - i]) / 2; odd[i] = (side[i] - side[WIDE - 1 - i]) / 2; }
const shapes = [
  // Close to tanh and much cheaper.
  (x) => (x > 3 ? 1 : x < -3 ? -1 : x * (27 + x * x) / (27 + 9 * x * x)),
  (x) => (x > 1 ? 1 : x < -1 ? -1 : x),
  (x) => (x > 0 ? 1 - Math.exp(-x) : 0.6 * (Math.exp(x / 0.6) - 1)),
];
// A loop for each shape, because a function that is only known while running can't be built into the loop.
const bend = [
  (y, n, bias, rest) => { for (let i = WIDE; i < n; i++) { const x = y[i] + bias, q = x * x; y[i] = (x > 3 ? 1 : x < -3 ? -1 : x * (27 + q) / (27 + 9 * q)) - rest; } },
  (y, n, bias, rest) => { for (let i = WIDE; i < n; i++) { const x = y[i] + bias; y[i] = (x > 1 ? 1 : x < -1 ? -1 : x) - rest; } },
  (y, n, bias, rest) => { for (let i = WIDE; i < n; i++) { const x = y[i] + bias; y[i] = (x > 0 ? 1 - Math.exp(-x) : 0.6 * (Math.exp(x / 0.6) - 1)) - rest; } },
];
registerProcessor('ol-drive', class extends Base {
  static get parameterDescriptors() { return k({ gain: 1, bias: 0, shape: 0 }); }
  constructor() {
    super();
    // For each side the sound and its four oversampled parts: the last WIDE frames, then the new block.
    this.lines = [0, 1].map(() => [0, 1, 2, 3, 4].map(() => new Float64Array(WIDE + BLOCK)));
    // Frames for which both sides have been the same; what came before them no longer counts after two filters.
    this.alike = 1e9;
    // Whether the second side has been left behind.
    this.stale = false;
    this.sum = new Float64Array(BLOCK);
    this.gain = -1; this.idle = 1e9;
  }
  side([x, y0, y1, y2, y3], input, out, from, step, bend, bias, rest) {
    const frames = out.length, n = WIDE + frames;
    let gain = from;
    for (let j = 0; j < frames; j++) { gain += step; x[WIDE + j] = input ? ok(input[j]) * gain : 0; }
    y1.fill(0, WIDE); y2.fill(0, WIDE); y3.fill(0, WIDE);
    // Four pairs of taps at a time over the whole block, which is quicker than one sample after another.
    for (let t = 0; t < HALF; t += 4) {
      const e0 = even[t], e1 = even[t + 1], e2 = even[t + 2], e3 = even[t + 3], o0 = odd[t], o1 = odd[t + 1], o2 = odd[t + 2], o3 = odd[t + 3];
      const m0 = mid[t], m1 = mid[t + 1], m2 = mid[t + 2], m3 = mid[t + 3];
      for (let i = WIDE, a = WIDE - t, b = t + 1; i < n; i++, a++, b++) {
        const a0 = x[a], a1 = x[a - 1], a2 = x[a - 2], a3 = x[a - 3], b0 = x[b], b1 = x[b + 1], b2 = x[b + 2], b3 = x[b + 3];
        const s0 = a0 + b0, s1 = a1 + b1, s2 = a2 + b2, s3 = a3 + b3;
        const both = e0 * s0 + e1 * s1 + e2 * s2 + e3 * s3, turn = o0 * (a0 - b0) + o1 * (a1 - b1) + o2 * (a2 - b2) + o3 * (a3 - b3);
        y1[i] += 4 * (both + turn); y3[i] += 4 * (both - turn); y2[i] += 4 * (m0 * s0 + m1 * s1 + m2 * s2 + m3 * s3);
      }
    }
    for (let i = WIDE; i < n; i++) y0[i] = x[i - HALF];
    bend(y0, n, bias, rest); bend(y1, n, bias, rest); bend(y2, n, bias, rest); bend(y3, n, bias, rest);
    const sum = this.sum, middle = fir[64];
    for (let j = 0; j < frames; j++) sum[j] = middle * y0[j + HALF];
    for (let t = 0; t < HALF; t += 2) {
      const l0 = side[t], l1 = side[t + 1], r0 = side[WIDE - 1 - t], r1 = side[WIDE - 2 - t], m0 = mid[t], m1 = mid[t + 1];
      for (let j = 0, a = t, b = WIDE - 1 - t; j < frames; j++, a++, b++) {
        sum[j] += l0 * (y1[a] + y3[b]) + r0 * (y1[b] + y3[a]) + m0 * (y2[a] + y2[b])
          + l1 * (y1[a + 1] + y3[b - 1]) + r1 * (y1[b - 1] + y3[a + 1]) + m1 * (y2[a + 1] + y2[b - 1]);
      }
    }
    out.set(sum.subarray(0, frames));
    x.copyWithin(0, frames, n); y0.copyWithin(0, frames, n); y1.copyWithin(0, frames, n); y2.copyWithin(0, frames, n); y3.copyWithin(0, frames, n);
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const kind = shapes[Math.round(p.shape[0])] ? Math.round(p.shape[0]) : 0, bias = p.bias[0], rest = shapes[kind](bias);
    const frames = out[0].length;
    let loud = false;
    for (let c = 0; c < main.length && !loud; c++) for (let j = 0; j < frames; j++) if (Math.abs(main[c][j]) > 1e-9) { loud = true; break; }
    this.idle = loud ? 0 : this.idle + frames;
    if (this.idle > 1024) { this.gain = p.gain[0]; return true; }
    if (this.gain < 0) this.gain = p.gain[0];
    const step = (p.gain[0] - this.gain) / frames;
    let same = true;
    if (main.length > 1) for (let j = 0; j < frames; j++) if (main[0][j] !== main[1][j]) { same = false; break; }
    this.alike = same ? this.alike + frames : 0;
    // The same sound on both sides, as most voices have it, is worked out once.
    const once = this.alike > 2 * WIDE + frames;
    if (this.stale && !once) this.lines[0].forEach((line, i) => this.lines[1][i].set(line));
    this.stale = once;
    this.side(this.lines[0], main[0], out[0], this.gain, step, bend[kind], bias, rest);
    if (out[1]) {
      if (once) out[1].set(out[0]);
      else this.side(this.lines[1], main[1] || main[0], out[1], this.gain, step, bend[kind], bias, rest);
    }
    this.gain = p.gain[0];
    return true;
  }
});`);

/** Fewer bits and a lower sample rate. */
defineWorklet('ol-crush', `${base}
registerProcessor('ol-crush', class extends Base {
  static get parameterDescriptors() { return clocked({ bits: 16, hold: 1 }); }
  constructor() { super(); this.rate = 0; this.off = 0; this.held = [0, 0]; }
  process([main], [out], p) {
    if (this.dead) return false;
    const steps = Math.pow(2, p.bits[0] - 1), rate = 1 / Math.max(1, p.hold[0]), t = this.clock(p);
    // While the rate moves it goes on from where it is, and then falls in step with the song again.
    this.off = !this.rate || rate === this.rate ? 0 : this.off + t * (this.rate - rate);
    this.rate = rate;
    // The first sample of all is taken too.
    let last = this.moved ? NaN : Math.floor(t * rate + this.off);
    for (let i = 0; i < out[0].length; i++) {
      const now = Math.floor((t + i + 1) * rate + this.off), take = now !== last;
      last = now;
      for (let c = 0; c < out.length; c++) {
        const x = main[c] || main[0];
        if (take) this.held[c] = x ? Math.round(ok(x[i]) * steps) / steps : 0;
        out[c][i] = this.held[c];
      }
    }
    return true;
  }
});`);

/** One shape over and over; see `Graph.tempo`. When its place changes, the difference melts away in `ARRIVE` seconds. */
defineWorklet('ol-cycle', `${base}
registerProcessor('ol-cycle', class extends Base {
  static get parameterDescriptors() { return k({ rate: 1, offset: 0 }); }
  constructor({ processorOptions: o }) { super(); this.shape = o.shape; this.rate = 0; this.offset = 0; this.last = 0; this.jump = 0; this.since = 0; }
  process(_, [out], p) {
    if (this.dead) return false;
    const rate = p.rate[0], offset = p.offset[0], shape = this.shape, size = shape.length, all = Math.round(sampleRate * ${ARRIVE}), start = currentFrame, sr = sampleRate;
    const moved = this.rate !== 0 && (rate !== this.rate || offset !== this.offset);
    this.rate = rate; this.offset = offset;
    for (let i = 0; i < out[0].length; i++) {
      const at = (start + i) / sr * rate + offset, x = (at - Math.floor(at)) * size, n = Math.floor(x) % size;
      const v = shape[n] + (shape[(n + 1) % size] - shape[n]) * (x - n);
      if (i === 0 && moved) { this.jump = this.last - v; this.since = 0; }
      // All the way to nothing, so that from then on it is the same as if it had always been there.
      this.last = this.since < all ? v + this.jump * (0.5 + 0.5 * Math.cos(Math.PI * this.since++ / all)) : v;
      for (let c = 0; c < out.length; c++) out[c][i] = this.last;
    }
    return true;
  }
});`);

/**
 * Delays that all feed each other: the long tail of the reverbs. As separate nodes the browser picks a new
 * order for them each time, which moves some by a block, and then the same song never sounds the same twice.
 *   decay  seconds to fall by 60 dB
 *   damp   cutoff of the low-pass in each loop
 * Options: `loops`, frames of each delay, which take turns between left and right, and `damping`, the resonance of
 * those low-passes in dB. Without it there are none.
 */
defineWorklet('ol-tank', `${base}
// Frames in a block. Every delay is longer than that, so each can be worked out by itself for the whole block.
const BLOCK = 128;
registerProcessor('ol-tank', class extends Base {
  static get parameterDescriptors() { return k({ decay: 1, damp: 8000 }); }
  constructor({ processorOptions: o }) {
    super();
    this.damping = o.damping !== undefined; this.wide = 10 ** (-(o.damping || 0) / 20) / 2; this.longest = Math.max(...o.loops); this.still = this.longest;
    this.lines = o.loops.map((size) => ({ size, ring: new Float32Array(size), at: 0, back: -1, x1: 0, x2: 0, y1: 0, y2: 0, feed: new Float64Array(BLOCK) }));
    this.input = [new Float64Array(BLOCK), new Float64Array(BLOCK)];
    this.sides = [new Float64Array(BLOCK), new Float64Array(BLOCK)];
    this.sum = new Float64Array(BLOCK);
  }
  /** How much of a delay's sound comes back, to fall by 60 dB in \`decay\` seconds. */
  goal(l, decay) { return 10 ** (-3 * l.size / sampleRate / decay); }
  /** What one delay lets out in this block, and what of it goes back in. */
  read(l, side, step, b, a1, a2) {
    const { ring, size, feed } = l, sum = this.sum, n = BLOCK, damping = this.damping;
    let { at, back, x1, x2, y1, y2 } = l;
    for (let i = 0; i < n; i++) {
      const x = ring[at];
      if (++at === size) at = 0;
      side[i] += x;
      let y = x;
      if (damping) {
        y = quiet(b * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2);
        x2 = x1; x1 = x; y2 = y1; y1 = y;
      }
      back += step;
      sum[i] += feed[i] = y * back;
    }
    l.back = back; l.x1 = x1; l.x2 = x2; l.y1 = y1; l.y2 = y2;
  }
  write(l, input) {
    const { ring, size, feed } = l, sum = this.sum, n = BLOCK;
    let at = l.at, loud = false;
    for (let i = 0; i < n; i++) {
      const v = quiet(input[i] + feed[i] + sum[i]);
      ring[at] = v;
      if (v !== 0) loud = true;
      if (++at === size) at = 0;
    }
    l.at = at;
    return loud;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const n = BLOCK, lines = this.lines, count = lines.length, decay = p.decay[0];
    // Everything has died away and nothing comes in.
    if (!main.length && this.still >= this.longest) return true;
    const w = 2 * Math.PI * Math.min(0.4999, p.damp[0] / sampleRate), cos = Math.cos(w), alpha = Math.sin(w) * this.wide;
    const b = (1 - cos) / 2 / (1 + alpha), a1 = -2 * cos / (1 + alpha), a2 = (1 - alpha) / (1 + alpha);
    // The same for a recording of silence, once the filters are empty too. Only a change of the decay still goes on.
    if (this.still >= this.longest && silent(main) && lines.every((l) => l.back >= 0 && !l.x1 && !l.x2 && !l.y1 && !l.y2)) {
      for (const l of lines) for (let i = 0, step = (this.goal(l, decay) - l.back) / n; i < n; i++) l.back += step;
      return true;
    }
    const { input, sides, sum } = this;
    for (let c = 0; c < 2; c++) {
      const from = main[c] || main[0], to = input[c];
      if (from) for (let i = 0; i < n; i++) to[i] = ok(from[i]); else to.fill(0);
      sides[c].fill(0);
    }
    sum.fill(0);
    for (let j = 0; j < count; j++) {
      const l = lines[j], back = this.goal(l, decay);
      if (l.back < 0) l.back = back;
      this.read(l, sides[j & 1], (back - l.back) / n, b, a1, a2);
    }
    const share = -2 / count;
    for (let i = 0; i < n; i++) sum[i] *= share;
    let loud = false;
    for (let j = 0; j < count; j++) if (this.write(lines[j], input[j & 1])) loud = true;
    out[0].set(sides[0]); out[1].set(sides[1]);
    this.still = loud ? 0 : this.still + n;
    return true;
  }
});`);

/**
 * Plays each stretch of sound backwards as soon as it has been heard. Stretches begin where the
 * cycle does, see `Graph.tempo`. After a move the current one goes on until the next begins.
 */
defineWorklet('ol-reverse', `${base}
registerProcessor('ol-reverse', class extends Base {
  static get parameterDescriptors() { return clocked({ rate: 2, offset: 0 }); }
  constructor({ processorOptions: o }) {
    super();
    this.size = Math.ceil(o.max * sampleRate) * 2;
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.w = 0; this.pos = 0; this.end = 0; this.cell = 0; this.rate = 0; this.offset = 0; this.last = [0, 0]; this.jump = [0, 0];
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const rate = p.rate[0], offset = p.offset[0], len = sampleRate / rate, edge = Math.min(len / 4, sampleRate * 0.005);
    const sr = sampleRate, melt = Math.exp(-1 / (sr * 0.004)), t = this.clock(p), moved = this.moved || rate !== this.rate || offset !== this.offset;
    this.rate = rate; this.offset = offset;
    for (let i = 0; i < out[0].length; i++) {
      const place = (t + i) / sr * rate + offset, cell = Math.floor(place), jumped = i === 0 && moved;
      if (cell !== this.cell) {
        this.cell = cell;
        if (!jumped) { this.end = this.w; this.pos = 0; }
      }
      // Sound older than the memory is gone; it only gets that old at very slow tempos.
      const fade = this.pos * 2 >= this.size ? 0 : Math.min(1, (this.pos + 0.5) / edge, (cell + 1 - place) * len / edge);
      const at = (this.end - 1 - this.pos % this.size + 2 * this.size) % this.size;
      for (let c = 0; c < out.length; c++) {
        const x = main[c] || main[0], v = this.ring[c][at] * fade;
        if (jumped) this.jump[c] = this.last[c] - v;
        out[c][i] = this.last[c] = v + this.jump[c];
        this.jump[c] = quiet(this.jump[c] * melt);
        this.ring[c][this.w] = x ? ok(x[i]) : 0;
      }
      this.w = (this.w + 1) % this.size;
      this.pos++;
    }
    return true;
  }
});`);

/**
 * Pitch shifting by reading a delay line at another speed. When the reading point has drifted too
 * far it hops by a whole number of waves, so the seam is inaudible. At ratio 1 and a whole delay
 * the signal passes bit for bit.
 */
const splicer = `
const TAPS = 16, PHASES = 512, sinc = new Float32Array((PHASES + 1) * TAPS);
for (let p = 0; p <= PHASES; p++) {
  let sum = 0;
  for (let t = 0; t < TAPS; t++) {
    const x = t - 7 - p / PHASES;
    const v = p === 0 || p === PHASES ? (x === 0 ? 1 : 0) : Math.sin(Math.PI * x) / (Math.PI * x) * Math.cos(Math.PI * x / 17) ** 2;
    sinc[p * TAPS + t] = v; sum += v;
  }
  for (let t = 0; t < TAPS; t++) sinc[p * TAPS + t] /= sum;
}
const SIZE = 16384, MASK = SIZE - 1;
class Splicer {
  constructor(delay) {
    this.ring = [new Float32Array(SIZE), new Float32Array(SIZE)];
    this.sum = new Float32Array(SIZE);
    this.w = 0; this.d = delay; this.old = delay; this.fade = 0; this.seam = Math.round(sampleRate * 0.004);
  }
  push(a, b) {
    this.w = (this.w + 1) & MASK;
    this.ring[0][this.w] = a; this.ring[1][this.w] = b; this.sum[this.w] = a + b;
  }
  tap(ring, d) {
    const whole = Math.floor(d), frac = d - whole;
    if (frac === 0) return ring[(this.w - whole) & MASK];
    const row = Math.round((1 - frac) * PHASES) * TAPS, from = (this.w - whole - 1 - 7 + SIZE) & MASK;
    let v = 0;
    // Nearly always in one piece.
    if (from <= SIZE - TAPS) {
      for (let t = 0; t < TAPS; t += 4) v = v + sinc[row + t] * ring[from + t] + sinc[row + t + 1] * ring[from + t + 1] + sinc[row + t + 2] * ring[from + t + 2] + sinc[row + t + 3] * ring[from + t + 3];
      return v;
    }
    for (let t = 0; t < TAPS; t++) v += sinc[row + t] * ring[(from + t) & MASK];
    return v;
  }
  read(c) {
    const v = this.tap(this.ring[c], this.d);
    if (this.fade <= 0) return v;
    const g = this.fade / this.seam;
    return v * (1 - g) + this.tap(this.ring[c], this.old) * g;
  }
  move(ratio) {
    this.d += 1 - ratio;
    if (this.fade > 0) { this.fade--; this.old += 1 - ratio; }
  }
  hop(by) { this.hopTo(this.d + by); }
  hopTo(d) { this.old = this.d; this.d = d; this.fade = this.seam; }
  /**
   * The hop between min and max frames, towards older (dir 1) or newer (dir -1) sound, that fits
   * best. Precise to a fraction of a frame: rounding would add up over many hops and detune.
   */
  fit(dir, min, max) {
    const s = this.sum, p = this.w - Math.floor(this.d) + SIZE * 2, n = Math.round(sampleRate * 0.01);
    // In silence every hop fits equally well and the first one wins, so there is nothing to search.
    let quiet = 0;
    while (quiet < n && s[(p - quiet) & MASK] === 0) quiet++;
    if (quiet === n) return min;
    const score = (lag, step) => {
      let xy = 0, yy = 1e-9;
      for (let i = 0; i < n; i += step) { const a = s[(p - i) & MASK], b = s[(p - i - dir * lag) & MASK]; xy += a * b; yy += b * b; }
      return xy / Math.sqrt(yy);
    };
    let best = max, top = -Infinity;
    for (let lag = min; lag <= max; lag += 4) { const v = score(lag, 4) * (1 + 0.02 * lag / max); if (v > top) { top = v; best = lag; } }
    const mid = best; top = -Infinity;
    for (let lag = Math.max(min, mid - 4); lag <= Math.min(max, mid + 4); lag++) { const v = score(lag, 1); if (v > top) { top = v; best = lag; } }
    const a = score(best - 1, 1), b = score(best + 1, 1), bend = a - 2 * top + b;
    return best + (bend < 0 && top > a && top > b ? (a - b) / (2 * bend) : 0);
  }
}`;

/** Longest hop and delay of the shifter; the latency it reports is the middle of its range. */
export const shiftFrames = (sampleRate: number) => Math.round(sampleRate * 0.0145);

/**
 * `percussive` (0 or 1) uses shorter hops, which keeps hits tight.
 *
 * Where the reading point is depends on all hops before, so in sound without a pause it would stay different for ever after
 * another start. That is why a second one sets out from the middle at fixed places of the song, and takes over as soon as
 * both read much the same: the longer it waits, the less alike they have to be.
 */
defineWorklet('ol-shift', `${base}${splicer}
const EVERY = Math.round(sampleRate * 1.2), LATEST = sampleRate * 0.7;
registerProcessor('ol-shift', class extends Base {
  static get parameterDescriptors() { return clocked({ ratio: 1, percussive: 0 }); }
  constructor() {
    super();
    this.center = Math.round(sampleRate * 0.0145);
    this.s = new Splicer(this.center); this.next = new Splicer(this.center);
    this.waiting = false; this.seam = 0; this.all = 1; this.alike = 1; this.idle = 1e9;
  }
  /** How much the last 10 ms that both have read are alike, from -1 to 1. */
  match(a, b) {
    const x = a.sum, i = a.w - Math.floor(a.d) + SIZE * 2, j = b.w - Math.floor(b.d) + SIZE * 2;
    let xy = 0, xx = 1e-9, yy = 1e-9;
    for (let n = Math.round(sampleRate * 0.01); n >= 0; n -= 2) { const u = x[(i - n) & MASK], v = x[(j - n) & MASK]; xy += u * v; xx += u * u; yy += v * v; }
    return xx + yy < 1e-7 ? 1 : xy / Math.sqrt(xx * yy);
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const ratio = p.ratio[0], half = Math.round(sampleRate * (p.percussive[0] ? 0.005 : 0.009)), frames = out[0].length;
    const low = this.center - half, high = this.center + half, min = Math.round(sampleRate * 0.0025);
    let at = mod(this.clock(p), EVERY);
    if (this.moved) { this.s.hopTo(this.center); this.waiting = false; this.seam = 0; }
    // Out of silence it begins in the middle too.
    let loud = false;
    for (let c = 0; c < main.length && !loud; c++) for (let i = 0; i < frames; i++) if (main[c][i] !== 0) { loud = true; break; }
    this.idle = loud ? 0 : this.idle + frames;
    if (this.idle > 4096) { this.s.d = this.center; this.s.fade = this.seam = 0; this.waiting = false; return true; }
    const hop = (s) => {
      if (s.fade > 0) return;
      if (s.d < low && ratio > 1) s.hop(s.fit(1, min, high - low));
      else if (s.d > high && ratio < 1) s.hop(-s.fit(-1, min, high - low));
      else if (ratio === 1 && s.d !== this.center) s.hopTo(this.center);
    };
    for (let i = 0; i < frames; i++, at++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a;
      this.s.push(a, b); this.next.push(a, b);
      if (at === EVERY) at = 0;
      if (at === 0 && ratio !== 1) { this.next.d = this.center; this.next.fade = this.seam = 0; this.waiting = true; }
      const both = this.waiting || this.seam > 0;
      hop(this.s);
      if (both) hop(this.next);
      if (this.waiting && (at & 63) === 0) {
        this.alike = this.match(this.s, this.next);
        if (this.alike >= 1 - 2 * (at / LATEST) ** 2) {
          const s = this.s; this.s = this.next; this.next = s;
          // The less they are alike, the slower.
          this.waiting = false; this.seam = this.all = Math.round(sampleRate * (0.004 + 0.02 * (1 - this.alike)));
        }
      }
      let g = 0, h = 1;
      if (this.seam > 0) {
        g = 0.5 - 0.5 * Math.cos(Math.PI * this.seam-- / this.all); h = 1 - g;
        // As loud on the way as before and after.
        const k = 1 / Math.sqrt(Math.max(0.25, g * g + h * h + 2 * g * h * this.alike));
        g *= k; h *= k;
      }
      for (let c = 0; c < out.length; c++) out[c][i] = g ? h * this.s.read(c) + g * this.next.read(c) : this.s.read(c);
      this.s.move(ratio);
      if (both) this.next.move(ratio);
    }
    return true;
  }
});`);

/** Frames of delay through the effects that use `pitchTracker`, except `ol-autopitch`. */
export const tuneFrames = (sampleRate: number) => Math.round(sampleRate * 0.022);

export const pitchTracker = `${base}${splicer}
const WINDOW = 256, FULL = 1024;
class PitchTracker extends Base {
  constructor() {
    super();
    this.center = Math.round(sampleRate * 0.022);
    this.s = new Splicer(this.center);
    this.rate = sampleRate / 4;
    this.longest = Math.ceil(this.rate / 65);
    this.small = new Float32Array(1024); this.sw = 0; this.acc = 0; this.n = 0;
    this.diff = new Float32Array(this.longest + 2);
    // Straight copies of what a search looks at, newest first.
    this.near = new Float64Array(WINDOW + this.longest + 1); this.recent = new Float64Array(FULL + 4 * this.longest + 8);
    this.period = 0; this.voiced = false; this.note = -1; this.want = 0; this.shift = 0; this.mix = -1; this.idle = 0;
  }
  /** YIN on a quarter-rate copy, then a precise search at full rate. Returns the period in frames, or 0. */
  detect() {
    const small = this.small, end = this.sw + 4096, diff = this.diff, x = this.near;
    let sum = 0, energy = 0, tau = 0;
    for (let i = 0; i < WINDOW; i++) { const v = small[(end - i) & 1023]; energy += v * v; }
    if (energy < WINDOW * 1e-7) return 0;
    for (let i = 0; i < x.length; i++) x[i] = small[(end - i) & 1023];
    const limit = this.voiced ? 0.3 : 0.15, shortest = Math.floor(this.rate / 1100);
    diff[0] = 1;
    for (let t = 1; t <= this.longest; t++) {
      let d = 0;
      for (let i = 0, j = t; i < WINDOW; i += 4, j += 4) {
        const a = x[i] - x[j], b = x[i + 1] - x[j + 1], c = x[i + 2] - x[j + 2], e = x[i + 3] - x[j + 3];
        d += a * a + b * b + c * c + e * e;
      }
      sum += d;
      diff[t] = sum > 0 ? d * t / sum : 1;
      // A strong high harmonic can make a shallow dip just before the true period.
      if (t > shortest + 1 && diff[t - 1] < (tau ? diff[tau] * 0.5 : limit) && diff[t] >= diff[t - 1]) {
        tau = t - 1;
        if (diff[tau] < 0.01) break;
      }
      if (tau && t > tau * 1.25) break;
    }
    if (!tau) return 0;
    let best = 0, low = Infinity;
    const s = this.s.sum, w = this.s.w + SIZE, recent = this.recent;
    for (let i = 0, n = FULL + tau * 4 + 7; i < n; i++) recent[i] = s[(w - i) & MASK];
    for (let t = tau * 4 - 5; t <= tau * 4 + 5; t++) { const d = this.cost(t); if (d < low) { low = d; best = t; } }
    const a = this.cost(best - 1), b = this.cost(best + 1), bend = a - 2 * low + b;
    return best + (bend > 0 ? (a - b) / (2 * bend) : 0);
  }
  cost(t) {
    const x = this.recent;
    let d = 0;
    for (let i = 0, j = t; i < FULL; i += 4, j += 4) {
      const a = x[i] - x[j], b = x[i + 1] - x[j + 1], c = x[i + 2] - x[j + 2], e = x[i + 3] - x[j + 3];
      d += a * a + b * b + c * c + e * e;
    }
    return d;
  }
  /** Semitones from the sung pitch to the nearest note of the scale, staying put near a boundary. */
  correction(period, tonic, scale, stay = 0.15) {
    const midi = 69 + 12 * Math.log2(sampleRate / period / 440);
    let best = -1, near = Infinity;
    for (let n = Math.floor(midi) - 11; n <= midi + 12; n++) {
      const far = Math.abs(n - midi) - (n === this.note ? stay : 0);
      if (far < near && (scale & (1 << ((n - tonic + 120) % 12)))) { near = far; best = n; }
    }
    this.note = best;
    return best < 0 ? 0 : best - midi;
  }
  track(a, b, listen) {
    this.s.push(a, b);
    this.acc += a + b;
    this.n++;
    if ((this.n & 3) === 0) { this.sw = (this.sw + 1) & 1023; this.small[this.sw] = this.acc / 8; this.acc = 0; }
    if ((this.n & 255) !== 0) return false;
    this.period = listen ? this.detect() : 0;
    this.voiced = this.period > 0;
    return true;
  }
  /** Take up the place in the song. Searches are always made at the same ones. */
  follow(p) {
    this.n = this.clock(p);
    if (this.moved) this.resetPitch();
    return this.moved;
  }
  resetPitch() {
    // Keep the delay line intact until pre-seek samples have played out.
    this.small.fill(0);
    this.acc = this.period = this.want = this.shift = 0;
    this.voiced = false; this.note = -1;
  }
}`;

/** Frames of delay through `ol-autopitch`: what reading between samples and a crossfade towards newer sound need. */
export const AUTOPITCH_FRAMES = 24;

/**
 * Vocal tuning as BandLab's sounds, measured from its renders. It reads the voice faster or slower, from 0 to 1.1 periods
 * behind, and jumps a whole period when it gets out of that range. The period is searched for in a frame of 30 ms and then
 * followed from one period to the next. The speed only changes then, all at once at full strength.
 *
 * Other than BandLab's, sound without a pitch keeps its speed, and after a while the reading point goes back to the start of
 * its range. So whatever came before is forgotten in every pause.
 */
defineWorklet('ol-autopitch', `${pitchTracker}
// Rounded up, so that the lowest pitch it finds stays under 66 Hz.
const GRID = Math.ceil(sampleRate / 8820), CELLS = 268, LAGS = CELLS / 2, HOP = GRID * LAGS, BACK = ${AUTOPITCH_FRAMES} + 20;
// Frames that a jump takes: of a whole period, and back home.
const QUICK = Math.round(sampleRate * 0.00073), SLOW = Math.round(sampleRate * 0.004);
registerProcessor('ol-autopitch', class extends PitchTracker {
  static get parameterDescriptors() { return clocked({ tonic: 0, scale: 4095, strength: 0.5, mix: 1, way: 0, vibrato: 0 }); }
  constructor() {
    super();
    this.center = ${AUTOPITCH_FRAMES};
    this.s = new Splicer(this.center);
    this.next = 0; this.last = 0; this.lost = 0; this.speed = 1;
    // Where the voice is on the whole, without its vibrato: \`mid\` for the note, \`steady\` and \`slower\` to tell a slide.
    this.mid = this.steady = this.slower = this.held = 0; this.pulls = false;
    this.cells = new Float64Array(CELLS); this.alike = new Float64Array(LAGS + 1);
  }
  resetPitch() {
    super.resetPitch();
    this.speed = 1; this.last = this.n;
    // Not before a search sees only sound from after the jump.
    this.next = Math.ceil((this.n + CELLS * GRID + BACK) / HOP) * HOP;
  }
  /** The period in the last 30 ms, or 0: the first lag that fits nearly as well as the best one (McLeod and Wyvill, 2005). */
  search() {
    const x = this.cells, r = this.alike, sum = this.s.sum, from = this.s.w + SIZE - BACK - CELLS * GRID;
    let all = 0;
    for (let i = 0; i < CELLS; i++) {
      let v = 0;
      for (let j = 1; j <= GRID; j++) v += sum[(from + i * GRID + j) & MASK];
      x[i] = v / GRID / 2; all += x[i] * x[i];
    }
    if (all < CELLS * 1e-6) return 0;
    let both = 2 * all;
    for (let t = 0; t <= LAGS; t++) {
      let v = 0;
      for (let i = 0; i + t < CELLS; i++) v += x[i] * x[i + t];
      r[t] = 2 * v / both; both -= x[t] * x[t] + x[CELLS - 1 - t] * x[CELLS - 1 - t];
    }
    let first = 1, top = 0, best = 0;
    while (first < LAGS && r[first] > 0) first++;
    first = Math.max(first, 6);
    const peak = (t) => r[t] >= r[t - 1] && r[t] > r[t + 1];
    for (let t = first; t < LAGS; t++) if (peak(t) && r[t] > top) top = r[t];
    if (top < 0.6) return 0;
    for (let t = first; t < LAGS && !best; t++) if (peak(t) && r[t] >= 0.9 * top) best = t;
    if (r[best] < 0.6) return 0;
    const a = r[best - 1], b = r[best + 1], bend = 2 * r[best] - a - b;
    return GRID * (best + (bend > 0 ? (b - a) / (2 * bend) : 0));
  }
  /** The period now, when it was \`period\` one period ago, or 0 when the last two periods are no longer alike. */
  followOn(period) {
    const x = this.s.sum, end = this.s.w + SIZE - BACK, low = Math.floor(period * 0.965), high = Math.ceil(period * 1.035);
    const cost = (t) => {
      const n = Math.round(t * 1.15);
      let xy = 0, power = 0;
      for (let i = 0; i < n; i++) { const a = x[(end - i) & MASK], b = x[(end - i - t) & MASK]; xy += a * b; power += a * a + b * b; }
      return power > 1e-11 ? 1 - 2 * xy / power : 1;
    };
    let best = low, least = Infinity, before = 0, after = 0, was = 0;
    for (let t = low; t <= high; t++) {
      const v = cost(t);
      if (v < least) { least = v; best = t; before = was; } else if (t === best + 1) after = v;
      was = v;
    }
    if (least > 0.4) return 0;
    const bend = before - 2 * least + after;
    return best > low && best < high && bend > 0 ? best + (before - after) / (2 * bend) : best;
  }
  /**
   * Semitones to go when some vibrato stays or only clear mistakes count. The vibrato is what the pitch does around its
   * average of the last 0.12 s. A new note begins where it was sung, and is brought to its place as that average forms.
   */
  milder(want, midi, begins, gentle, vibrato) {
    const note = midi + want, part = begins ? 1 : 1 - Math.exp(-(this.n - this.last) / (sampleRate * 0.12));
    if (begins) this.steady = this.slower = midi;
    if (begins || this.note !== this.held) { this.mid = note; this.held = this.note; this.pulls = false; }
    this.mid += (midi - this.mid) * (begins ? 0 : part);
    if (!gentle) return want + (note - this.mid - want) * vibrato;
    this.steady += (midi - this.steady) * part;
    this.slower += (this.steady - this.slower) * part;
    // On the way to another note, or sliding faster than two semitones a second.
    if (Math.abs(midi - this.steady) > 0.7 || Math.abs(this.steady - this.slower) > 0.25) { this.pulls = false; return 0; }
    const off = note - this.steady;
    // Once it helps, it does so until the note is right.
    this.pulls = Math.abs(off) > (this.pulls ? 0.1 : 0.3);
    return this.pulls ? off : 0;
  }
  /** Once a period, or every 15 ms while there is none. */
  update(tonic, scale, strength, way, vibrato) {
    const s = this.s, was = this.voiced;
    let period = this.voiced ? this.followOn(this.period) : 0;
    if (period < 6 * GRID || period > HOP * 1.1) period = this.search();
    this.voiced = period > 0;
    if (this.voiced) {
      this.period = period; this.lost = 0;
      let want = this.correction(period, tonic, scale, 0.4), slow = 0.25 * (1 - strength) ** 2;
      if (way === 1) slow *= 0.08;
      if (way === 2) slow += 0.05;
      if (way === 2 || vibrato > 0) want = this.milder(want, 69 + 12 * Math.log2(sampleRate / period / 440), !was, way === 2, vibrato);
      this.shift += (want - this.shift) * (slow > 0 ? 1 - Math.exp(-(this.n - this.last) / (sampleRate * slow)) : 1);
      this.speed = Math.pow(2, this.shift / 12);
    } else {
      this.shift = 0; this.speed = 1;
      if (++this.lost >= 8) {
        this.note = -1;
        // Not a whole period, so this one takes longer.
        if (s.d !== this.center && s.fade <= 0) { s.seam = SLOW; s.hopTo(this.center); }
      }
    }
    this.last = this.n;
    // While searching, at the same places of the song wherever playing began.
    this.next = this.voiced ? this.n + Math.floor(period / GRID) * GRID : (Math.floor(this.n / HOP) + 1) * HOP;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    this.follow(p);
    const s = this.s, goal = p.mix[0], frames = out[0].length;
    if (this.mix < 0) this.mix = goal;
    const strength = Math.min(1, Math.max(0, p.strength[0])), tonic = Math.round(p.tonic[0]), scale = Math.round(p.scale[0]);
    const way = Math.round(p.way[0]), vibrato = p.vibrato[0];
    // Once everything a search or a tap can reach is silent and all has settled, only the clock goes on.
    let loud = false;
    for (let c = 0; c < main.length && !loud; c++) for (let i = 0; i < frames; i++) if (main[c][i] !== 0) { loud = true; break; }
    this.idle = loud ? 0 : this.idle + frames;
    if (this.idle > 4096 && this.mix === goal) {
      this.voiced = false; this.note = -1; this.shift = 0; this.speed = 1; this.next = 0; s.d = this.center; s.fade = 0;
      return true;
    }
    for (let i = 0; i < frames; i++, this.n++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a;
      s.push(a, b);
      if (goal === 0) { this.voiced = false; this.shift = 0; this.speed = 1; if (this.mix === 0) { s.d = this.center; s.fade = 0; } }
      else if (this.n >= this.next) this.update(tonic, scale, strength, way, vibrato);
      if (this.voiced && s.fade <= 0) {
        const lag = s.d - this.center;
        s.seam = QUICK;
        if (lag < 0) s.hop(this.period); else if (lag > this.period * 1.1) s.hop(-this.period);
      }
      this.mix += (goal - this.mix) * 0.003;
      if (Math.abs(goal - this.mix) < 1e-4) this.mix = goal;
      const mix = this.mix, same = mix === 1;
      for (let c = 0; c < out.length; c++) {
        const wet = mix > 0 ? s.read(c) : 0;
        out[c][i] = same ? wet : wet * mix + s.tap(s.ring[c], this.center) * (1 - mix);
      }
      s.move(this.speed);
    }
    return true;
  }
});`);

/** Our AudioWorklet processors. Each is a self-contained module string; see engine/worklet.ts. */
import { defineWorklet } from '../engine/worklet.ts';

/** Frames of delay through `ol-drive`. */
export const DRIVE_FRAMES = 32;

/** Parameters are read once per block. Any message ends the processor. */
export const base = `
const k = (o) => Object.entries(o).map(([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }));
class Base extends AudioWorkletProcessor {
  constructor() { super(); this.dead = false; this.port.onmessage = () => { this.dead = true; }; }
}
const quiet = (x) => (x < 1e-15 && x > -1e-15 ? 0 : x);
// Sound from outside may hold NaN or Infinity, which would never leave a filter or follower again.
const ok = (x) => (x - x === 0 ? x : 0);
`;

/**
 * Gain computer for everything that turns sound up or down by its level. A node made with two inputs
 * listens to input 1 instead of input 0, also when nothing plays there. Levels are peaks in dBFS.
 *   thr/slope/knee  above thr, remove slope dB per dB
 *   expThr/expSlope below expThr, remove expSlope dB per dB; below shut, remove 80 dB
 *   range           most reduction of the compressor part
 * Options: ahead (look-ahead frames), gate (attack is the opening), ceiling (hard limit, linear).
 */
defineWorklet('ol-dynamics', `${base}
registerProcessor('ol-dynamics', class extends Base {
  static get parameterDescriptors() {
    return k({ thr: 0, slope: 0, knee: 0, makeup: 0, att: 0.005, rel: 0.1, range: 100, expThr: -200, expSlope: 0, shut: -200 });
  }
  constructor({ processorOptions: o }) {
    super();
    this.ahead = o.ahead || 0;
    this.gate = !!o.gate;
    this.ceiling = o.ceiling || Infinity;
    this.ring = [new Float32Array(this.ahead + 1), new Float32Array(this.ahead + 1)];
    this.at = 0;
    // The loudest peak of the last one to two buckets; long enough to bridge half a wave at 80 Hz.
    this.bucket = Math.max(this.ahead, Math.round(sampleRate * 0.0065));
    this.count = 0; this.now = 0; this.before = 0;
    this.gr = this.gate ? 80 : 0;
    this.gain = -1;
  }
  process([main, key], [out], p) {
    if (this.dead) return false;
    // Without active sound a browser gives an input no channels: that is silence, not a missing input.
    const src = key || main;
    const thr = p.thr[0], slope = p.slope[0], knee = p.knee[0], range = p.range[0];
    const expThr = p.expThr[0], expSlope = p.expSlope[0], shut = p.shut[0], makeup = p.makeup[0];
    const up = 1 - Math.exp(-4 / (sampleRate * Math.max(1e-5, p.att[0])));
    const down = 1 - Math.exp(-4 / (sampleRate * Math.max(1e-5, p.rel[0])));
    const frames = out[0].length, size = this.ahead + 1;
    for (let i = 0; i < frames; i += 4) {
      const end = Math.min(frames, i + 4);
      let peak = 0;
      for (let c = 0; c < src.length; c++) {
        for (let j = i; j < end; j++) { const v = Math.abs(ok(src[c][j])); if (v > peak) peak = v; }
      }
      if (peak > this.now) this.now = peak;
      const level = 20 * Math.log10(Math.max(this.now, this.before, 1e-10));
      this.count += 4;
      if (this.count >= this.bucket) { this.count = 0; this.before = this.now; this.now = 0; }
      const over = level - thr;
      let r = over * 2 >= knee ? slope * over : over * 2 > -knee ? slope * (over + knee / 2) ** 2 / (2 * knee) : 0;
      if (r > range) r = range;
      if (level < expThr) r += expSlope * (expThr - level);
      if (level < shut || r > 80) r = 80;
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
// Every fourth tap from the middle is zero and both halves are alike, so few are left to add up.
const far = [];
for (let i = 1; i < 64; i++) if (i % 4) far.push(i);
const offset = Int32Array.from(far), half = Float64Array.from(far, (i) => fir[64 + i]), PAIRS = far.length;
const shapes = [
  // Close to tanh and much cheaper.
  (x) => (x > 3 ? 1 : x < -3 ? -1 : x * (27 + x * x) / (27 + 9 * x * x)),
  (x) => (x > 1 ? 1 : x < -1 ? -1 : x),
  (x) => (x > 0 ? 1 - Math.exp(-x) : 0.6 * (Math.exp(x / 0.6) - 1)),
];
registerProcessor('ol-drive', class extends Base {
  static get parameterDescriptors() { return k({ gain: 1, bias: 0, shape: 0 }); }
  constructor() {
    super();
    // Written twice, so the newest samples can always be read in one straight run.
    this.x = [new Float64Array(128), new Float64Array(128)];
    this.y = [new Float64Array(512), new Float64Array(512)];
    this.i = 0; this.gain = -1; this.idle = 1e9;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const f = shapes[Math.round(p.shape[0])] || shapes[0], bias = p.bias[0], rest = f(bias);
    const frames = out[0].length;
    let loud = false;
    for (let c = 0; c < main.length && !loud; c++) for (let j = 0; j < frames; j++) if (Math.abs(main[c][j]) > 1e-9) { loud = true; break; }
    this.idle = loud ? 0 : this.idle + frames;
    if (this.idle > 1024) { this.gain = p.gain[0]; return true; }
    if (this.gain < 0) this.gain = p.gain[0];
    const step = (p.gain[0] - this.gain) / frames;
    const same = main.length < 2;
    for (let j = 0; j < frames; j++) {
      this.gain += step;
      const i = this.i = (this.i + 1) & 63;
      for (let c = 0; c < (same ? 1 : out.length); c++) {
        const x = this.x[c], y = this.y[c];
        x[i] = x[i + 64] = main[c] ? ok(main[c][j]) * this.gain : 0;
        y[i * 4] = y[i * 4 + 256] = f(x[i + 48] + bias) - rest;
        for (let s = 1; s < 4; s++) {
          let v = 0;
          for (let t = s, n = i + 64; t < TAPS; t += 4, n--) v += fir[t] * x[n];
          const at = i * 4 + s;
          y[at] = y[at + 256] = f(4 * v + bias) - rest;
        }
        const mid = i * 4 + 192;
        let v = fir[64] * y[mid];
        for (let t = 0; t < PAIRS; t++) { const d = offset[t]; v += half[t] * (y[mid - d] + y[mid + d]); }
        out[c][j] = v;
        if (same) this.x[1][i] = this.x[1][i + 64] = x[i];
      }
      if (same) {
        for (let s = 0; s < 4; s++) { const at = i * 4 + s; this.y[1][at] = this.y[1][at + 256] = this.y[0][at]; }
        if (out[1]) out[1][j] = out[0][j];
      }
    }
    this.gain = p.gain[0];
    return true;
  }
});`);

/** Fewer bits and a lower sample rate. */
defineWorklet('ol-crush', `${base}
registerProcessor('ol-crush', class extends Base {
  static get parameterDescriptors() { return k({ bits: 16, hold: 1 }); }
  constructor() { super(); this.phase = 1; this.held = [0, 0]; }
  process([main], [out], p) {
    if (this.dead) return false;
    const steps = Math.pow(2, p.bits[0] - 1), rate = 1 / Math.max(1, p.hold[0]);
    for (let i = 0; i < out[0].length; i++) {
      this.phase += rate;
      const take = this.phase >= 1;
      if (take) this.phase -= 1;
      for (let c = 0; c < out.length; c++) {
        const x = main[c] || main[0];
        if (take) this.held[c] = x ? Math.round(ok(x[i]) * steps) / steps : 0;
        out[c][i] = this.held[c];
      }
    }
    return true;
  }
});`);

/** One shape over and over; see `Graph.tempo`. When its place changes, the difference melts away in a few ms. */
defineWorklet('ol-cycle', `${base}
registerProcessor('ol-cycle', class extends Base {
  static get parameterDescriptors() { return k({ rate: 1, offset: 0 }); }
  constructor({ processorOptions: o }) { super(); this.shape = o.shape; this.rate = 0; this.offset = 0; this.last = 0; this.jump = 0; }
  process(_, [out], p) {
    if (this.dead) return false;
    const rate = p.rate[0], offset = p.offset[0], shape = this.shape, size = shape.length, melt = Math.exp(-1 / (sampleRate * 0.004));
    const moved = this.rate !== 0 && (rate !== this.rate || offset !== this.offset);
    this.rate = rate; this.offset = offset;
    for (let i = 0; i < out[0].length; i++) {
      const at = (currentFrame + i) / sampleRate * rate + offset, x = (at - Math.floor(at)) * size, n = Math.floor(x) % size;
      const v = shape[n] + (shape[(n + 1) % size] - shape[n]) * (x - n);
      if (i === 0 && moved) this.jump = this.last - v;
      this.last = v + this.jump;
      this.jump = quiet(this.jump * melt);
      for (let c = 0; c < out.length; c++) out[c][i] = this.last;
    }
    return true;
  }
});`);

/**
 * Plays each stretch of sound backwards as soon as it has been heard. Stretches begin where the
 * cycle does, see `Graph.tempo`. After a move the current one goes on until the next begins.
 */
defineWorklet('ol-reverse', `${base}
registerProcessor('ol-reverse', class extends Base {
  static get parameterDescriptors() { return k({ rate: 2, offset: 0 }); }
  constructor({ processorOptions: o }) {
    super();
    this.size = Math.ceil(o.max * sampleRate) * 2;
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.w = 0; this.pos = 0; this.end = 0; this.cell = 0; this.rate = 0; this.offset = 0; this.last = [0, 0]; this.jump = [0, 0];
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const rate = p.rate[0], offset = p.offset[0], len = sampleRate / rate, edge = Math.min(len / 4, sampleRate * 0.005);
    const melt = Math.exp(-1 / (sampleRate * 0.004)), moved = rate !== this.rate || offset !== this.offset;
    this.rate = rate; this.offset = offset;
    for (let i = 0; i < out[0].length; i++) {
      const place = (currentFrame + i) / sampleRate * rate + offset, cell = Math.floor(place), jumped = i === 0 && moved;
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
    const row = Math.round((1 - frac) * PHASES) * TAPS, from = this.w - whole - 1 - 7 + SIZE;
    let v = 0;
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

/** `percussive` (0 or 1) uses shorter hops, which keeps hits tight. */
defineWorklet('ol-shift', `${base}${splicer}
registerProcessor('ol-shift', class extends Base {
  static get parameterDescriptors() { return k({ ratio: 1, percussive: 0 }); }
  constructor() { super(); this.center = Math.round(sampleRate * 0.0145); this.s = new Splicer(this.center); }
  process([main], [out], p) {
    if (this.dead) return false;
    const s = this.s, ratio = p.ratio[0], half = Math.round(sampleRate * (p.percussive[0] ? 0.005 : 0.009));
    const low = this.center - half, high = this.center + half, min = Math.round(sampleRate * 0.0025);
    for (let i = 0; i < out[0].length; i++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a;
      s.push(a, b);
      if (s.fade <= 0) {
        if (s.d < low && ratio > 1) s.hop(s.fit(1, min, high - low));
        else if (s.d > high && ratio < 1) s.hop(-s.fit(-1, min, high - low));
        else if (ratio === 1 && s.d !== this.center) s.hopTo(this.center);
      }
      out[0][i] = s.read(0);
      if (out[1]) out[1][i] = s.read(1);
      s.move(ratio);
    }
    return true;
  }
});`);

/** Frames of delay through `ol-autopitch`. */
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
    this.period = 0; this.voiced = false; this.note = -1; this.want = 0; this.shift = 0; this.mix = -1;
  }
  /** YIN on a quarter-rate copy, then a precise search at full rate. Returns the period in frames, or 0. */
  detect() {
    const x = this.small, end = this.sw + 4096, diff = this.diff;
    let sum = 0, energy = 0, tau = 0;
    for (let i = 0; i < WINDOW; i++) { const v = x[(end - i) & 1023]; energy += v * v; }
    if (energy < WINDOW * 1e-7) return 0;
    const limit = this.voiced ? 0.3 : 0.15, shortest = Math.floor(this.rate / 1100);
    diff[0] = 1;
    for (let t = 1; t <= this.longest; t++) {
      let d = 0;
      for (let i = 0; i < WINDOW; i++) { const v = x[(end - i) & 1023] - x[(end - i - t) & 1023]; d += v * v; }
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
    for (let t = tau * 4 - 5; t <= tau * 4 + 5; t++) { const d = this.cost(t); if (d < low) { low = d; best = t; } }
    const a = this.cost(best - 1), b = this.cost(best + 1), bend = a - 2 * low + b;
    return best + (bend > 0 ? (a - b) / (2 * bend) : 0);
  }
  cost(t) {
    const s = this.s.sum, w = this.s.w + SIZE;
    let d = 0;
    for (let i = 0; i < FULL; i++) { const v = s[(w - i) & MASK] - s[(w - i - t) & MASK]; d += v * v; }
    return d;
  }
  /** Semitones from the sung pitch to the nearest note of the scale, staying put near a boundary. */
  correction(period, tonic, scale) {
    const midi = 69 + 12 * Math.log2(sampleRate / period / 440);
    let best = -1, near = Infinity;
    for (let n = Math.floor(midi) - 11; n <= midi + 12; n++) {
      const far = Math.abs(n - midi) - (n === this.note ? 0.15 : 0);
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
  resetPitch() {
    // Keep the delay line intact until pre-seek samples have played out.
    this.small.fill(0);
    this.n = this.acc = this.period = this.want = this.shift = 0;
    this.voiced = false; this.note = -1;
  }
}`;

defineWorklet('ol-autopitch', `${pitchTracker}
registerProcessor('ol-autopitch', class extends PitchTracker {
  static get parameterDescriptors() { return k({ tonic: 0, scale: 4095, strength: 0.5, mix: 1, reset: 0 }); }
  process([main], [out], p) {
    if (this.dead) return false;
    if (p.reset[0] !== this.reset) { this.resetPitch(); this.reset = p.reset[0]; }
    const s = this.s, goal = p.mix[0], frames = out[0].length;
    if (this.mix < 0) this.mix = goal;
    const strength = Math.min(1, Math.max(0, p.strength[0]));
    const glide = 1 - Math.exp(-256 / (sampleRate * (0.0005 + 0.25 * (1 - strength) ** 2)));
    for (let i = 0; i < frames; i++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a;
      if (this.track(a, b, goal > 0)) {
        if (this.voiced) this.want += (this.correction(this.period, Math.round(p.tonic[0]), Math.round(p.scale[0])) - this.want) * glide;
        else { this.want = 0; this.shift = 0; this.note = -1; }
      }
      const off = s.d - this.center;
      if (s.fade <= 0) {
        if (!this.voiced) { if (off !== 0) s.hopTo(this.center); }
        else if (Math.abs(off) > this.period * 0.55) s.hop(-Math.sign(off) * this.period);
      }
      if (this.voiced) this.shift += (this.want - this.shift) * 0.01;
      this.mix += (goal - this.mix) * 0.003;
      if (Math.abs(goal - this.mix) < 1e-4) this.mix = goal;
      const mix = this.mix, same = mix === 1;
      for (let c = 0; c < out.length; c++) {
        const wet = mix > 0 ? s.read(c) : 0;
        out[c][i] = same ? wet : wet * mix + s.tap(s.ring[c], this.center) * (1 - mix);
      }
      if (this.voiced) s.move(Math.pow(2, this.shift / 12)); else if (s.fade > 0) s.move(1);
    }
    return true;
  }
});`);

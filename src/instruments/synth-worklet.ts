/**
 * Every instrument's DSP: one polyphonic worklet with five kinds of voice (subtractive, FM,
 * modal/additive, plucked string, sample) and a small shared output stage.
 *
 * Notes arrive on a-rate "lane" params instead of messages, because param automation is
 * sample-accurate and also reliable on offline contexts. A lane holds 0 (nothing) or
 * 1 + velocity(12 bits) + pitch(7 bits) << 12 + the lane's note count(4 bits) << 19, so that a note
 * taking over from an equal one still shows as a change.
 * Macros arrive on k-rate params m0..m15, in the order of processorOptions.keys. The first `own` of them are the preset's;
 * the rest are the knobs every instrument has, which leave the sound exactly as it is until they are turned.
 *
 * A preset can add `layers`: more voices for the same note, each with settings of its own on top of the preset's.
 */
import { defineWorklet } from '../engine/worklet.ts';

export const LANES = 24;
export const MACROS = 16;

defineWorklet('openlabanda-synth', `
const LANES = ${LANES}, MACROS = ${MACROS}, MAX_VOICES = 40, CHUNK = 32;
const SR = sampleRate, TAU = Math.PI * 2, SIZE = 4096, MASK = SIZE - 1;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
/** Per-sample factor that falls 60 dB in t seconds. */
const fall = (t) => Math.exp(-6.9078 / (Math.max(t, 0.001) * SR));
/** Goes from 0 to 1 without a corner. */
const soft = (x) => (x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Counting numbers, spread evenly over 0..1. */
const spread = (n) => (n * 0.618034) % 1;
const random = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };

// Band-limited wavetables, two per octave, so nothing folds back above Nyquist.
const sine = new Float64Array(SIZE + 1);
for (let i = 0; i <= SIZE; i++) sine[i] = Math.sin((TAU * i) / SIZE);
const table = (harmonics, amp) => {
  const t = new Float32Array(SIZE + 1);
  for (let k = 1; k <= harmonics; k++) {
    const a = amp(k);
    if (a) for (let i = 0; i < SIZE; i++) t[i] += a * sine[(k * i) & MASK];
  }
  t[SIZE] = t[0];
  return t;
};
const waves = { saw: [], tri: [], sine: [] };
for (let j = 0; j <= 18; j++) {
  const h = Math.floor(512 / 2 ** (j / 2));
  waves.saw.push(table(h, (k) => 2 / Math.PI / k));
  waves.tri.push(table(Math.min(h, 64), (k) => (k & 1 ? (k & 2 ? -8 : 8) / (Math.PI * k) ** 2 : 0)));
  waves.sine.push(j ? waves.sine[0] : table(1, () => 1));
}
waves.pulse = waves.saw;
/** A wave given as the levels of its harmonics. Its tables are made when they are first heard. */
const drawn = new Map();
const custom = (amps) => {
  const key = amps.join();
  if (!drawn.has(key)) drawn.set(key, []);
  const list = drawn.get(key);
  return (l) => (list[l] = list[l] || table(Math.min(amps.length, Math.floor(512 / 2 ** (l / 2))), (k) => amps[k - 1]));
};
/** Smooth curve through b and c, f of the way along. */
const hermite = (a, b, c, d, f) => b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
const level = (hz) => clamp(Math.ceil(2 * Math.log2((1024 * hz) / SR)), 0, 18);

/** Zero-delay state variable filter. */
class Filter {
  constructor() { this.x = 0; this.y = 0; this.bp = 0; this.lp = 0; this.a = 0; this.b = 0; this.c = 0; }
  set(hz, q) {
    const g = Math.tan(Math.PI * clamp(hz / SR, 0.0005, 0.45));
    this.a = 1 / (1 + g * (g + 1 / q)); this.b = g * this.a; this.c = g * this.b;
  }
  /** Filters b[s..e) in place while moving smoothly to a new setting, so sweeps don't step. */
  sweep(b, s, e, hz, q) {
    let { a, b: g, c } = this;
    const fresh = !a, n = e - s;
    this.set(hz, q);
    if (fresh) { a = this.a; g = this.b; c = this.c; }
    const da = (this.a - a) / n, dg = (this.b - g) / n, dc = (this.c - c) / n;
    let x = this.x, y = this.y;
    for (let i = s; i < e; i++) {
      a += da; g += dg; c += dc;
      const d = b[i] - y, bp = a * x + g * d, lp = y + g * x + c * d;
      x = 2 * bp - x; y = 2 * lp - y; b[i] = lp;
    }
    this.x = x; this.y = y;
  }
  run(v) {
    const d = v - this.y, bp = this.a * this.x + this.b * d, lp = this.y + this.b * this.x + this.c * d;
    this.x = 2 * bp - this.x; this.y = 2 * lp - this.y; this.bp = bp; this.lp = lp;
    return lp;
  }
}

/** tanh with first-order antiderivative anti-aliasing. */
class Drive {
  constructor() { this.x = 0; this.f = 0; }
  run(x) {
    const m = Math.abs(x), f = m + Math.log1p(Math.exp(-2 * m)) - Math.LN2, d = x - this.x;
    const y = Math.abs(d) < 1e-4 ? Math.tanh((x + this.x) / 2) : (f - this.f) / d;
    this.x = x; this.f = f;
    return y;
  }
}

const env = new Float64Array(128), tl = new Float64Array(128), tr = new Float64Array(128);

class Voice {
  constructor(p, pitch, vel, rnd) {
    this.p = p; this.pitch = this.cur = pitch; this.off = 0; this.beat = 0; this.vel = vel; this.rnd = rnd;
    this.age = 0; this.held = true; this.killed = false; this.done = false; this.amp = vel ** 1.4;
    this.v = 0; this.pos = 0; this.stage = 0; this.drv = null;
    this.up = 1 / (Math.max(p.attack || 0, 0.0015) * SR);
    this.dk = p.sustain === undefined ? 1 : fall(p.decay);
    this.s = p.sustain === undefined ? 1 : p.sustain;
    this.vph = spread(pitch) * TAU;
    this.burst = p.knock ? { v: p.knock * vel * 1.6, k: fall(p.knocktime || 0.04), f: new Filter() } : null;
    if (this.burst) this.burst.f.set(p.knockhz || 200, 0.8);
  }
  release(t) { this.held = false; this.stage = 2; this.rk = fall(t); }
  letGo() { this.release(this.p.release); }
  kill() { this.killed = true; this.release(0.007); }
  /** How far into the current step of a pattern it is, in steps. */
  get into() { return this.beat - Math.floor(this.beat); }
  /** Opens and shuts the sound in the rhythm of the pattern, down to nothing between the steps. */
  gate(s, e) {
    const p = this.p, inc = p.arprate * p.bpm / (60 * SR), rise = 0.004 * SR * inc, open = clamp(p.arpgate || 0.8, 0.1, 0.98);
    let b = this.beat;
    for (let i = s; i < e; i++) {
      const at = Math.floor(b), u = b - at;
      env[i] *= u < open ? soft(u / rise) * soft((open - u) / (2 * rise)) * (1 - u / open) ** (p.arpfall || 0) * p.arp[at % p.arp.length][1] : 0;
      b += inc;
    }
    this.beat = b;
  }
  /** Amplitude for samples s..e. Releases aim just below zero so they really end. */
  envelope(s, e) {
    let v = this.v;
    for (let i = s; i < e; i++) {
      if (this.stage === 0) {
        this.pos += this.up;
        if (this.pos >= 1) { this.pos = 1; this.stage = 1; }
        v = this.pos * this.pos * (3 - 2 * this.pos);
      } else if (this.stage === 1) v = this.s + (v - this.s) * this.dk;
      else { v = (v + 0.001) * this.rk - 0.001; if (v <= 0) { v = 0; this.done = true; } }
      env[i] = v;
    }
    this.v = v;
    if (this.stage === 1 && v < 1e-5) this.done = true;
    if (this.p.arp && this.p.arprate > 0.01) this.gate(s, e);
  }
  hz(n) {
    const p = this.p, t = this.age / SR;
    if (this.cur !== this.pitch) {
      this.cur += (this.pitch - this.cur) * (1 - Math.exp((-4 * n) / (Math.max(p.glide || 0, 0.001) * SR)));
      if (Math.abs(this.pitch - this.cur) < 0.005) this.cur = this.pitch;
    }
    let x = this.cur + p.bend;
    if (p.vibrato) x += (p.vibrato / 100) * clamp((t - (p.vibdelay || 0)) / 0.5, 0, 1) * Math.sin(TAU * (p.vibrate || 5.2) * t + (p.vibdelay ? 0 : this.vph));
    if (p.sweep) x += p.sweep * Math.exp(-t / (p.sweeptime || 0.03));
    if (p.siren) x += p.siren * Math.sin(TAU * (p.sirenrate || 2) * t);
    if (p.arp && p.arprate > 0.01) x += p.arp[Math.floor(this.beat) % p.arp.length][0];
    this.age += n;
    return 440 * 2 ** ((x - 69) / 12);
  }
  /** Adds the knock or pluck noise, then writes the voice to the bus. */
  mix(L, R, s, e, stereo) {
    const b = this.burst, d = this.p.drivebus ? 0 : this.p.drive || 0;
    if (b && b.v > 1e-5) for (let i = s; i < e; i++) {
      b.f.run((this.rnd() * 2 - 1) * b.v); b.v *= b.k; tl[i] += b.f.bp; if (stereo) tr[i] += b.f.bp;
    }
    if (d) {
      const g = 1 + d * d * 14, o = g ** -0.35;
      this.drv = this.drv || [new Drive(), new Drive()];
      for (let i = s; i < e; i++) {
        const a = env[i] * this.amp * g, l = this.drv[0].run(tl[i] * a) * o;
        L[i] += l; R[i] += stereo ? this.drv[1].run(tr[i] * a) * o : l;
      }
    } else for (let i = s; i < e; i++) {
      const a = env[i] * this.amp, l = tl[i] * a;
      L[i] += l; R[i] += stereo ? tr[i] * a : l;
    }
  }
}

class Subtractive extends Voice {
  constructor(p, pitch, vel, rnd) {
    super(p, pitch, vel, rnd);
    this.units = [];
    const n = p.unison || 1;
    for (const [wave, semis, gain, width] of p.oscs) {
      const count = wave === 'sine' ? 1 : n, own = Array.isArray(wave) && custom(wave);
      for (let u = 0; u < count; u++) {
        const pos = count > 1 ? (2 * u) / (count - 1) - 1 : 0;
        this.units.push({
          t: own ? null : waves[wave], own, r: 2 ** (semis / 12), g: gain / Math.sqrt(count), w: wave === 'pulse' ? width || 0.5 : 0,
          pos: pos + (count > 2 ? (rnd() - 0.5) * 0.15 : 0), pan: pos * (u & 1 ? -1 : 1), ph: n > 1 ? spread(this.units.length) : 0,
        });
      }
    }
    this.stereo = n > 1 && p.width > 0;
    this.f = [new Filter(), new Filter(), new Filter(), new Filter()];
    this.air = p.noise !== undefined ? new Filter() : null;
    this.cut = 0;
  }
  render(L, R, s, e) {
    const p = this.p, t = this.age / SR, hz = this.hz(e - s), st = this.stereo;
    for (let i = s; i < e; i++) tl[i] = tr[i] = 0;
    for (const u of this.units) {
      const f = hz * u.r * 2 ** ((u.pos * (p.detune || 0)) / 1200), inc = f / SR, tab = u.own ? u.own(level(f)) : u.t[level(f)];
      const gl = u.g * (st ? 1 - u.pan * p.width * 0.8 : 1), gr = u.g * (1 + u.pan * p.width * 0.8);
      const width = u.w ? clamp(u.w + (p.pwm ? p.pwm * 0.3 * Math.sin(TAU * 0.7 * t + this.vph) : 0), 0.05, 0.95) : 0;
      let w = u.last || width;
      const dw = (width - w) / (e - s);
      u.last = width;
      let ph = u.ph;
      for (let i = s; i < e; i++) {
        let x = ph * SIZE, k = x | 0, y = tab[k] + (x - k) * (tab[k + 1] - tab[k]);
        if (w) {
          x = ph + w; if (x >= 1) x -= 1;
          x *= SIZE; k = x | 0; y -= tab[k] + (x - k) * (tab[k + 1] - tab[k]);
          w += dw;
        }
        tl[i] += y * gl; if (st) tr[i] += y * gr;
        ph += inc; if (ph >= 1) ph -= 1;
      }
      u.ph = ph;
    }
    if (this.air) {
      this.air.set(hz * (p.noisetrack || 2), p.noiseq || 1.5);
      const g = p.noise * (1 + (p.chiff || 0) * Math.exp(-t / 0.03)) * 1.5;
      for (let i = s; i < e; i++) { this.air.run((this.rnd() * 2 - 1) * g); tl[i] += this.air.bp; if (st) tr[i] += this.air.bp; }
    }
    if (p.cutoff) {
      const fa = p.fattack || 0.001, fs = p.fsustain || 0;
      // Where the filter should be at the end of the step, however long that is: blocks cut the steps differently each time.
      const t = p.arp && p.arprate > 0.01 ? this.into * 60 / (p.arprate * p.bpm) : this.age / SR, fe = t < fa ? t / fa : fs + (1 - fs) * Math.exp((-6.9 * (t - fa)) / (p.fdecay || 1));
      const track = p.track === undefined ? 0.5 : p.track, velf = p.velf === undefined ? 2 : p.velf;
      const oct = Math.log2(p.cutoff) + (track * (this.cur - 60)) / 12 + (p.envamt || 0) * fe + velf * (this.vel - 0.6)
        + (p.wah ? p.wah * Math.sin(TAU * (p.wahrate || 0.2) * t + this.vph) : 0);
      this.cut = this.cut ? oct + (this.cut - oct) * 0.4 ** ((e - s) / CHUNK) : oct;
      const fc = clamp(2 ** this.cut, 30, 18000), q = 0.7 + (p.res || 0) ** 2 * 14, f = this.f;
      for (let c = 0; c < (st ? 2 : 1); c++) {
        const b = c ? tr : tl;
        f[c].sweep(b, s, e, fc, q);
        if (p.poles === 4) f[c + 2].sweep(b, s, e, fc, 0.7);
      }
    }
    this.envelope(s, e);
    this.mix(L, R, s, e, st);
  }
}

/** Operators [ratio, level or index, decay, sustain, target (-1 = heard), velocity amount], modulators first. */
class Fm extends Voice {
  constructor(p, pitch, vel, rnd) {
    super(p, pitch, vel, rnd);
    const hz = 440 * 2 ** ((pitch - 69) / 12), key = 2 ** ((60 - pitch) / 30);
    this.ops = p.ops.map(([ratio, amount, decay, sus, to, sens]) => {
      let a = amount * (vel / 0.6) ** (sens || 0);
      if (to >= 0) {
        a *= 6 ** (p.bright - 0.5) * key;
        // Carson's rule: keep the sidebands below Nyquist.
        a = Math.min(a, Math.max(0, (0.45 * SR / hz - p.ops[to][0]) / ratio - 1.5));
      }
      return { ratio, a: a * (1 - sus), s: a * sus, k: fall(decay * (p.decay || 1) * key), to, ph: 0, m: 0 };
    });
  }
  render(L, R, s, e) {
    const inc = this.hz(e - s) / SR, ops = this.ops, n = ops.length;
    for (let i = s; i < e; i++) {
      let out = 0;
      for (let j = 0; j < n; j++) {
        const o = ops[j];
        let x = o.ph + o.m; x = (x - Math.floor(x)) * SIZE;
        const k = x | 0, y = (sine[k] + (x - k) * (sine[k + 1] - sine[k])) * (o.a + o.s);
        o.m = 0; o.a *= o.k; o.ph += inc * o.ratio; if (o.ph >= 1) o.ph -= Math.floor(o.ph);
        if (o.to < 0) out += y; else ops[o.to].m += y / TAU;
      }
      tl[i] = out;
    }
    let left = 0;
    for (const o of ops) if (o.to < 0) left += Math.abs(o.a) + Math.abs(o.s);
    this.envelope(s, e);
    if (left < 1e-5) this.done = true;
    this.mix(L, R, s, e, false);
  }
}

/** A bank of (usually decaying) partials: struck strings, bars, bells and organ pipes. */
class Modal extends Voice {
  constructor(p, pitch, vel, rnd) {
    super(p, pitch, vel, rnd);
    this.modes = [];
    this.base = 440 * 2 ** ((pitch - 69) / 12); this.ratio = 1;
    const f0 = this.base, w = p.width || 0;
    const add = (f, a, t60, i) => {
      if (f > SR * 0.45 || Math.abs(a) < 1e-5) return;
      const pan = (((i * 0.618) % 1) * 2 - 1) * w, ph = p.sustained ? rnd() * TAU : 0;
      this.modes.push({ f, x: a * Math.cos(ph), y: a * Math.sin(ph), k: t60 ? fall(t60) : 1, l: 1 - pan, r: 1 + pan, c: 0, s: 0 });
    };
    if (p.modes) {
      const slope = (0.5 - p.bright) * 3 + (p.velb || 1.6) * (0.6 - vel);
      const key = p.sustained ? 0 : 2 ** ((60 - pitch) / (p.keydecay || 24));
      p.modes.forEach(([ratio, a, d], i) => {
        a *= Math.max(1, ratio) ** -slope;
        const t = p.sustained ? d || 0 : p.decay * d * key;
        add(f0 * ratio, p.twin ? a * 0.6 : a, t, i);
        if (p.twin) add(f0 * ratio * 2 ** (p.twin / 1200), a * 0.4, t, i + 3);
      });
    } else {
      // A stiff string struck by a felt hammer: harder and brighter with velocity, two decay rates.
      const B = p.inharm * clamp(2 ** ((pitch - 60) / 9), 0.25, 20), hammer = 1400 * 5 ** (p.bright - 0.5) * 2 ** (2.6 * (vel - 0.6)) * 2 ** ((pitch - 60) / 36);
      const T = p.decay * 2 ** ((60 - pitch) / 16);
      for (let n = 1; n <= 48; n++) {
        const f = (n * f0 * Math.sqrt(1 + B * n * n)) / Math.sqrt(1 + B);
        // Mixed signs keep the partials from piling up into one spike.
        const a = (Math.sin(n * n * 0.7) > 0 ? 1 : -1) * ((Math.abs(Math.sin(n * Math.PI * p.strike)) + 0.08) / n ** p.tilt) * Math.exp(-(f - f0) / hammer) * (f / (f + 70));
        const t = T / (1 + p.damp * (f - f0) / 1000), cents = p.twin * (0.6 + 0.8 * rnd());
        add(f * 2 ** (-0.25 * cents / 1200), a * 0.75, t * 0.45, n);
        add(f * 2 ** (0.75 * cents / 1200), a * 0.25, t * 1.6, n + 5);
      }
    }
  }
  render(L, R, s, e) {
    const ratio = this.hz(e - s) / this.base, turn = ratio !== this.ratio || this.age <= CHUNK;
    this.ratio = ratio;
    for (let i = s; i < e; i++) tl[i] = tr[i] = 0;
    for (let j = this.modes.length - 1; j >= 0; j--) {
      const m = this.modes[j], gl = m.l, gr = m.r;
      if (turn || !m.c) { const w = (TAU * m.f * ratio) / SR; m.c = Math.cos(w) * m.k; m.s = Math.sin(w) * m.k; }
      const c = m.c, q = m.s;
      let x = m.x, y = m.y;
      for (let i = s; i < e; i++) {
        tl[i] += y * gl; tr[i] += y * gr;
        const n = c * x - q * y; y = q * x + c * y; x = n;
      }
      m.x = x; m.y = y;
      if (x * x + y * y < 1e-11) { this.modes[j] = this.modes[this.modes.length - 1]; this.modes.pop(); }
    }
    this.envelope(s, e);
    if (!this.modes.length) this.done = true;
    this.mix(L, R, s, e, true);
  }
}

/** Plucked string: a tuned delay loop with a loss filter, started from the shape of the pluck. */
const lines = [];
class Pluck extends Voice {
  constructor(p, pitch, vel, rnd) {
    super(p, pitch, vel, rnd);
    const hz = 440 * 2 ** ((pitch - 69) / 12), period = SR / hz, w = TAU * hz / SR;
    const bright = p.bright + (vel - 0.6) * 0.7;
    this.a = clamp(p.damp * 4 ** (0.5 - bright) * (220 / hz), 0.002, 0.75);
    this.pd = Math.atan2(this.a * Math.sin(w), 1 - this.a * Math.cos(w)) / w;
    const mag = (1 - this.a) / Math.sqrt(1 - 2 * this.a * Math.cos(w) + this.a * this.a);
    this.g = Math.min(0.99995, 10 ** (-3 / (hz * p.decay * 2 ** ((57 - pitch) / 24))) / mag);
    this.buf = (lines.pop() || new Float32Array(8192)).fill(0);
    const n = Math.ceil(period) + 8, b = p.pick, norm = Math.sqrt(b * (1 - b));
    const k = 1 - Math.exp((-TAU * clamp(p.hard * 8 ** (bright - 0.5) * 2 ** ((pitch - 57) / 24), 60, 16000)) / SR);
    const len = Math.ceil(period), grit = Float32Array.from({ length: len }, () => (rnd() * 2 - 1) * (p.grit || 0));
    let y = 0, z = 0;
    for (let i = -3 * len; i < n; i++) {
      const at = (((i / period) % 1) + 1) % 1, x = (at < b ? norm / b : -norm / (1 - b)) + grit[Math.min(len - 1, Math.floor(at * len))];
      y += (x - y) * k; z += (y - z) * k;
      if (i >= 0) this.buf[i] = z;
    }
    this.w = n; this.lp = this.buf[n - 1];
  }
  render(L, R, s, e) {
    const p = this.p, B = this.buf, period = SR / this.hz(e - s), d = Math.max(2.1, period - this.pd), a = this.a, g = this.g;
    const tap = Math.max(1, Math.round(period * (p.pickup || 0))), pk = p.pickup ? 0.8 : 0;
    const whole = Math.ceil(d), u = whole - d;
    const c0 = (-u * (u - 1) * (u - 2)) / 6, c1 = ((u + 1) * (u - 1) * (u - 2)) / 2, c2 = (-(u + 1) * u * (u - 2)) / 2, c3 = ((u + 1) * u * (u - 1)) / 6;
    let w = this.w, lp = this.lp;
    for (let i = s; i < e; i++) {
      const j = w - whole + 8192;
      const y = c0 * B[(j - 1) & 8191] + c1 * B[j & 8191] + c2 * B[(j + 1) & 8191] + c3 * B[(j + 2) & 8191];
      lp = y + a * (lp - y);
      const v = lp * g;
      B[w] = v;
      tl[i] = v - pk * B[(w - tap) & 8191];
      w = (w + 1) & 8191;
    }
    this.w = w; this.lp = lp;
    this.envelope(s, e);
    this.mix(L, R, s, e, false);
    if (this.done) lines.push(B);
  }
}

/** Plays a stretch of recorded or pre-rendered audio. */
class Sample extends Voice {
  constructor(p, pitch, vel, rnd, pad, audio) {
    super(p, pitch, vel, rnd);
    this.pad = pad; this.data = audio.channels; this.rate = audio.rate / SR;
    this.at = pad.offset * audio.rate;
    this.end = Math.min(this.data[0].length, pad.length > 0 ? this.at + pad.length * audio.rate : Infinity);
    this.root = p.mode ? pitch - pad.pitch : 0;
    // What there is of the sound before the part and after it, in the direction it plays.
    let before = this.at, after = this.data[0].length - this.end;
    // Backwards is the same way through a mirror: a place in the sound is counted from here.
    this.mirror = pad.reversed ? this.at + this.end - 1 : -1;
    if (pad.reversed) [before, after] = [after, before];
    this.from = this.at;
    // A pad that plays to the end would never stop.
    this.round = pad.loop && (p.mode || !pad.oneShot) && this.end - this.at > 2 ? this.end - this.at : 0;
    this.again = false;
    // The seam: the end goes over into what comes before the start, or the start comes out of what follows the end.
    // Either way a round lasts exactly as long as the part. A sound that has neither fades out and in.
    this.seam = Math.min(0.005 * audio.rate, this.round / 2);
    this.lead = before >= this.seam; this.trail = !this.lead && after >= this.seam;
    this.rise = this.lead ? 0 : this.trail ? this.seam : this.seam / 5;
    // At the lowest attack a hit keeps its own start; starting mid-sample gets a very short fade.
    const attack = pad.attack ?? p.attack;
    this.up = 1 / ((attack > 0.0011 ? attack : before > 0 ? 0.001 : 1 / SR) * SR);
    const pan = clamp(pad.pan * (p.width === undefined ? 1 : p.width), -1, 1);
    this.gl = pad.gain * Math.min(1, 1 - pan); this.gr = pad.gain * Math.min(1, 1 + pan);
    this.lp = [new Filter(), new Filter()];
    this.fade = 1;
  }
  letGo() { if (this.p.mode || !this.pad.oneShot) this.release(this.pad.release ?? this.p.release); }
  /** The sound at a place that may lie between two samples. */
  look(d, at) {
    if (this.mirror >= 0) at = Math.max(0, this.mirror - at);
    const k = Math.floor(at), x1 = d[k], x0 = k ? d[k - 1] : x1, x2 = k + 1 < d.length ? d[k + 1] : 0, x3 = k + 2 < d.length ? d[k + 2] : 0;
    return hermite(x0, x1, x2, x3, at - k);
  }
  /** The same in a loop, where one round goes over into the next. */
  loop(d, at) {
    const { round, seam, rise } = this, y = this.look(d, at), left = this.end - at, gone = at - this.from;
    if (this.again && gone < rise) {
      const w = gone / rise;
      return y * w + (this.trail ? this.look(d, at + round) * (1 - w) : 0);
    }
    if (this.trail || left >= seam) return y;
    const w = left / seam;
    return y * w + (this.lead ? this.look(d, at - round) * (1 - w) : 0);
  }
  render(L, R, s, e) {
    const p = this.p, D = this.data, st = D.length > 1, end = this.end, round = this.round;
    let left = this.at;
    this.age += e - s;
    const inc = this.rate * 2 ** ((this.root + this.pad.tune + (p.tune || 0) + p.bend) / 12);
    const fc = (this.pad.tone ?? (p.tone || 20000)) * (p.veltone ? 2 ** (3.2 * (this.vel - 1)) : 1), open = fc > 17000;
    if (!open) { this.lp[0].set(fc, 0.7); this.lp[1].set(fc, 0.7); }
    const tail = 0.002 * SR * inc, dk = p.length < 1 ? fall(0.03 * 100 ** p.length) : 1;
    this.envelope(s, e);
    for (let i = s; i < e; i++) {
      let at = left + (i - s) * inc;
      if (at >= end) {
        if (!round) { this.done = true; break; }
        const back = Math.floor((at - this.from) / round) * round;
        at -= back; left -= back; this.again = true;
      }
      let g = env[i] * this.amp * this.fade;
      this.fade *= dk;
      if (!round && end - at < tail) g *= (end - at) / tail;
      for (let c = 0; c < (st ? 2 : 1); c++) {
        let y = round ? this.loop(D[c], at) : this.look(D[c], at);
        if (!open) y = this.lp[c].run(y);
        y *= g;
        if (!c) { L[i] += y * this.gl; if (!st) R[i] += y * this.gr; } else R[i] += y * this.gr;
      }
    }
    this.at = left + (e - s) * inc;
    if (this.fade < 1e-4) this.done = true;
  }
}

const delayed = (line, w, ms) => {
  const x = w - ms * 0.001 * SR + 4096, k = Math.floor(x);
  return hermite(line[(k - 1) & 4095], line[k & 4095], line[(k + 1) & 4095], line[(k + 2) & 4095], x - k);
};
/** Keeps a note inside the range of MIDI by whole octaves. */
const fold = (x) => { while (x > 127) x -= 12; while (x < 0) x += 12; return x; };
const switches = { octave: true, mono: true };
const kinds = { sub: Subtractive, fm: Fm, modal: Modal, pluck: Pluck, sample: Sample };
const WIDE = Math.min(1000, Math.round(0.0113 * SR));
const laneNames = Array.from({ length: LANES }, (_, i) => 'l' + i);
const macroNames = Array.from({ length: MACROS }, (_, i) => 'm' + i);

registerProcessor('openlabanda-synth', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      ...laneNames.map((name) => ({ name, defaultValue: 0, automationRate: 'a-rate' })),
      ...macroNames.map((name) => ({ name, defaultValue: 0, automationRate: 'k-rate' })),
      { name: 'bend', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'kill', defaultValue: 0, automationRate: 'a-rate' },
      { name: 'song', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'fine', defaultValue: 0, automationRate: 'k-rate' },
    ];
  }
  constructor({ processorOptions: o }) {
    super();
    this.p = { ...o.preset, bend: 0 }; this.keys = o.keys;
    // A parameter only holds 24 bits. For the knobs that presets didn't have before, it stands for the preset's own number.
    this.own = o.own === undefined ? o.keys.length : o.own; this.usual = o.keys.map((k) => this.p[k]);
    this.layers = [this.p, ...(o.preset.layers || []).map((layer) => Object.assign(Object.create(this.p), layer))];
    this.pads = o.pads || []; this.audio = o.audio || {};
    this.voices = []; this.held = []; this.events = []; this.notes = 0;
    this.last = new Float32Array(LANES); this.killed = 0; this.quiet = 1e9; this.first = true; this.dead = false;
    this.L = new Float64Array(128); this.R = new Float64Array(128);
    this.drive = [new Drive(), new Drive()]; this.cab = [new Filter(), new Filter()];
    this.body = (this.p.body || []).map(([hz, q, gain]) => {
      const f = [new Filter(), new Filter()]; f.forEach((x) => x.set(hz, q)); return { f, gain: gain / q };
    });
    this.line = new Float32Array(4096); this.w = 0; this.song = 0;
    this.toned = false; this.tone = [new Filter(), new Filter()]; this.thin = [new Filter(), new Filter()];
    if (this.p.lowcut) for (const f of this.thin) f.set(this.p.lowcut, 0.7);
    this.side = new Float32Array(1024); this.sideAt = 0;
    this.port.onmessage = ({ data }) => {
      if (data.dispose) { this.dead = true; this.voices = []; return; }
      Object.assign(this.audio, data.audio);
      if (data.pads) this.pads = data.pads;
    };
  }
  start(lane, code) {
    const p = this.p, key = ((code - 1) >> 12) & 127, vel = ((code - 1) & 4095) / 4095;
    const pitch = p.octave ? fold(key + 12 * Math.round(p.octave)) : key;
    for (const v of this.voices) if (v.held && v.lane === lane) v.kill();
    this.held = this.held.filter((h) => h.lane !== lane);
    this.held.push({ lane, pitch });
    let pad, audio;
    if (p.kind === 'sample') {
      pad = p.mode ? this.pads.find((x) => x.pitch === Math.round(p.pad)) || this.pads[0] : this.pads.find((x) => x.pitch === pitch);
      audio = pad && this.audio[pad.assetId];
      if (!audio) return;
      // The softest hit there is, MIDI velocity 1, is no strike: some songs have one wherever a key was let go.
      if (pad.chokeGroup && !p.mode && vel > 0.01) for (const v of this.voices) if (v.pad.chokeGroup === pad.chokeGroup) v.kill();
    } else if (p.glide > 0.001 || p.mono) {
      // Overlapping notes slide; notes struck together stay a chord, unless there is only one voice.
      const v = this.voices.find((x) => x.held && (p.mono || x.age > 0.03 * SR));
      if (v) { this.move(v.lane, pitch, lane); return; }
      if (p.mono) for (const x of this.voices) if (!x.killed) x.kill();
    }
    let live = this.voices.filter((v) => !v.killed);
    const need = this.layers.length;
    // Steal whole notes together so layered presets neither overflow MAX_VOICES nor orphan upper layers.
    while (live.length + need > MAX_VOICES) {
      const victim = live.find((v) => !v.held) || live[0];
      if (!victim) break;
      const { note } = victim;
      for (const v of live) if (v.note === note) v.kill();
      live = live.filter((v) => !v.killed);
    }
    const note = ++this.notes;
    // Chance of its own for each note: the same note sounds the same wherever playing started and whatever
    // was played before it. What our sound is missing from an imported song was measured against it.
    this.layers.forEach((q, i) => {
      const at = i ? fold(pitch + (q.semis || 0)) : pitch;
      const v = new kinds[q.kind](q, at, vel, random(Math.imul(pitch, 0x9e3779b1) + i), pad, audio);
      if (i) { v.off = at - pitch; v.amp *= (q.level === undefined ? 1 : q.level) * (p.blend === undefined ? 1 : p.blend); }
      v.lane = lane;
      v.note = note;
      this.voices.push(v);
    });
  }
  /** All that sounds for one key goes to another pitch, and from now on belongs to the lane "to". */
  move(from, pitch, to) {
    for (const v of this.voices) if (v.held && v.lane === from) {
      v.pitch = pitch + v.off; v.lane = to;
      // Struck at the same moment: nothing has been heard yet, so there is nothing to slide from.
      if (!v.age) v.cur = v.pitch;
    }
  }
  stop(lane) {
    this.held = this.held.filter((h) => h.lane !== lane);
    if (!this.voices.some((v) => v.held && v.lane === lane)) return;
    // Letting go of a slide returns to the note still held under it.
    const back = (this.p.glide > 0.001 || this.p.mono) && this.held.findLast((h) => !this.voices.some((x) => x.held && x.lane === h.lane));
    if (back) this.move(lane, back.pitch, back.lane);
    // A one-shot rings on, but no longer belongs to the lane, whose next note must not cut it.
    else for (const v of this.voices) if (v.held && v.lane === lane) { v.letGo(); v.lane = -1; }
  }
  render(s, end) {
    // In steps counted from the start of the song, or a note would sound a little different wherever playing starts.
    const step = Math.round(currentFrame + this.song * SR);
    for (let e; s < end; s = e) {
      e = Math.min(end, s + CHUNK - ((((step + s) % CHUNK) + CHUNK) % CHUNK));
      for (const v of this.voices) v.render(this.L, this.R, s, e);
      if (this.voices.some((v) => v.done)) this.voices = this.voices.filter((v) => !v.done);
    }
  }
  output(oL, oR) {
    const p = this.p, B = [this.L, this.R], n = oL.length;
    if (this.body.length) for (let c = 0; c < 2; c++) {
      const b = B[c], dry = p.dry === undefined ? 1 : p.dry, wet = p.resonance === undefined ? 1 : p.resonance;
      for (let i = 0; i < n; i++) {
        let y = b[i] * dry;
        for (const m of this.body) { m.f[c].run(b[i]); y += m.f[c].bp * m.gain * wet; }
        b[i] = y;
      }
    }
    if (p.drivebus) for (let c = 0; c < 2; c++) {
      const b = B[c], d = p.drive, g = 1 + d * d * p.drivebus, o = g ** -0.2;
      if (d > 0) for (let i = 0; i < n; i++) b[i] = this.drive[c].run(b[i] * g * 0.4) * o * 2.5;
      if (p.cab) { this.cab[c].set(p.cab, 0.75); for (let i = 0; i < n; i++) b[i] = this.cab[c].run(b[i]); }
    }
    if (p.lowcut) for (let c = 0; c < 2; c++) {
      const b = B[c], f = this.thin[c];
      for (let i = 0; i < n; i++) { const v = b[i]; f.run(v); b[i] = v - f.bp / 0.7 - f.lp; }
    }
    // Samples have a tone of their own, for each pad. Fully open it isn't there at all. Once turned, it stays until the instrument is silent, or it would click.
    const tone = p.kind === 'sample' ? 20000 : p.tone;
    if (tone < 19999 && !this.toned) {
      this.toned = true;
      for (let c = 0; c < 2; c++) { this.tone[c] = new Filter(); this.tone[c].y = B[c][0]; }
    } else if (this.toned && !this.voices.length && this.quiet > 0.1 * SR) this.toned = tone < 19999;
    if (this.toned) for (let c = 0; c < 2; c++) this.tone[c].sweep(B[c], 0, n, tone, 0.7);
    const ch = p.chorus || 0, tm = p.trem || 0, W = this.line, rate = p.chorusrate || 0.6, start = currentFrame;
    for (let i = 0; i < n; i++) {
      let l = this.L[i], r = this.R[i];
      const t = (start + i) / SR + this.song;
      if (ch) {
        W[this.w] = (l + r) * 0.5;
        const m = Math.sin(TAU * rate * t), q = Math.cos(TAU * rate * t), depth = p.chorusdepth || 1.8;
        l = l * (1 - 0.3 * ch) + 0.6 * ch * delayed(W, this.w, 7 + depth * m); r = r * (1 - 0.3 * ch) + 0.6 * ch * delayed(W, this.w, 8.3 + depth * q);
        this.w = (this.w + 1) & 4095;
      }
      if (tm) {
        const m = Math.sin(TAU * (p.tremrate || 5) * t) * 0.5, k = p.trempan ? -1 : 1;
        l *= 1 - tm * (0.5 + m); r *= 1 - tm * (0.5 + k * m);
      }
      if (p.widen !== undefined) {
        // The middle a moment later, added to one side and taken from the other: together they are what they were.
        const S = this.side, d = S[(this.sideAt + 1024 - WIDE) & 1023] * p.widen * 0.7;
        S[this.sideAt] = (l + r) * 0.5; this.sideAt = (this.sideAt + 1) & 1023;
        l += d; r -= d;
      }
      l *= p.gain; r *= p.gain;
      // A ceiling just under full scale; everything below 0.8 passes untouched.
      if (l > 0.8 || l < -0.8) l = Math.sign(l) * (0.8 + 0.18 * Math.tanh((Math.abs(l) - 0.8) / 0.18));
      if (r > 0.8 || r < -0.8) r = Math.sign(r) * (0.8 + 0.18 * Math.tanh((Math.abs(r) - 0.8) / 0.18));
      oL[i] = l; oR[i] = r;
    }
  }
  process(_, [[oL, oR]], params) {
    if (this.dead) return false;
    const p = this.p, events = this.events, n = oL.length;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i], usual = this.usual[i], set = params[macroNames[i]][0];
      const to = i >= this.own && set === Math.fround(usual) ? usual : set, d = to - p[key];
      if (d) p[key] = this.first || switches[key] || Math.abs(d) < 1e-4 * Math.abs(to) + 1e-6 ? to : p[key] + d * 0.3;
    }
    p.bend = params.bend[0];
    this.first = false;
    for (let l = 0; l < LANES; l++) {
      const a = params[laneNames[l]];
      let last = this.last[l];
      if (a.length === 1 && a[0] === last) continue;
      for (let i = 0; i < a.length; i++) if (a[i] !== last) { last = a[i]; events.push({ i, l, v: last }); }
      this.last[l] = last;
    }
    const k = params.kill;
    for (let i = 0; i < k.length; i++) if (k[i] !== this.killed) { this.killed = k[i]; events.push({ i, l: -1, v: -1 }); }
    if (!events.length && !this.voices.length && this.quiet > 0.15 * SR) return true;
    // Not while something rings: chorus and tremolo would jump.
    if (!this.voices.length) this.song = params.song[0] + params.fine[0];
    this.L.fill(0); this.R.fill(0);
    let at = 0;
    if (events.length) {
      events.sort((a, b) => a.i - b.i || (a.v % 524288) - (b.v % 524288));
      for (const { i, l, v } of events) {
        this.render(at, i); at = i;
        if (v > 0) this.start(l, v); else if (v === 0) this.stop(l);
        else { this.held = []; for (const x of this.voices) x.kill(); }
      }
      events.length = 0;
    }
    this.render(at, n);
    this.quiet = this.voices.length ? 0 : this.quiet + n;
    this.output(oL, oR);
    return true;
  }
});
`);

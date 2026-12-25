import { pitchTracker } from './processors.ts';

// Two overlapping pitch-synchronous grains. Their centres land on successive
// output pulses, but each reads the original at normal speed to keep the vowel.
// Below unison, move the fundamental separately so octave drops don't cancel it.
export const harmonyProcessor = `${pitchTracker}
class Voice {
  constructor(n) {
    this.mode = 'mode'+n; this.interval = 'interval'+n; this.level = 'level'+n;
    this.pan = 'pan'+n; this.spread = 'spread'+n;
    this.cents = [0, -8, 6, 10, -5][n]; this.delay = [0, 11, 17, 7, 21][n];
    this.phase = 1; this.a = this.b = 0; this.left = this.right = 0;
    this.rate = 1; this.ratio = 1; this.period = 0; this.size = 1;
  }
  update(p, note, correction, period) {
    const level = period ? p[this.level][0] : 0, pan = p[this.pan][0];
    this.l = level * Math.sqrt(1 - pan); this.r = level * Math.sqrt(1 + pan);
    if (!period) return;
    let steps = Math.round(p[this.interval][0]), shift = steps;
    const mode = p[this.mode][0];
    if (mode !== 1) {
      const dir = Math.sign(steps), tonic = p.tonic[0], scale = (Math.round(p.scale[0]) & 4095) || 4095;
      const has = (s) => scale & (1 << ((note + s - tonic + 120) % 12));
      shift = 0;
      if (mode === 2) {
        // As far as in a major scale, then to the nearest note there is. Of two equally near, the one closer to the singer.
        const far = Math.abs(steps), goal = dir * (12 * Math.floor(far / 7) + [0, 2, 4, 5, 7, 9, 11][far % 7]);
        let d = 0;
        while (d < 12 && !has(goal - dir * d) && !has(goal + dir * d)) d++;
        shift = has(goal - dir * d) ? goal - dir * d : goal + dir * d;
      } else while (steps) {
        shift += dir;
        if (has(shift)) steps -= dir;
      }
      shift += correction;
    }
    const spread = p[this.spread][0];
    this.rate = 2 ** ((shift + this.cents * spread / 100) / 12);
    this.extra = this.delay * spread * sampleRate / 1000;
    this.period = period;
  }
  /** Reading faster or slower inside a grain makes the singer smaller or bigger. The grains still begin at the same pace. */
  read(s, low, d, offset) {
    d += offset * (1 - this.size);
    const v = s.tap(s.sum, d);
    if (this.ratio >= 1 && this.size === 1) return v;
    // Compensate the two smoothing poles' phase lag at the fundamental.
    const aligned = d - this.lag;
    return v + s.tap(low, aligned + offset * (this.size - this.ratio)) - s.tap(low, aligned);
  }
  sample(s, low, inputPhase, size) {
    this.left += (this.l - this.left) * 0.006;
    this.right += (this.r - this.right) * 0.006;
    if (!this.period || this.left + this.right < 1e-6) { this.phase = 1; this.b = 0; return 0; }
    if (this.phase >= 1) {
      this.phase -= 1;
      this.ratio = this.rate; this.size = size;
      this.length = this.period / this.ratio;
      // Two poles at exp(-10 / period), evaluated at the fundamental.
      const w = 2 * Math.PI / this.period, pole = Math.exp(-10 / this.period);
      this.lag = 2 * Math.atan2(pole * Math.sin(w), 1 - pole * Math.cos(w)) / w;
      const ahead = inputPhase + 1 / this.ratio;
      this.a = this.b;
      this.b = s.d + this.extra + (ahead - Math.round(ahead)) * this.period;
      if (!this.a) this.a = this.b;
    }
    const t = this.phase, w = 0.5 - 0.5 * Math.cos(Math.PI * t);
    this.phase += 1 / this.length;
    return (this.read(s, low, this.a, t * this.length) * (1-w) + this.read(s, low, this.b, (t-1) * this.length) * w) * 0.5;
  }
}
registerProcessor('ol-harmony', class extends PitchTracker {
  // Not of the effect, only for vocal tuning: \`size\` is how much smaller all voices sound, as a ratio, and with \`breath\`
  // what has no pitch comes through as it is while a voice stands in for the original. A mode of 2 is also only for that:
  // steps as in a major scale, for scales whose own steps don't make thirds and fifths.
  static get parameterDescriptors() { return clocked({ ...DESCRIPTORS, size: 1, breath: 0 }); }
  constructor() {
    super();
    this.voices = [new Voice(1), new Voice(2), new Voice(3), new Voice(4)];
    this.low = new Float32Array(SIZE);
    this.lp = this.lp2 = this.phase = this.alpha = this.inc = 0;
    this.dry = -1;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    if (this.follow(p)) {
      this.phase = this.inc = 0;
      for (let j = 0; j < 4; j++) this.voices[j].update(p, 0, 0, 0);
    }
    const s = this.s;
    if (this.dry < 0) this.dry = p.breath[0] || p.dry[0];
    for (let i = 0; i < out[0].length; i++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a, was = this.voiced;
      if (this.track(a, b, true)) {
        const correction = this.voiced ? this.correction(this.period, p.tonic[0], p.scale[0]) : 0;
        if (this.voiced) {
          // Each voice begins its waves anew, or they would depend on all that was sung before.
          if (!was) this.phase = 0;
          this.inc = 1 / this.period;
          this.alpha = 1 - Math.exp(-10 * this.inc);
        } else this.note = -1;
        for (let j = 0; j < 4; j++) this.voices[j].update(p, this.note, correction, this.period);
      }
      this.lp = quiet(this.lp + this.alpha * (a + b - this.lp));
      this.low[s.w] = this.lp2 = quiet(this.lp2 + this.alpha * (this.lp - this.lp2));
      this.dry += ((p.breath[0] && !this.voiced ? 1 : p.dry[0]) - this.dry) * 0.006;
      let l = this.dry * s.tap(s.ring[0], s.d), r = this.dry * s.tap(s.ring[1], s.d);
      for (let j = 0; j < 4; j++) {
        const voice = this.voices[j], v = voice.sample(s, this.low, this.phase, p.size[0]);
        l += v * voice.left; r += v * voice.right;
      }
      out[0][i] = l; out[1][i] = r;
      this.phase += this.inc;
      if (this.phase >= 1) this.phase--;
    }
    return true;
  }
});`;

// Matched constant-peak bandpasses. Moving the envelope across the logarithmic
// grid shifts formants without retuning or disturbing the state of a filter.
export const vocoderProcessor = `${pitchTracker}
const chords = [[0,4,7], [0,3,7], [0,7], [0,4,7,10], [0]];
class Bank {
  constructor() {
    this.b = new Float64Array(40); this.c = new Float64Array(40); this.d = new Float64Array(40);
    this.m = new Float64Array(40); this.mm = new Float64Array(40);
    this.s = new Float64Array(40); this.ss = new Float64Array(40);
    this.env = new Float64Array(40);
    this.from = new Int32Array(40); this.part = new Float64Array(40);
    this.count = 0; this.shift = NaN;
  }
  tune(count) {
    this.count = count; this.shift = NaN;
    this.step = Math.log2(Math.min(10000, sampleRate * 0.43) / 90) / (count - 1);
    const width = 2 ** this.step - 1;
    for (let j = 0; j < count; j++) {
      const w = 2 * Math.PI * 90 * 2 ** (j * this.step) / sampleRate;
      const a = Math.sin(w) * width * 0.5;
      this.b[j] = a / (1+a); this.c[j] = 2 * Math.cos(w) / (1+a); this.d[j] = (a-1) / (1+a);
    }
    this.m.fill(0); this.mm.fill(0); this.s.fill(0); this.ss.fill(0); this.env.fill(0);
    this.x = this.xx = this.y = this.yy = 0;
  }
  run(x, y, attack, release, shift) {
    const dx = x - this.xx, dy = y - this.yy;
    this.xx = this.x; this.x = x; this.yy = this.y; this.y = y;
    const { b, c, d, m, mm, s, ss, env, from, part, count } = this;
    for (let j = 0; j < count; j++) {
      const was = m[j], v = b[j]*dx + c[j]*was + d[j]*mm[j];
      mm[j] = was; m[j] = v;
      const e = env[j], delta = Math.abs(v) - e;
      env[j] = e + delta * (delta > 0 ? attack : release);
    }
    if (shift !== this.shift) {
      // Which envelope each band gets only changes while the formants are being moved.
      this.shift = shift;
      this.loud = Math.sqrt(count / 24);
      const offset = shift / (12 * this.step);
      for (let j = 0; j < count; j++) {
        const pos = Math.min(count-1, Math.max(0, j - offset)), k = Math.min(count-2, Math.floor(pos));
        from[j] = k; part[j] = pos-k;
      }
    }
    let sum = 0;
    for (let j = 0; j < count; j++) {
      const was = s[j], v = b[j]*dy + c[j]*was + d[j]*ss[j];
      ss[j] = was; s[j] = v;
      const e = env[from[j]];
      sum += v * (e + part[j] * (env[from[j]+1] - e));
    }
    return sum * this.loud;
  }
  /** Once per block is often enough to keep what dies away from becoming tiny numbers that are slow to work with. */
  settle() {
    for (const line of [this.m, this.mm, this.s, this.ss, this.env]) for (let j = 0; j < this.count; j++) line[j] = quiet(line[j]);
  }
}
// Smooth both discontinuities in the pulse and the wrap of the saw.
function edge(t, dt) {
  if (t < dt) return -((1-t/dt)**2);
  if (t > 1-dt) return ((t-1)/dt+1)**2;
  return 0;
}
/** The state after n steps of the noise below, by doubling: two steps are one with other numbers. */
function noiseAt(n) {
  let seed = 19, a = 1664525, c = 1013904223;
  for (let left = n >>> 0; left; left >>>= 1) {
    if (left & 1) seed = (Math.imul(a, seed) + c) | 0;
    c = Math.imul(c, a + 1); a = Math.imul(a, a);
  }
  return seed;
}
registerProcessor('ol-vocoder', class extends PitchTracker {
  static get parameterDescriptors() { return clocked(DESCRIPTORS); }
  constructor() {
    super();
    this.bank = new Bank(); this.old = new Bank(); this.fade = 0;
    this.phase = new Float64Array(4); this.freq = new Float64Array(4); this.level = new Float64Array(4);
    this.pitch = 160; this.lp = 0; this.mix = -1; this.formant = 0;
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const bands = Math.round(p.bands[0]), reset = this.follow(p);
    if (reset || (bands !== this.bank.count && this.fade <= 0)) {
      const last = this.bank; this.bank = this.old; this.old = last;
      this.bank.tune(bands);
      this.fade = last.count ? 1 : 0;
      // After a jump the old one only rings out.
      this.deaf = reset;
    }
    if (reset) this.pitch = 160;
    const attack = 1 - Math.exp(-1000 / (sampleRate * p.attack[0]));
    const release = 1 - Math.exp(-1000 / (sampleRate * p.release[0]));
    const follow = p.mode[0] > 0, t = this.n, chord = chords[follow ? 4 : p.chord[0]];
    const saw = p.saw[0], pulse = p.pulse[0], noise = p.noise[0];
    const smooth = 1 - Math.exp(-250 / sampleRate);
    const high = 1 - Math.exp(-2 * Math.PI * 5000 / sampleRate);
    const base = 440 * 2 ** ((p.root[0]-21)/12);
    if (!follow) for (let j = 0; j < chord.length; j++) this.freq[j] = base * 2 ** (chord[j]/12) / sampleRate;
    else if (reset) this.freq[0] = this.pitch / sampleRate;
    // The waves and the noise are where they would be if it had played from the start of the song.
    if (!follow || reset) for (let j = 0; j < 4; j++) this.phase[j] = mod(t * this.freq[j], 1);
    this.seed = noiseAt(t);
    const gain = 1 / Math.sqrt(chord.length);
    if (this.mix < 0) { this.mix = p.mix[0]; this.formant = p.formant[0]; }
    this.bank.settle();
    if (this.fade > 0) this.old.settle();
    for (let i = 0; i < out[0].length; i++) {
      const a = main[0] ? ok(main[0][i]) : 0, b = main[1] ? ok(main[1][i]) : a, x = (a+b)*0.5, was = this.voiced;
      if (this.track(a, b, follow) && this.voiced) {
        this.pitch = sampleRate / this.period;
        if (!was) this.phase[0] = 0;
      }
      if (follow) this.freq[0] = this.pitch / sampleRate;
      let carrier = 0;
      for (let j = 0; j < 4; j++) {
        this.level[j] += ((j < chord.length ? gain : 0) - this.level[j]) * smooth;
        if (this.level[j] < 1e-7) continue;
        const t = this.phase[j], dt = this.freq[j], e = edge(t,dt);
        const square = (t < 0.5 ? 1 : -1) + e - edge(t < 0.5 ? t+0.5 : t-0.5,dt);
        carrier += this.level[j] * (saw * (2*t-1-e) + pulse * square);
        this.phase[j] = t+dt >= 1 ? t+dt-1 : t+dt;
      }
      this.seed = (Math.imul(1664525, this.seed) + 1013904223) | 0;
      carrier += noise * this.seed / 2147483648;
      this.mix += (p.mix[0] - this.mix) * smooth;
      this.formant += (p.formant[0] - this.formant) * smooth;
      let v = this.bank.run(x, carrier, attack, release, this.formant);
      if (this.fade > 0) {
        v += (this.old.run(this.deaf ? 0 : x, carrier, attack, release, this.formant) - v) * this.fade;
        this.fade -= 80 / sampleRate;
      }
      this.lp = quiet(this.lp + high * (x - this.lp));
      const wet = 4 * v + p.sibilance[0] * (x - this.lp);
      out[0][i] = a + this.mix * (wet-a); out[1][i] = b + this.mix * (wet-b);
    }
    return true;
  }
});`;

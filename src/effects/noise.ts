import { fft, twiddles } from '../engine/fft.ts';
import { base } from './processors.ts';

export const noiseFrames = 2048;

// One complex transform packs left and right. Equal gain on mirror bins applies the
// same real mask to both channels, keeping the stereo image even on opposite phases.
export const noiseRemover = `${base}
const fft = ${fft.toString()}, twiddles = ${twiddles.toString()};
const N = ${noiseFrames}, M = N - 1, H = N / 4, B = N / 2;
const { cos, sin } = twiddles(N);
const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
class NoiseRemover extends Base {
  constructor() {
    super();
    this.input = [new Float32Array(N), new Float32Array(N)];
    this.output = [new Float32Array(N), new Float32Array(N)];
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.power = new Float64Array(B + 1);
    this.floor = new Float64Array(B + 1);
    this.slow = new Float64Array(B + 1);
    this.mask = new Float64Array(B + 1);
    // Whatever else is done to each band; nothing here.
    this.also = new Float64Array(B + 1).fill(1);
    this.pos = 0; this.age = 0;
  }
  /** Whether sound only passes through, delayed. */
  idle(p) { return p.amount[0] < 0.00001; }
  /** For those that build on this: set \`also\` from the power of each band. */
  shape() {}
  /** For those too: called after every jump, whether or not a frame is due. */
  forget() {}
  frame(p) {
    const r = this.re, s = this.im, power = this.power;
    for (let i = 0; i < N; i++) {
      const j = (i + this.pos) & M;
      r[i] = win[i] * this.input[0][j];
      s[i] = win[i] * this.input[1][j];
    }
    fft(r, s, cos, sin);
    let energy = 0;
    for (let i = 0; i <= B; i++) {
      const j = (-i) & M;
      energy += power[i] = r[i]*r[i] + s[i]*s[i] + r[j]*r[j] + s[j]*s[j];
    }
    const min = 10 ** (-p.amount[0] / 20), threshold = 2 * 10 ** p.sensitivity[0];
    const close = 1 - Math.exp(-1000 * H / (sampleRate * p.release[0]));
    // Start on the first complete window of sound. Don't learn padded silence.
    const active = energy > 1e-9;
    if (active) this.age++;
    // A loud first window can be a held vowel. Seed its harmonics from nearby
    // valleys so that starting playback halfway through a word keeps its colour.
    const foreground = energy > 0.002 * N * N;
    for (let i = 0; i <= B; i++) {
      const l = Math.max(0, i-1), h = Math.min(B, i+1);
      const x = (3*power[i] + 2*(power[l]+power[h]) + power[Math.max(0,l-1)] + power[Math.min(B,h+1)]) / 9;
      // Seed from quiet bands, protecting strong notes when starting inside a phrase.
      // The estimate follows quieter windows quickly but rises slowly under speech.
      if (active && this.age <= 4) {
        let seed = x;
        if (foreground && i > 5) {
          const valley = Math.min(power[i-5], power[Math.min(B, i+5)]);
          seed = Math.min(x, 2 * valley + 0.3);
        }
        this.floor[i] = this.slow[i] = seed;
      } else if (active) {
        const old = this.floor[i];
        const avg = this.slow[i] = Math.min(old * 3 + 1e-6, this.slow[i] * 0.78 + 0.22 * x);
        if (x < threshold * old || !foreground) this.floor[i] += (avg - old) * (avg < old ? 0.18 : 0.008);
      }
      const ratio = x / (threshold * this.floor[i] + 1e-12);
      const keep = Math.min(1, Math.max(0, (ratio - 1) * 0.3));
      const target = min + (1 - min) * keep * keep * (3 - 2 * keep);
      this.mask[i] += (target - this.mask[i]) * (this.age <= 4 ? 1 : target > this.mask[i] ? 0.85 : close);
    }
    this.shape(p, power, active);
    for (let i = 0; i < N; i++) {
      const j = i > B ? N-i : i;
      const gain = (2*this.mask[j] + this.mask[Math.max(0,j-1)] + this.mask[Math.min(B,j+1)]) * 0.25 * this.also[j];
      r[i] *= gain; s[i] *= gain;
    }
    fft(s, r, cos, sin);
    // Four overlapping squared Hann windows sum to 1.5.
    for (let i = 0; i < N; i++) {
      const j = (i + this.pos) & M, w = win[i] / (1.5 * N);
      this.output[0][j] += r[i] * w;
      this.output[1][j] += s[i] * w;
    }
  }
  process([main], [out], p) {
    if (this.dead) return false;
    const t = this.clock(p), idle = this.idle(p);
    if (this.moved) { this.age = 0; this.forget(); }
    for (let i = 0; i < out[0].length; i++) {
      const j = this.pos;
      for (let c = 0; c < 2; c++) {
        const x = main[c] || main[0];
        out[c][i] = idle ? this.input[c][j] : this.output[c][j];
        this.output[c][j] = 0;
        this.input[c][j] = x ? ok(x[i]) : 0;
      }
      this.pos = (j + 1) & M;
      if ((t + i + 1) % H === 0) this.frame(p);
    }
    return true;
  }
}`;

export const noiseProcessor = `${noiseRemover}
registerProcessor('ol-noise', class extends NoiseRemover {
  static get parameterDescriptors() { return clocked(DESCRIPTORS); }
});`;

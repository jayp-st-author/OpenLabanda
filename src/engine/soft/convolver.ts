/** Convolution with long responses, in parts of three sizes: small ones for what is heard at once, large ones for the rest. */
import { AudioNode, type AudioBuffer, BLOCK, type Bus, silence } from './core.ts';
import type { OfflineAudioContext } from './context.ts';

/** Frames in a part of each size. Larger ones take less work, but can't begin before as much sound has come in. */
const SIZES = [BLOCK, BLOCK * 8, BLOCK * 64];

/** An FFT that leaves the order of its output mixed up, and an inverse that takes it like that. Here order doesn't matter, and restoring it takes time. */
class Fft {
  readonly n: number;
  /** For each stage, one after another: the turns of its butterflies by one, two and three times the angle. */
  private readonly w: Float64Array;
  /** Where the bin of the negative frequency is. */
  readonly mirror: Uint32Array;
  /** One place of each such two. */
  readonly half: Uint32Array;

  constructor(n: number) {
    this.n = n;
    const w: number[] = [];
    let size = n;
    for (; size >= 4; size /= 4) {
      for (let k = 0; k < size / 4; k++) for (const m of [1, 2, 3]) w.push(Math.cos((2 * Math.PI * k * m) / size), -Math.sin((2 * Math.PI * k * m) / size));
    }
    this.w = Float64Array.from(w);
    // The order comes from the way the stages split the bins up.
    const at = new Uint32Array(n);
    const place = (first: number, step: number, start: number, count: number): void => {
      if (count === 1) { at[start] = first; return; }
      const parts = count === 2 ? 2 : 4;
      for (let p = 0; p < parts; p++) place(first + p * step, step * parts, start + (p * count) / parts, count / parts);
    };
    place(0, 1, 0, n);
    const place2 = new Uint32Array(n);
    at.forEach((bin, i) => { place2[bin] = i; });
    this.mirror = at.map((bin) => place2[(n - bin) % n]!);
    this.half = place2.slice(0, n / 2 + 1).sort();
  }

  forward(re: Float64Array, im: Float64Array): void {
    const { n, w } = this;
    let o = 0;
    let size = n;
    for (; size >= 4; size /= 4) {
      const q = size / 4;
      for (let k = 0; k < q; k++, o += 6) {
        const c1 = w[o]!, s1 = w[o + 1]!, c2 = w[o + 2]!, s2 = w[o + 3]!, c3 = w[o + 4]!, s3 = w[o + 5]!;
        for (let a = k; a < n; a += size) {
          const b = a + q, c = b + q, d = c + q;
          const ar = re[a]!, ai = im[a]!, br = re[b]!, bi = im[b]!, cr = re[c]!, ci = im[c]!, dr = re[d]!, di = im[d]!;
          const pr = ar + cr, pi = ai + ci, mr = ar - cr, mi = ai - ci, qr = br + dr, qi = bi + di, tr = bi - di, ti = dr - br;
          re[a] = pr + qr; im[a] = pi + qi;
          const xr = mr + tr, xi = mi + ti, yr = pr - qr, yi = pi - qi, zr = mr - tr, zi = mi - ti;
          re[b] = xr * c1 - xi * s1; im[b] = xr * s1 + xi * c1;
          re[c] = yr * c2 - yi * s2; im[c] = yr * s2 + yi * c2;
          re[d] = zr * c3 - zi * s3; im[d] = zr * s3 + zi * c3;
        }
      }
    }
    if (size === 2) this.pairs(re, im);
  }

  /** Not divided by `n`. */
  inverse(re: Float64Array, im: Float64Array): void {
    const { n, w } = this;
    let size = 4;
    // With an odd number of halvings, the pairs come first.
    if (Math.log2(n) % 2) { this.pairs(re, im); size = 8; }
    let o = w.length;
    for (; size <= n; size *= 4) {
      const q = size / 4;
      o -= 6 * q;
      for (let k = 0, i = o; k < q; k++, i += 6) {
        const c1 = w[i]!, s1 = w[i + 1]!, c2 = w[i + 2]!, s2 = w[i + 3]!, c3 = w[i + 4]!, s3 = w[i + 5]!;
        for (let a = k; a < n; a += size) {
          const b = a + q, c = b + q, d = c + q;
          const ar = re[a]!, ai = im[a]!, br = re[b]! * c1 + im[b]! * s1, bi = im[b]! * c1 - re[b]! * s1;
          const cr = re[c]! * c2 + im[c]! * s2, ci = im[c]! * c2 - re[c]! * s2, dr = re[d]! * c3 + im[d]! * s3, di = im[d]! * c3 - re[d]! * s3;
          const pr = ar + cr, pi = ai + ci, mr = ar - cr, mi = ai - ci, qr = br + dr, qi = bi + di, tr = bi - di, ti = dr - br;
          re[a] = pr + qr; im[a] = pi + qi;
          re[b] = mr - tr; im[b] = mi - ti;
          re[c] = pr - qr; im[c] = pi - qi;
          re[d] = mr + tr; im[d] = mi + ti;
        }
      }
    }
  }

  private pairs(re: Float64Array, im: Float64Array): void {
    for (let a = 0; a < this.n; a += 2) {
      const r = re[a + 1]!, i = im[a + 1]!;
      re[a + 1] = re[a]! - r; im[a + 1] = im[a]! - i;
      re[a]! += r; im[a]! += i;
    }
  }
}

const ffts = new Map<number, Fft>();
const fftOf = (n: number): Fft => {
  let f = ffts.get(n);
  if (!f) ffts.set(n, f = new Fft(n));
  return f;
};

type Pair = [Float64Array, Float64Array];
const pair = (n: number): Pair => [new Float64Array(n), new Float64Array(n)];
/** Bins of a sound without the negative frequencies, which say nothing new: real and imaginary parts of the left, then of the right channel. */
type Bins = [Float32Array, Float32Array, Float32Array, Float32Array];
const bins = (n: number): Bins => [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];

/** The response from `offset` on in parts of `size` frames, each multiplied with the sound that is that much older. */
class Level {
  readonly size: number;
  readonly offset: number;
  private readonly fft: Fft;
  private readonly parts: Bins[];
  private readonly past: Bins[];
  private readonly loud: boolean[];
  /** The last two parts of the sound. */
  private readonly input: Pair;
  /** Left and right go through the FFT as the real and the imaginary part of one signal. */
  private readonly work: Pair;
  private readonly sums: [...Pair, ...Pair];
  private readonly nothing: Float32Array;
  private filled = 0;
  private at = 0;
  private heard = false;
  private heardBefore = false;

  constructor(response: Float32Array[], size: number, offset: number, end: number) {
    this.size = size;
    this.offset = offset;
    const n = 2 * size;
    this.fft = fftOf(n);
    this.input = pair(n);
    this.work = pair(n);
    this.nothing = new Float32Array(size + 1);
    this.sums = [...pair(size + 1), ...pair(size + 1)];
    this.parts = Array.from({ length: Math.ceil((end - offset) / size) }, (_, p) => {
      const from = offset + p * size;
      [0, 1].forEach((c) => {
        const data = this.work[c]!.fill(0);
        data.set((response[c] ?? response[0]!).subarray(from, Math.min(end, from + size)));
        for (let i = 0; i < size; i++) data[i]! /= n;
      });
      return this.transform(bins(size + 1));
    });
    this.past = this.parts.map(() => bins(size + 1));
    this.loud = this.parts.map(() => false);
  }

  /** Take in a block. Once a part is complete, what it gives is added to `out` from where the block began on. */
  push(x: Bus, out: Pair, frame: number): boolean {
    const { size, input: [l, r], filled } = this;
    const start = size + filled;
    if (x.silent) { l.fill(0, start, start + BLOCK); r.fill(0, start, start + BLOCK); }
    else { l.set(x.ch[0]!, start); r.set(x.ch[1] ?? x.ch[0]!, start); this.heard = true; }
    this.filled += BLOCK;
    if (this.filled < size) return false;
    this.filled = 0;
    const loud = this.convolve();
    if (loud) {
      const mask = out[0].length - 1, to = frame + BLOCK - size + this.offset, [re, im] = this.work, [a, b] = out;
      for (let i = 0; i < size; i++) { const p = (to + i) & mask; a[p]! += re[size + i]!; b[p]! += im[size + i]!; }
    }
    l.copyWithin(0, size); r.copyWithin(0, size);
    this.heardBefore = this.heard;
    this.heard = false;
    return loud;
  }

  /** The bins of `work`, which is lost. */
  private transform(to: Bins): Bins {
    const { fft, work: [re, im] } = this, { half, mirror } = fft, [lr, li, rr, ri] = to;
    fft.forward(re, im);
    for (let i = 0; i < half.length; i++) {
      const k = half[i]!, m = mirror[k]!, a = re[k]!, b = im[k]!, c = re[m]!, d = im[m]!;
      lr[i] = (a + c) / 2; li[i] = (b - d) / 2; rr[i] = (b + d) / 2; ri[i] = (c - a) / 2;
    }
    return to;
  }

  private convolve(): boolean {
    const { fft, past, parts, loud, work, sums, input } = this, { half, mirror } = fft;
    const count = past.length;
    this.at = (this.at + count - 1) % count;
    loud[this.at] = this.heard || this.heardBefore;
    if (loud[this.at]) {
      work[0].set(input[0]); work[1].set(input[1]);
      this.transform(past[this.at]!);
    }
    if (!loud.includes(true)) return false;
    for (const sum of sums) sum.fill(0);
    let odd = -1;
    // Two at a time, which reads and writes the sums half as often.
    for (let p = 0; p < count; p++) {
      if (!loud[(this.at + p) % count]) continue;
      if (odd < 0) { odd = p; continue; }
      const x = past[(this.at + odd) % count]!, h = parts[odd]!, y = past[(this.at + p) % count]!, g = parts[p]!;
      for (const c of [0, 2]) multiply(sums[c]!, sums[c + 1]!, x[c]!, x[c + 1]!, h[c]!, h[c + 1]!, y[c]!, y[c + 1]!, g[c]!, g[c + 1]!);
      odd = -1;
    }
    if (odd >= 0) {
      const x = past[(this.at + odd) % count]!, h = parts[odd]!, none = this.nothing;
      for (const c of [0, 2]) multiply(sums[c]!, sums[c + 1]!, x[c]!, x[c + 1]!, h[c]!, h[c + 1]!, none, none, none, none);
    }
    const [re, im] = work, [lr, li, rr, ri] = sums;
    for (let i = 0; i < half.length; i++) {
      const k = half[i]!, m = mirror[k]!, a = lr[i]!, b = li[i]!, c = rr[i]!, d = ri[i]!;
      re[m] = a + d; im[m] = c - b;
      re[k] = a - d; im[k] = b + c;
    }
    fft.inverse(re, im);
    return true;
  }
}

function multiply(
  sr: Float64Array, si: Float64Array, xr: Float32Array, xi: Float32Array, hr: Float32Array, hi: Float32Array,
  yr: Float32Array, yi: Float32Array, gr: Float32Array, gi: Float32Array,
): void {
  for (let i = 0; i < sr.length; i++) {
    const a = xr[i]!, b = xi[i]!, c = hr[i]!, d = hi[i]!, e = yr[i]!, f = yi[i]!, g = gr[i]!, h = gi[i]!;
    sr[i]! += a * c - b * d + (e * g - f * h);
    si[i]! += a * d + b * c + (e * h + f * g);
  }
}

/** For responses of one or two channels, which are all we have. */
export class ConvolverNode extends AudioNode {
  normalize = true;
  private response: AudioBuffer | null = null;
  private levels: Level[] = [];
  /** What is still to come out, at its frame of the context modulo the length. */
  private ring = pair(BLOCK);
  /** Frame up to which there is something in it. */
  private until = 0;

  constructor(ctx: OfflineAudioContext) { super(ctx, { channelCountMode: 'clamped-max' }); }

  get buffer(): AudioBuffer | null { return this.response; }
  set buffer(buffer: AudioBuffer | null) {
    if (buffer && buffer.numberOfChannels > 2) throw new Error('Responses with more than two channels are not supported here.');
    this.response = buffer;
    this.levels = [];
    if (!buffer) return;
    let data = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c) as Float32Array);
    const scale = this.normalize ? scaleOf(data, buffer.sampleRate) : 1;
    if (scale !== 1) data = data.map((d) => d.map((v) => v * scale));
    let last = SIZES.length - 1;
    // Not worth it for a small rest.
    while (last > 0 && buffer.length < SIZES[last]! * 2) last--;
    for (let i = 0; i <= last; i++) {
      const offset = i ? SIZES[i]! : 0;
      this.levels.push(new Level(data, SIZES[i]!, offset, i < last ? SIZES[i + 1]! : buffer.length));
    }
    this.ring = pair(4 * SIZES[last]!);
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    const { levels, ring, response, context: { frame } } = this;
    if (!response) { this.outputs[0]!.bus = silence(1); return; }
    for (const level of levels) if (level.push(x, ring, frame)) this.until = Math.max(this.until, frame + BLOCK + level.offset);
    // With one channel in and one response, both sides are the same.
    const count = Math.max(x.count, response.numberOfChannels);
    if (frame >= this.until) { this.outputs[0]!.bus = silence(count); return; }
    const out = this.own.use(count), mask = ring[0].length - 1, at = frame & mask;
    for (let c = 0; c < count; c++) out.ch[c]!.set(ring[c]!.subarray(at, at + BLOCK));
    ring[0].fill(0, at, at + BLOCK); ring[1].fill(0, at, at + BLOCK);
    this.outputs[0]!.bus = out;
  }
}

/** So that responses of any loudness come out about equally loud; from the specification. */
function scaleOf(data: Float32Array[], sampleRate: number): number {
  let power = 0;
  for (const d of data) for (const v of d) power += v * v;
  power = Math.sqrt(power / (data.length * data[0]!.length));
  if (!Number.isFinite(power) || power < 0.000125) power = 0.000125;
  return (1 / power) * 0.00125 * (44100 / sampleRate);
}

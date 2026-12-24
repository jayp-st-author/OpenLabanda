import { fft } from '../engine/fft.ts';
import { hann, powerOfTwo, table, toMono } from './signal.ts';

const SLOWEST = 50;
const FASTEST = 220;

/**
 * The tempo of music that keeps one. `firstBeat` is where the first beat after the sound starts falls, in
 * seconds; it is a beat, not necessarily the first of a bar. `others` holds half and double the tempo,
 * because which of the three people count is a matter of taste. No beat gives bpm 0 and confidence 0.
 */
export function detectTempo(channels: Float32Array[], sampleRate: number): { bpm: number; confidence: number; firstBeat: number; others: number[] } {
  const none = { bpm: 0, confidence: 0, firstBeat: 0, others: [] };
  const { hits, upper, bass, rate, starts } = onsets(channels, sampleRate);
  // Two beats of the slowest tempo and something to compare them with.
  if (hits.length < rate * 3 || starts < 0) return none;

  // Players are not machines: onsets a few hundredths of a second apart still belong together.
  const like = autocorrelation(soften(hits, rate * 0.015));
  if (!like) return none;
  const likeUpper = autocorrelation(soften(upper, rate * 0.015));
  const near = (curve: Float64Array | null, lag: number) => {
    const i = Math.floor(lag), part = lag - i;
    return Math.max(0, (curve?.[i] ?? 0) * (1 - part) + (curve?.[i + 1] ?? 0) * part);
  };
  // The weights below were tuned on synthesized drum patterns from 60 to 171 bpm.
  const score = (bpm: number) => {
    const beat = (60 * rate) / bpm;
    // People tap near 120; an octave away is a little less likely.
    const usual = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.5) ** 2);
    const repeats = near(like, beat) + 0.3 * near(like, 2 * beat) + 0.7 * Math.max(near(like, 3 * beat), near(like, 4 * beat));
    // A snare on every other beat is the best sign of which tempo is meant.
    const backbeat = Math.max(0, near(likeUpper, 2 * beat) - near(likeUpper, beat));
    return usual * (repeats + 0.5 * backbeat) * (1 - 0.25 * Math.min(1, near(like, beat / 2)));
  };
  let bpm = 0, best = 0;
  for (let b = SLOWEST; b <= FASTEST; b *= 1.005) {
    const s = score(b);
    if (s > best) [bpm, best] = [b, s];
  }
  if (!bpm) return none;

  bpm = refine(hits, rate, bpm);
  const beat = (60 * rate) / bpm;
  const confidence = Math.min(1, (near(like, beat) + near(like, 2 * beat) + near(like, 4 * beat)) / 1.5);
  // Measured to about 0.01; this close to a round tempo, the round one is what the song was made at.
  const round = (v: number) => (Math.abs(v * 10 - Math.round(v * 10)) < 0.2 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100);
  return { bpm: round(bpm), confidence, firstBeat: firstBeat(hits, bass, rate, beat, starts), others: [round(round(bpm) / 2), round(round(bpm) * 2)] };
}

interface Onsets {
  /** How suddenly the sound gets louder at each moment: all of it, what is above the kick drum, and the bass. */
  hits: Float64Array;
  upper: Float64Array;
  bass: Float64Array;
  /** Moments per second. */
  rate: number;
  /** The moment the sound starts, -1 when there is none. */
  starts: number;
}

function onsets(channels: Float32Array[], sampleRate: number): Onsets {
  const { data, rate } = toMono(channels, sampleRate, 11025);
  const size = powerOfTwo(rate * 0.02), hop = Math.round(rate * 0.005), half = size / 2;
  const window = hann(size), { cos, sin } = table(size);
  const count = Math.floor(data.length / hop) + 1;
  const hits = new Float64Array(count), upper = new Float64Array(count), bass = new Float64Array(count);
  const peak = data.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
  const starts = peak < 1e-5 ? -1 : data.findIndex((v) => Math.abs(v) > peak * 0.02) / hop;

  // Two frames per transform, one as the real and one as the imaginary part.
  const re = new Float64Array(size), im = new Float64Array(size);
  let before = new Float64Array(half), now = new Float64Array(half);
  for (let f = 0; f < count && starts >= 0; f += 2) {
    for (let i = 0; i < size; i++) {
      const at = f * hop - half + i;
      re[i] = (data[at] ?? 0) * window[i]!;
      im[i] = (data[at + hop] ?? 0) * window[i]!;
    }
    fft(re, im, cos, sin);
    for (let frame = f; frame < Math.min(count, f + 2); frame++) {
      for (let k = 1; k < half; k++) {
        const m = size - k;
        const a = frame > f ? im[k]! + im[m]! : re[k]! + re[m]!, b = frame > f ? re[m]! - re[k]! : im[k]! - im[m]!;
        now[k] = Math.sqrt(a * a + b * b);
        const rise = Math.max(0, now[k]! - before[k]!), hz = (k * rate) / size;
        hits[frame]! += rise;
        if (hz > 400) upper[frame]! += rise;
        if (hz < 150) bass[frame]! += rise;
      }
      [before, now] = [now, before];
    }
  }
  return { hits, upper, bass, rate: rate / hop, starts };
}

function soften(x: Float64Array, width: number): Float64Array {
  const reach = Math.ceil(3 * width);
  const curve = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-0.5 * ((i - reach) / width) ** 2));
  return x.map((_, at) => curve.reduce((s, c, i) => s + c * (x[at + i - reach] ?? 0), 0));
}

/** How well the onsets match themselves a number of frames later, 1 at best. Null when nothing ever changes. */
function autocorrelation(x: Float64Array): Float64Array | null {
  const size = powerOfTwo(x.length * 2);
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const re = new Float64Array(size), im = new Float64Array(size), { cos, sin } = table(size);
  for (let i = 0; i < x.length; i++) re[i] = x[i]! - mean;
  fft(re, im, cos, sin);
  for (let k = 0; k < size; k++) {
    re[k] = re[k]! ** 2 + im[k]! ** 2;
    im[k] = 0;
  }
  fft(re, im, cos, sin);
  if (!(re[0]! > 0)) return null;
  // Long lags have less sound to compare; past half the length there is too little to go by.
  return re.slice(0, x.length >> 1).map((v, lag) => ((v / re[0]!) * x.length) / (x.length - lag));
}

/** The tempo at which the onsets of the whole song line up best, close to `bpm`. */
function refine(x: Float64Array, rate: number, bpm: number): number {
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const strength = (b: number) => {
    let sum = 0;
    for (const harmonic of [1, 2, 4]) {
      const turn = (2 * Math.PI * b * harmonic) / 60 / rate, c = Math.cos(turn), s = Math.sin(turn);
      let [pr, pi, r, i] = [1, 0, 0, 0];
      for (const v of x) {
        r += (v - mean) * pr;
        i += (v - mean) * pi;
        [pr, pi] = [pr * c - pi * s, pr * s + pi * c];
      }
      sum += r * r + i * i;
    }
    return sum;
  };
  // The longer the song, the narrower the peak: start with steps that can't miss it, then close in.
  let step = Math.min(0.5, (60 * rate) / x.length / 16), best = bpm, top = strength(bpm);
  const reach = Math.ceil((bpm * 0.02) / step);
  for (let k = -reach; k <= reach; k++) {
    const s = strength(bpm + k * step);
    if (s > top) [best, top] = [bpm + k * step, s];
  }
  while (step > 0.002) {
    step /= 2;
    for (const b of [best - step, best + step]) {
      const s = strength(b);
      if (s > top) [best, top] = [b, s];
    }
  }
  return best;
}

function firstBeat(hits: Float64Array, bass: Float64Array, rate: number, beat: number, starts: number): number {
  // The bass tells beats from off-beats.
  const power = (x: Float64Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0)) || 1;
  const a = power(hits), b = power(bass);
  let best = 0, top = -1;
  for (let phase = 0; phase < beat; phase += 0.25) {
    let sum = 0;
    for (let at = phase; at < hits.length - 1; at += beat) {
      const i = Math.floor(at), part = at - i;
      sum += (hits[i]! / a + bass[i]! / b) * (1 - part) + (hits[i + 1]! / a + bass[i + 1]! / b) * part;
    }
    if (sum > top) [best, top] = [phase, sum];
  }
  while (best < starts - beat * 0.1) best += beat;
  while (best - beat >= starts - beat * 0.1) best -= beat;
  return Math.max(0, best / rate);
}

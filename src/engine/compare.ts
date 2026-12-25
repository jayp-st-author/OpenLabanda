import { fft, twiddles } from './fft.ts';
import { type InParts, onPage, pacer, stretch } from './pacer.ts';

/** How close two mixes are, for checking an imported song against the original app's own mixdown. */
export interface Comparison {
  /** How much later the sound is in `a` than in `b`. Everything else is measured after lining them up. */
  offsetSeconds: number;
  /** Level of what `a` shares with `b`; 0 when equally loud. */
  gainDb: number;
  /** 1 = same shape, 0 = nothing in common, -1 = upside down. */
  correlation: number;
  /** What is left of `a` after taking `b` away, relative to `b`. Below -60 nobody hears it. */
  residualDb: number;
  /** Loudness of `a` minus `b`, weighted like hearing (the filters of BS.1770). NaN when it was left out. */
  loudnessDifferenceDb: number;
  /** The seconds that differ most, worst first. Very quiet ones count less. */
  worst: { time: number; residualDb: number }[];
}

const MAX_OFFSET = 0.2;
const BLOCK = 1 << 16;
const WORST = 10;
/** Two shifts match equally well when they are no further apart than this, which is what rounding and faint noise do. */
const SAME_MATCH = 1e-5;
/** Reported when there is nothing to measure, instead of infinity. */
const FLOOR_DB = -200;
const toDb = (power: number): number => (power > 0 ? Math.max(FLOOR_DB, 10 * Math.log10(power)) : FLOOR_DB);

/** Blocks in a part of the song: about nine seconds. */
const PART = 8;

/**
 * How well `a` matches `b` at each shift of up to `max` frames either way, for one part of the song. `a` begins `max`
 * frames before `b`. Parts can be added up.
 */
export function matches(a: Float32Array[], b: Float32Array[], max: number): Float64Array<ArrayBuffer> {
  const { cos, sin } = twiddles(BLOCK);
  const [ar, ai, br, bi, sr, si] = Array.from({ length: 6 }, () => new Float64Array(BLOCK)) as [
    Float64Array, Float64Array, Float64Array, Float64Array, Float64Array<ArrayBuffer>, Float64Array];
  // Each block of b meets a stretch of a that is `max` longer on both sides. Left and right travel as
  // the real and imaginary part, so one transform does both.
  // Lows match almost as well a few frames off, so a loud bass that sounds different in one mix would pull the best
  // shift aside. In the difference between neighbouring frames, highs decide. It is taken before the sound is cut into
  // blocks, or their edges would count as highs.
  const hop = BLOCK - 2 * max;
  const fill = (out: Float64Array, data: Float32Array, from: number, count: number) => {
    out.fill(0);
    let any = false;
    // What comes before the first frame isn't known here, so that one says nothing.
    for (let i = from || 1, end = Math.min(data.length, from + count); i < end; i++) {
      const v = data[i]! - data[i - 1]!;
      if (v === 0) continue;
      out[i - from] = v;
      any = true;
    }
    return any;
  };
  for (let at = 0; at < b[0]!.length; at += hop) {
    const [left, right] = [fill(br, b[0]!, at, hop), fill(bi, b[1]!, at, hop)];
    if (!left && !right) continue;
    fill(ar, a[0]!, at, BLOCK);
    fill(ai, a[1]!, at, BLOCK);
    fft(ar, ai, cos, sin);
    fft(br, bi, cos, sin);
    for (let k = 0; k < BLOCK; k++) {
      sr[k]! += ar[k]! * br[k]! + ai[k]! * bi[k]!;
      si[k]! += ai[k]! * br[k]! - ar[k]! * bi[k]!;
    }
  }
  // The inverse transform is the forward one of the conjugate.
  for (let k = 0; k < BLOCK; k++) si[k] = -si[k]!;
  fft(sr, si, cos, sin);
  return sr.slice(0, 2 * max + 1);
}

/** The shift, up to `max` frames either way, at which `a` matches `b` best. */
async function findOffset(a: Float32Array[], b: Float32Array[], max: number, sums: InParts<Parameters<typeof matches>, Float64Array>): Promise<number> {
  const size = PART * (BLOCK - 2 * max);
  const all = new Float64Array(2 * max + 1);
  // Not beyond the end of either: two mixes that stop in the middle of a sound do so at the same place, however much later one is.
  const cut = (x: Float32Array[], from: number, to: number) => stretch(x, from, Math.max(from, Math.min(to, x[0]!.length)));
  const parts = await sums(Math.ceil(b[0]!.length / size), (part) => [cut(a, part * size - max, (part + 1) * size + max), cut(b, part * size, (part + 1) * size), max]);
  for (const part of parts) for (let k = 0; k < all.length; k++) all[k]! += part[k]!;
  let best = max;
  for (let k = 0; k < all.length; k++) if (all[k]! > all[best]!) best = k;
  // A steady tone matches as well a whole number of waves later. The nearest of such places is the likeliest.
  const enough = all[best]! * (1 - SAME_MATCH);
  const isPeak = (k: number) => all[k]! >= enough && all[k]! >= (all[k - 1] ?? 0) && all[k]! >= (all[k + 1] ?? 0);
  for (let by = 0; by < Math.abs(best - max); by++) for (const k of [max - by, max + by]) if (isPeak(k)) return k - max;
  return best - max;
}

/** Energy as the ear weighs it: BS.1770's shelf and high-pass, without gating. */
async function weighted(channels: Float32Array[], from: number, count: number, sampleRate: number): Promise<number> {
  const biquad = (f0: number, q: number, shelf: number | null): [number, number, number, number, number] => {
    const k = Math.tan((Math.PI * f0) / sampleRate);
    const a0 = 1 + k / q + k * k;
    const poles = [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0] as const;
    // The standard's high-pass isn't normalised; its level is the same for both mixes.
    if (shelf === null) return [1, -2, 1, ...poles];
    const vh = 10 ** (shelf / 20);
    const vb = vh ** 0.4996667741545416;
    return [(vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0, ...poles];
  };
  const s = biquad(1681.974450955533, 0.7071752369554196, 3.999843853973347);
  const h = biquad(38.13547087602444, 0.5003270373238773, null);
  const rest = pacer();
  let sum = 0;
  for (const data of channels) {
    let [s1, s2, h1, h2] = [0, 0, 0, 0];
    const end = Math.min(data.length, from + count);
    for (let start = Math.max(0, from); start < end; start += BLOCK) {
      await rest();
      for (let i = start; i < Math.min(end, start + BLOCK); i++) {
        const x = data[i]!;
        const y = s[0] * x + s1;
        s1 = s[1] * x - s[3] * y + s2;
        s2 = s[2] * x - s[4] * y;
        const z = y + h1;
        h1 = -2 * y - h[3] * z + h2;
        h2 = y - h[4] * z;
        sum += z * z;
      }
    }
  }
  return sum;
}

/** Without `loudness` it is a little faster. */
export async function compareMixes(a: AudioBuffer, b: AudioBuffer, signal?: AbortSignal, { loudness = true, sums = onPage(matches) } = {}): Promise<Comparison> {
  const { sampleRate } = b;
  if (a.sampleRate !== sampleRate) throw new Error('The two mixes have different sample rates and can\'t be compared.');
  // Mono counts as the same sound on both sides.
  const sides = (x: AudioBuffer) => [x.getChannelData(0), x.getChannelData(x.numberOfChannels > 1 ? 1 : 0)];
  const [left, right] = [sides(a), sides(b)];
  // ponytail: whole samples only. A fraction of a sample costs a few dB of residual in the highest
  // treble; refine with a parabola around the peak if an import ever needs it.
  const offset = await findOffset(left, right, Math.round(MAX_OFFSET * sampleRate), sums);
  signal?.throwIfAborted();

  let [aa, bb, ab, rr] = [0, 0, 0, 0];
  const windows: { residual: number; energy: number }[] = [];
  const rest = pacer();
  for (let start = 0; start < b.length; start += sampleRate) {
    await rest();
    const w = { residual: 0, energy: 0 };
    for (let c = 0; c < 2; c++) {
      const [x, y] = [left[c]!, right[c]!];
      for (let i = start, end = Math.min(b.length, start + sampleRate); i < end; i++) {
        // Sound outside `a` is silence; what `a` has after the end of `b`, such as a tail, isn't compared.
        const u = x[i + offset] ?? 0;
        const v = y[i]!;
        aa += u * u;
        ab += u * v;
        w.energy += v * v;
        w.residual += (u - v) * (u - v);
      }
    }
    bb += w.energy;
    rr += w.residual;
    windows.push(w);
  }
  // Silence differs infinitely from almost-silence; 30 dB under the average is where it stops to matter.
  const quiet = (bb / windows.length) * 1e-3;
  const louder = loudness ? toDb(await weighted(left, offset, b.length, sampleRate)) - toDb(await weighted(right, 0, b.length, sampleRate)) : NaN;
  return {
    offsetSeconds: offset / sampleRate,
    gainDb: toDb((ab / bb) ** 2 || 0),
    correlation: ab / Math.sqrt(aa * bb) || 0,
    residualDb: toDb(rr / bb || 0),
    loudnessDifferenceDb: louder,
    worst: windows
      .map((w, i) => ({ time: i, residualDb: toDb(w.residual / Math.max(w.energy, quiet) || 0) }))
      .sort((x, y) => y.residualDb - x.residualDb)
      .slice(0, WORST),
  };
}

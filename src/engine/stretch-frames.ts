/**
 * Speed and pitch the way BandLab makes them, worked out by comparing its renders with the recordings. A phase
 * vocoder of our own: with signalsmith the same clip sounds alike, but its waves run differently.
 */
import { fft, twiddles } from './fft.ts';

const SIZE = 4096;
/** Frames begin at every multiple of this on the song's timeline, not on the clip's. */
export const HOP = 1024;
/** A frequency this many times louder than one frame earlier begins anew, with the recording's own phase. */
const ATTACK = 2.5;
/** The same from this many Hz up. */
const HIGH_ATTACK = 1.3;
const HIGH = 8820;

export interface Frames {
  /** The recording as it is played, so turned round for a reversed clip. */
  input: Float32Array[];
  /** Which frame of the recording, counted from where the clip begins, `input` begins with. Before zero all is silent. */
  first: number;
  sampleRate: number;
  rate: number;
  semitones: number;
  /** Where on the timeline the clip begins, in frames after a multiple of `HOP`. */
  grid: number;
  /** Frames of the recording that are repeated, 0 for none. The stretching goes on over the joins. */
  loop: number;
  /** How many frames to make. */
  length: number;
}

export function stretchFrames({ input, first, sampleRate, rate, semitones, grid, loop, length }: Frames): Float32Array<ArrayBuffer>[] {
  const step = 2 ** (semitones / 12);
  const { cos, sin } = twiddles(SIZE);
  const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const half = SIZE / 2;
  const [left, right] = input;
  const output = input.map(() => new Float32Array(length));
  // One frame more on both sides, to see how fast the phases turn.
  const sound = [new Float64Array(SIZE + 2), new Float64Array(SIZE + 2)];
  const [re, im, re2, im2] = [0, 1, 2, 3].map(() => new Float64Array(SIZE)) as [Float64Array, Float64Array, Float64Array, Float64Array];
  const [size, phase, turn, wasSize, wasPhase] = [0, 1, 2, 3, 4].map(() => new Float64Array(half + 1)) as [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array];

  /** What a frame plays that begins at `from` of the recording. Pitch is only reading faster or slower, on straight lines. */
  const read = (from: number) => {
    for (let i = 0; i < SIZE + 2; i++) {
      let at = from + (i - 1) * step;
      const silent = at < 0;
      if (loop && !silent) at %= loop;
      const k = Math.floor(at);
      const part = at - k;
      input.forEach((d, c) => {
        const a = d[k - first] ?? 0;
        sound[c]![i] = silent ? 0 : a + ((d[k + 1 - first] ?? 0) - a) * part;
      });
    }
  };
  /** Spectrum of both sides in one go, and size and phase of their sum, which decides for both. */
  const look = () => {
    for (let i = 0; i < SIZE; i++) {
      re[i] = sound[0]![i + 1]! * hann[i]!;
      im[i] = right ? sound[1]![i + 1]! * hann[i]! : 0;
    }
    fft(re, im, cos, sin);
    for (let k = 0; k <= half; k++) {
      const m = (SIZE - k) % SIZE;
      const a = (re[k]! + re[m]! + im[k]! + im[m]!) / 2;
      const b = (im[k]! - im[m]! + re[m]! - re[k]!) / 2;
      size[k] = Math.hypot(a, b);
      phase[k] = Math.atan2(b, a);
    }
  };
  const add = (at: number) => {
    for (let i = Math.max(0, -at), end = Math.min(SIZE, length - at); i < end; i++) {
      const w = hann[i]! / 1.5;
      output[0]![at + i]! += re[i]! * w;
      if (right) output[1]![at + i]! += im[i]! * w;
    }
  };

  if (!left) return output;
  const begin = HOP - grid;
  // The clip begins as the plain recording, up to the first frame that lies wholly inside it.
  for (let at = begin - SIZE; at < begin; at += HOP) {
    read(at * step);
    if (at === begin - HOP) {
      look();
      wasSize.set(size);
      wasPhase.set(phase);
    }
    for (let i = 0; i < SIZE; i++) {
      re[i] = sound[0]![i + 1]! * hann[i]!;
      im[i] = sound[1]![i + 1]! * hann[i]!;
    }
    add(at);
  }
  for (let at = begin; at < length; at += HOP) {
    // The slack is for sums that should come to a whole frame.
    // ponytail: some clips read one frame earlier here or up to a third of one later. Why isn't known; it leaves them 95 to 99 % alike instead of 99.9.
    read(Math.floor(at * rate + 1e-6));
    look();
    for (let i = 0; i < SIZE; i++) {
      re2[i] = (sound[0]![i + 2]! + sound[1]![i + 2]!) * hann[i]!;
      im2[i] = (sound[0]![i]! + sound[1]![i]!) * hann[i]!;
    }
    fft(re2, im2, cos, sin);
    const turnOf = (k: number): number => {
      const m = SIZE - k;
      const later = Math.atan2(im2[k]! - im2[m]!, re2[k]! + re2[m]!);
      const earlier = Math.atan2(re2[m]! - re2[k]!, im2[k]! + im2[m]!);
      const own = (2 * Math.PI * k) / SIZE;
      const off = later - earlier - 2 * own;
      return wasPhase[k]! + (own + (off - 2 * Math.PI * Math.round(off / 2 / Math.PI)) / 2) * HOP - phase[k]!;
    };
    // All around a peak turns with it, up to the quietest place before the next.
    turn.fill(0);
    for (let k = 1, peak = 0, low = 0; k <= half; k++) {
      const isPeak = k < half && size[k]! > size[k - 1]! && size[k]! >= size[k + 1]!;
      if (isPeak) {
        turn.fill(turnOf(k), peak ? low : 0);
        peak = low = k;
      } else if (size[k]! < size[low]!) low = k;
    }
    for (let k = 0; k <= half; k++) {
      if (size[k]! > wasSize[k]! * (k * sampleRate < HIGH * SIZE ? ATTACK : HIGH_ATTACK)) turn[k] = 0;
      wasSize[k] = size[k]!;
      wasPhase[k] = phase[k]! + turn[k]!;
    }
    // Both sides turn alike, so their two spectra can stay in one; the mirrored half turns the other way.
    for (let k = 0; k < SIZE; k++) {
      const t = k <= half ? turn[k]! : -turn[SIZE - k]!;
      // The lowest and highest can't turn, only shrink.
      const c = Math.cos(t);
      const s = k % half ? Math.sin(t) : 0;
      const r = re[k]!;
      re[k] = (r * c - im[k]! * s) / SIZE;
      im[k] = (r * s + im[k]! * c) / SIZE;
    }
    fft(im, re, cos, sin);
    add(at);
  }
  return output;
}

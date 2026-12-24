/** What the analyses share: getting sound ready to measure, and how far a performance sits from A 440. */
import { twiddles } from '../engine/fft.ts';

const tables = new Map<number, ReturnType<typeof twiddles>>();
export function table(size: number): ReturnType<typeof twiddles> {
  let t = tables.get(size);
  if (!t) tables.set(size, t = twiddles(size));
  return t;
}

export const powerOfTwo = (atLeast: number): number => 2 ** Math.ceil(Math.log2(Math.max(2, atLeast)));

export const hann = (size: number): Float64Array => new Float64Array(size).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size));

export const hzToMidi = (hz: number, a4 = 440): number => 69 + 12 * Math.log2(hz / a4);

/** One channel at `rate`: at least `target`, below twice that, or the original rate if it was lower. */
export function toMono(channels: Float32Array[], sampleRate: number, target: number): { data: Float32Array; rate: number } {
  const step = Math.max(1, Math.floor(sampleRate / target));
  const length = channels.reduce((n, c) => Math.max(n, c.length), 0);
  const mix = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const v = channel[i]!;
      if (Number.isFinite(v)) mix[i]! += v / channels.length;
    }
  }
  if (step === 1) return { data: mix, rate: sampleRate };

  // A windowed sinc takes out what the lower rate can't hold.
  const reach = 6 * step;
  const taps = hann(2 * reach + 1).map((w, i) => {
    const x = ((i - reach) * 0.9) / step;
    return w * (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1);
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  const data = new Float32Array(Math.ceil(length / step));
  for (let i = 0; i < data.length; i++) {
    const from = i * step - reach;
    let v = 0;
    for (let k = Math.max(0, -from), end = Math.min(taps.length, length - from); k < end; k++) v += mix[from + k]! * taps[k]!;
    data[i] = v / sum;
  }
  return { data, rate: sampleRate / step };
}

/** How many semitones (-0.5..0.5) these pitches sit above the standard notes, taken together; 0 when they don't agree. */
export function tuning(pitches: ArrayLike<number>, weights: ArrayLike<number>): number {
  let [x, y, all] = [0, 0, 0];
  for (let i = 0; i < pitches.length; i++) {
    all += weights[i]!;
    x += weights[i]! * Math.cos(2 * Math.PI * pitches[i]!);
    y += weights[i]! * Math.sin(2 * Math.PI * pitches[i]!);
  }
  return Math.hypot(x, y) > 0.2 * all ? Math.atan2(y, x) / (2 * Math.PI) : 0;
}

/** The sound between two samples, from the eight on either side. */
export function sampleAt(x: Float32Array, at: number): number {
  const i = Math.floor(at);
  const part = at - i;
  if (part < 1e-9) return x[i] ?? 0;
  let sum = 0;
  let all = 0;
  for (let k = -7; k <= 8; k++) {
    const d = k - part;
    const weight = ((k & 1 ? -1 : 1) * (1 - (d / 9) ** 2) ** 2) / d;
    sum += weight * (x[i + k] ?? 0);
    all += weight;
  }
  return sum / all;
}

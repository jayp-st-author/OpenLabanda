/** The row of clicks that the latency test plays, and finding out how late they come back in. */
import { fft, twiddles } from './fft.ts';

/** Seconds from the first click to each. Uneven, so that a very late click isn't taken for the next one in time. */
const TIMES = [0, 0.8, 1.65, 2.55, 3.35, 4.25, 5.1, 5.95];
/** The peak of a click: -14 dB below full scale, less than most music. */
const LEVEL = 0.2;
/** The longest delay that is looked for, in seconds. */
export const REACH = 0.75;
/** Clicks that have to come back, and how far apart their delays may be. */
const ENOUGH = 5;
const SPREAD = 0.003;
/** How far a click has to stand out from what else is heard: about seven times the usual size of noise. */
const CLEAR = 10;
/** A click weaker than this part of the one that was played is a rounding error. */
const FAINTEST = 1e-4;
/** What comes in stays below this when no click gets through. */
const QUIET = 0.01;

/** A quick sweep through what every speaker and microphone can do. It sounds like a click, and nothing in a room looks like it. */
function sweep(rate: number): Float32Array {
  const seconds = 0.025;
  const [from, to] = [800, 5000];
  return new Float32Array(Math.round(seconds * rate)).map((_, i) => {
    const t = i / rate;
    return Math.sin(2 * Math.PI * (from + (to - from) * t / seconds / 2) * t) * Math.sin(Math.PI * t / seconds) ** 2;
  });
}

/** All clicks, and the silence in which the last one may still come back. */
export function clickRow(rate: number): Float32Array<ArrayBuffer> {
  const click = sweep(rate).map((v) => v * LEVEL);
  const out = new Float32Array(Math.round((TIMES.at(-1)! + REACH) * rate) + click.length);
  for (const t of TIMES) out.set(click, Math.round(t * rate));
  return out;
}

/** Seconds, or why it can't tell: the clicks weren't heard, other sound was in the way, or they don't agree. */
export type Delay = { delay: number } | { problem: 'quiet' | 'noise' | 'spread' };

/** How late the clicks are in a recording. `start` is the sample at which a row without any delay would begin. */
export function findDelay(recording: Float32Array, rate: number, start: number): Delay {
  const click = sweep(rate);
  const lags = Math.round(REACH * rate);
  const n = 2 ** Math.ceil(Math.log2(lags + 2 * click.length));
  const { cos, sin } = twiddles(n);
  const spectrum = (data: Float32Array) => {
    const [re, im] = [new Float64Array(n), new Float64Array(n)];
    re.set(data);
    fft(re, im, cos, sin);
    return { re, im };
  };
  const c = spectrum(click);
  const energy = click.reduce((sum, v) => sum + v * v, 0) * LEVEL;
  /** How much of a click begins at each sample after this one. */
  const likeness = (at: number): Float64Array => {
    const from = Math.max(0, at);
    const heard = new Float32Array(lags + click.length);
    heard.set(recording.subarray(from, Math.max(from, at + heard.length)), from - at);
    const { re, im } = spectrum(heard);
    for (let i = 0; i < n; i++) [re[i], im[i]] = [re[i]! * c.re[i]! + im[i]! * c.im[i]!, im[i]! * c.re[i]! - re[i]! * c.im[i]!];
    fft(im, re, cos, sin);
    return re.subarray(0, lags).map((v) => Math.abs(v) / n / energy);
  };
  const delays = TIMES.flatMap((t) => {
    const like = likeness(start + Math.round(t * rate));
    const most = like.reduce((a, b) => Math.max(a, b));
    const least = Math.max(FAINTEST, CLEAR * like.toSorted()[lags >> 1]!);
    if (most < least) return [];
    // An echo comes later, but may be the louder one.
    const first = like.findIndex((v) => v >= Math.max(least, most / 2));
    const near = like.subarray(first, first + Math.round(rate / 2000));
    return [(first + near.indexOf(near.reduce((a, b) => Math.max(a, b)))) / rate];
  }).sort((a, b) => a - b);
  if (delays.length < ENOUGH) return { problem: recording.some((v) => Math.abs(v) > QUIET) ? 'noise' : 'quiet' };
  if (delays.at(-1)! - delays[0]! > SPREAD) return { problem: 'spread' };
  return { delay: (delays[delays.length >> 1]! + delays[(delays.length - 1) >> 1]!) / 2 };
}

import { fft } from '../engine/fft.ts';
import { hzToMidi, powerOfTwo, table } from './signal.ts';

const LOWEST = 27;
const HIGHEST = 5000;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * The pitch of one steady sound. `clarity` is 1 for a perfectly repeating sound; null means there is
 * no clear pitch.
 *
 * The frame must hold at least two periods of the lowest note: 0.1 s (4096 samples at 44.1 or 48 kHz)
 * reaches the bass's low B at 31 Hz, half of that is enough from 50 Hz up. Longer frames are steadier.
 */
export const detectPitch = (frame: Float32Array, sampleRate: number): { hz: number; clarity: number } | null => (
  measurePitch(frame, sampleRate, 80000));

/** `fineRate` is how finely periods are compared; sound without highs needs less. */
export function measurePitch(frame: Float32Array, sampleRate: number, fineRate: number): { hz: number; clarity: number } | null {
  const n = frame.length;
  const longest = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / LOWEST));
  const window = n - longest;
  if (!(longest >= 4)) return null;

  let mean = 0;
  for (const v of frame) if (Number.isFinite(v)) mean += v / n;
  const x = Float64Array.from(frame, (v) => (Number.isFinite(v) ? v - mean : 0));

  // McLeod's method: compare the start of the frame with itself one period later, for every period.
  // The whole frame travels as the real part and its start as the imaginary part, so one transform does both.
  const size = powerOfTwo(n + 1);
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(x);
  im.set(x.subarray(0, window));
  const t = table(size);
  fft(re, im, t.cos, t.sin);
  // A longer transform back fills in the values between samples.
  const up = fineRate <= sampleRate ? 1 : powerOfTwo(fineRate / sampleRate);
  const match = new Float64Array(size * up), rest = new Float64Array(size * up);
  for (let k = 1; k < size / 2; k++) {
    const m = size - k;
    const ar = re[k]! + re[m]!, ai = im[k]! - im[m]!, br = im[k]! + im[m]!, bi = re[m]! - re[k]!;
    // The product's conjugate, because the forward transform stands in for the inverse one.
    match[k] = match[match.length - k] = (ar * br + ai * bi) / 4;
    rest[k] = (ar * bi - ai * br) / 4;
    rest[rest.length - k] = -rest[k]!;
  }
  match[0] = re[0]! * im[0]!;
  const u = table(size * up);
  fft(match, rest, u.cos, u.sin);

  let start = 0;
  for (let i = 0; i < window; i++) start += x[i]! * x[i]!;
  if (start / window < 1e-10) return null;
  const power = new Float64Array(longest + 2);
  power[0] = start;
  for (let i = 0; i <= longest; i++) power[i + 1] = power[i]! + (x[i + window] ?? 0) ** 2 - x[i]! ** 2;
  const last = longest * up;
  const like = new Float64Array(last + 1);
  for (let i = 0; i <= last; i++) {
    const lag = Math.floor(i / up), part = i / up - lag;
    const later = power[lag]! * (1 - part) + power[lag + 1]! * part;
    like[i] = (2 * match[i]!) / size / (start + Math.max(0, later));
  }

  let from = 1;
  while (from < last && like[from]! > 0) from++;
  const peaks: number[] = [];
  for (let i = from + 1; i < last; i++) if (like[i]! > 0 && like[i]! >= like[i - 1]! && like[i]! > like[i + 1]!) peaks.push(i);
  const highest = peaks.reduce((h, i) => Math.max(h, like[i]!), 0);
  if (highest < 0.5) return null;
  // Every multiple of the period matches as well as the period itself, so the first good one is it. An octave
  // too high matches a little worse, by twice the power of the odd harmonics: the bar has to be close to the top.
  const first = peaks.find((i) => like[i]! >= 0.97 * highest)!;

  // The same period measured over several repeats is that many times more exact.
  const top = (i: number) => {
    const bend = like[i - 1]! - 2 * like[i]! + like[i + 1]!;
    return i + (bend < 0 ? (like[i - 1]! - like[i + 1]!) / (2 * bend) : 0);
  };
  let period = top(first);
  for (let k = 2; (k + 0.5) * period < last; k++) {
    let at = Math.round(k * period);
    while (at < last - 1 && like[at + 1]! > like[at]!) at++;
    while (at > 1 && like[at - 1]! > like[at]!) at--;
    if (Math.abs(at / k - period) > 0.02 * period + 1 / k || like[at]! < 0.9 * like[first]!) break;
    period = top(at) / k;
  }
  const hz = (sampleRate * up) / period;
  return hz > HIGHEST ? null : { hz, clarity: Math.min(1, like[first]!) };
}

/** The note closest to a frequency, and how far off it is (-50..50 cents). */
export function nearestNote(hz: number, a4 = 440): { midi: number; name: string; cents: number } {
  const exact = hzToMidi(hz, a4);
  const midi = Math.round(exact);
  return { midi, name: `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`, cents: 100 * (exact - midi) };
}

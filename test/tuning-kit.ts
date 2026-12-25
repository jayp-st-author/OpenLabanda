/** A made-up singer for the tests of vocal tuning, characters and the Voice Cleaner. */
import type { AutoPitch } from '../src/model/types.ts';
import { random } from '../src/effects/kit.ts';
import { SR, samples } from './effects-helpers.ts';

export const plain: AutoPitch = { bypass: false, tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.8, mix: 1 };
export const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
export const rms = (x: Float32Array, from = 0, to = x.length / SR) => {
  const part = x.subarray(Math.round(from * SR), Math.round(to * SR));
  return Math.sqrt(part.reduce((s, v) => s + v * v, 0) / part.length);
};
export const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** Sings `pitch(t)` as a MIDI number with the overtones of an open vowel. NaN is silence. */
export function sing(seconds: number, pitch: (t: number) => number, level = 0.2): Float32Array<ArrayBuffer> {
  let phase = 0, loud = 0, last = 60;
  return samples(seconds, (t) => {
    const p = pitch(t);
    if (!Number.isNaN(p)) last = p;
    loud += ((Number.isNaN(p) ? 0 : level) - loud) * 0.002;
    const f = hz(last);
    phase += f / SR;
    let v = 0;
    for (let k = 1; k <= 24 && k * f < 9000; k++) {
      const formants = 1 / k + 0.6 * Math.exp(-(((k * f - 700) / 200) ** 2)) + 0.4 * Math.exp(-(((k * f - 1200) / 200) ** 2)) + 0.15 * Math.exp(-(((k * f - 2800) / 350) ** 2));
      v += formants * Math.sin(2 * Math.PI * k * phase);
    }
    return loud * v * 0.6;
  });
}

/** Four notes with vibrato, a little off, with pauses and a breath: what a character works on. */
export function line(): Float32Array<ArrayBuffer> {
  const hiss = random(3), notes = [60.2, 63.8, 67.25, 64.8];
  return sing(2.4, (t) => (t % 0.6 > 0.48 || t < 0.05 ? NaN : notes[Math.floor(t / 0.6)]! + 0.3 * Math.sin(2 * Math.PI * 5.5 * t)))
    .map((v, i) => v + (i / SR % 0.6 > 0.5 ? 0.02 * hiss() : 0));
}

/** The pitch every 10 ms as a MIDI number, NaN where there is none. Autocorrelation, and nothing the tuning itself uses. */
export function pitchOf(x: Float32Array, near = 60): Float32Array {
  const size = 1400, lags = [hz(near + 9), hz(near - 9)].map((f) => Math.round(SR / f)) as [number, number];
  return Float32Array.from({ length: Math.floor((x.length - size - lags[1] - 2) / 441) }, (_, n) => {
    const at = n * 441, r = (lag: number) => {
      let xy = 0, xx = 1e-9, yy = 1e-9;
      for (let i = 0; i < size; i++) { const a = x[at + i]!, b = x[at + i + lag]!; xy += a * b; xx += a * a; yy += b * b; }
      return xy / Math.sqrt(xx * yy);
    };
    let best = 0, top = 0;
    for (let lag = lags[0]; lag <= lags[1]; lag++) { const v = r(lag); if (v > top + 0.005) { top = v; best = lag; } }
    if (top < 0.7) return NaN;
    const a = r(best - 1), c = r(best + 1), bend = a - 2 * top + c;
    return 69 + 12 * Math.log2(SR / (best + (bend < 0 ? (a - c) / (2 * bend) : 0)) / 440);
  });
}
export const middle = (x: Float32Array, from: number, to: number) => {
  const part = [...x.slice(Math.round(from * 100), Math.round(to * 100))].filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  return part[part.length >> 1]!;
};
export const range = (x: Float32Array, from: number, to: number) => {
  const part = [...x.slice(Math.round(from * 100), Math.round(to * 100))].filter((v) => !Number.isNaN(v));
  return Math.max(...part) - Math.min(...part);
};

const wave = (f: number, t: number) => Math.sin(2 * Math.PI * f * t);
/** Six syllables with overtones, vowels and consonants. */
export function spoken() {
  const rand = random(41);
  let phase = 0;
  return samples(2, (t) => {
    const syllable = t * 3, u = syllable % 1;
    phase += (155 + 42 * Math.sin(7*t) + 20 * u) / SR;
    let v = 0;
    for (let j = 1; j <= 22; j++) v += wave(j, phase) * (1 + 2 * Math.exp(-((j-4)**2)/3) + Math.exp(-((j-12)**2)/8)) / j;
    return t < 0.18 || t > 1.91 ? 0 : (u < 0.14 ? 0.065 * rand() : 0.12 * v * Math.sin(Math.PI * u) ** 2);
  });
}

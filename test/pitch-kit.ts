/** A made-up singer and the measures for it: harmonics under fixed formants, with vibrato and slides between the notes. */
import { measurePitch } from '../src/analysis/pitch.ts';
import { hzToMidi } from '../src/analysis/signal.ts';
import { withEdits } from '../src/engine/stretch-notes.ts';
import type { PitchEdit } from '../src/model/types.ts';
import { audio, SR } from './engine-kit.ts';

const FORMANTS = [[250, 220, 0.6], [700, 110, 1], [1150, 130, 0.6], [2600, 180, 0.35], [3500, 250, 0.2]] as const;
export const throat = (hz: number): number => FORMANTS.reduce((s, [at, width, level]) => s + level * Math.exp(-0.5 * ((hz - at) / width) ** 2), 0.05 / (1 + hz / 2000));
export const toHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Notes follow each other at once; a pitch of 0 is a rest. */
export function sing(notes: { for: number; pitch: number }[], { vibrato = 0.4, level = 0.2 } = {}): Float32Array<ArrayBuffer> {
  const parts = notes.map((n, i) => ({ ...n, at: notes.slice(0, i).reduce((s, x) => s + x.for, 0) }));
  const total = notes.reduce((s, n) => s + n.for, 0);
  const out = new Float32Array(Math.round(total * SR));
  let [phase, k, loud, pitch] = [0, 0, 0, parts[0]!.pitch];
  let colours: number[] = [];
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    while (k < parts.length - 1 && t >= parts[k + 1]!.at) k++;
    const now = parts[k]!;
    // 5 ms to a new pitch or level.
    if (now.pitch) pitch = loud < 0.01 ? now.pitch : pitch + (now.pitch - pitch) / (0.005 * SR);
    const left = total - t;
    loud += ((now.pitch && left > 0.02 ? 1 : 0) - loud) / (0.005 * SR);
    const hz = toHz(pitch + vibrato * Math.sin(2 * Math.PI * 5.5 * t));
    phase = (phase + hz / SR) % 1;
    // The throat hears the pitch move 700 times a second, which is plenty and saves most of the time.
    if (i % 64 === 0) colours = Array.from({ length: Math.floor(7000 / hz) }, (_, h) => throat((h + 1) * hz));
    let v = 0;
    for (let h = 1; h <= colours.length; h++) v += colours[h - 1]! * Math.sin(2 * Math.PI * (h * phase + h * h * 0.11));
    out[i] = level * loud * v;
  }
  return out;
}

/** Seconds between readings; 18 to a turn of the vibrato. */
const STEP = 1 / 5.5 / 18;
const LOG = !!process.env.LOG;
export const log = (...x: unknown[]) => { if (LOG) console.log(...x); };
export const at = (s: number) => Math.round(s * SR);
export const pitchAt = (x: Float32Array, t: number, seconds = 0.03): number => {
  const heard = measurePitch(x.slice(at(t - seconds / 2), at(t + seconds / 2)), SR, 88200);
  return heard ? hzToMidi(heard.hz) : NaN;
};
export const pitches = (x: Float32Array, from: number, to: number) => Float32Array.from({ length: Math.floor((to - from) / STEP) }, (_, i) => pitchAt(x, from + i * STEP));
/** Over whole turns of the vibrato. */
export const mean = (x: Float32Array, from: number, turns = 2) => pitches(x, from, from + turns / 5.5).reduce((a, b, _, all) => a + b / all.length, 0);
export const rms = (x: Float32Array, from: number, to: number) => Math.sqrt(x.subarray(at(from), at(to)).reduce((s, v) => s + v * v, 0) / (at(to) - at(from)));
export const edited = async (x: Float32Array<ArrayBuffer>, edits: PitchEdit[]) => (await withEdits(audio(x), edits, 0, x.length))[0]!;
export const phrase = (low: number) => sing([{ for: 0.5, pitch: low }, { for: 0.6, pitch: low + 2 }, { for: 0.5, pitch: low + 4 }]);
/** Where the middle note of the phrase begins and ends. */
export const [A, B] = [0.5, 1.1];

/** How far the colour of a voice moved, in semitones: where its harmonics fit the throat that made it best. */
export function colour(x: Float32Array, t: number, hz: number): number {
  const size = 8192;
  const from = at(t) - size / 2;
  const heard: [number, number][] = [];
  for (let h = 1; h * hz < 4200; h++) {
    let [re, im] = [0, 0];
    for (let i = 0; i < size; i++) {
      const v = x[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
      re += v * Math.cos((2 * Math.PI * h * hz * i) / SR);
      im += v * Math.sin((2 * Math.PI * h * hz * i) / SR);
    }
    heard.push([h * hz, Math.log(Math.hypot(re, im) + 1e-9)]);
  }
  let best = [Infinity, 0];
  for (let d = -6; d <= 6; d += 0.1) {
    const miss = heard.map(([f, l]) => l - Math.log(throat(f / 2 ** (d / 12))));
    const middle = miss.reduce((a, b) => a + b, 0) / miss.length;
    const off = miss.reduce((s, m) => s + (m - middle) ** 2, 0);
    if (off < best[0]!) best = [off, d];
  }
  return best[1]!;
}

/** Level above everything the singer makes, in dB under the voice around it. A click fills it. */
export function clicks(x: Float32Array, t: number): number {
  const size = 2048;
  const from = at(t) - size / 2;
  let sum = 0;
  for (let hz = 12000; hz < 20000; hz += 100) {
    let [re, im] = [0, 0];
    for (let i = 0; i < size; i++) {
      const v = x[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) / size;
      re += v * Math.cos((2 * Math.PI * hz * i) / SR);
      im += v * Math.sin((2 * Math.PI * hz * i) / SR);
    }
    sum += re * re + im * im;
  }
  return 10 * Math.log10(sum + 1e-20) - 20 * Math.log10(rms(x, t - 0.05, t + 0.05));
}

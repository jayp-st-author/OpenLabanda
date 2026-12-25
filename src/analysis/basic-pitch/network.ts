/**
 * Runs Basic Pitch, a small neural network by Spotify that hears which notes sound together (see LICENSE and NOTICE in
 * this folder). The code is ours; the numbers in weights.ts are theirs. It hears two seconds at a time, at 22,050 samples
 * per second, and gives a likelihood for all 88 notes of a piano, 172 times.
 */
import { multiplier } from './multiply.ts';

export const RATE = 22050;
export const HOP = 256;
export const SAMPLES = 43844;
export const FRAMES = 172;
export const PITCHES = 88;
/** The lowest note, as a MIDI number. */
export const LOWEST = 21;

/** Three bins per semitone. The spectrum goes on above the piano, for the overtones. */
const BINS = 264;
const ALL_BINS = 309;
const OCTAVE = 36;
/** How many bins up the half, the note itself and its 2nd to 7th harmonic are. */
const HARMONICS = [-36, 0, 36, 57, 72, 84, 93, 101];
const CHANNELS = HARMONICS.length;
const SHAPE = 8;

export interface Heard {
  /** Likelihood that a note sounds, and that it begins: `FRAMES` rows of `PITCHES`. */
  note: Float32Array;
  onset: Float32Array;
  /** Where in between the notes the pitch is: `FRAMES` rows of three bins per semitone. */
  contour: Float32Array;
}

/** Takes `SAMPLES` samples each time. */
export function basicPitch(weights: Float32Array): (sound: Float32Array) => Heard {
  const { take, layer, bank } = layers(weights);
  const half = take(128);
  const low = new Float64Array(256).map((_, i) => half[i < 128 ? i : 255 - i]!);
  // In the order in which their numbers are stored.
  const shape = layer(SHAPE, CHANNELS, 3, 39, BINS), contours = layer(1, SHAPE, 5, 5, BINS);
  const noteParts = layer(32, 1, 7, 7, BINS, 3), notes = layer(1, 32, 7, 3, PITCHES);
  const onsetParts = layer(32, CHANNELS, 5, 5, BINS, 3), onsets = layer(1, 33, 3, 3, PITCHES);
  const waves = bank(Array.from({ length: OCTAVE }, (_, i) => wave(27.5 * 2 ** ((ALL_BINS - OCTAVE + i) / OCTAVE))).flat());

  return (sound) => {
    const spectrum = constantQ(sound, waves, low);
    const stack = new Float32Array(FRAMES * BINS * CHANNELS);
    for (let t = 0; t < FRAMES; t++) {
      HARMONICS.forEach((up, c) => {
        for (let b = Math.max(0, -up); b < BINS && b + up < ALL_BINS; b++) stack[(t * BINS + b) * CHANNELS + c] = spectrum[t * ALL_BINS + b + up]!;
      });
    }
    const contour = likely(contours(positive(shape(stack))));
    const note = likely(notes(positive(noteParts(contour))));
    const parts = positive(onsetParts(stack));
    const both = new Float32Array(FRAMES * PITCHES * 33);
    for (let i = 0; i < note.length; i++) {
      both[i * 33] = note[i]!;
      for (let k = 0; k < 32; k++) both[i * 33 + 1 + k] = parts[i * 32 + k]!;
    }
    return { note, onset: likely(onsets(both)), contour };
  };
}

function positive(x: Float32Array): Float32Array {
  for (let i = 0; i < x.length; i++) if (x[i]! < 0) x[i] = 0;
  return x;
}
function likely(x: Float32Array): Float32Array {
  for (let i = 0; i < x.length; i++) x[i] = 1 / (1 + Math.exp(-x[i]!));
  return x;
}

/** The tone that one bin of the top octave listens for, 256 samples around its middle, and the same a quarter turn on. */
function wave(hz: number): Float32Array[] {
  const length = Math.ceil(RATE / hz / (2 ** (1 / OCTAVE) - 1));
  const before = Math.ceil(length / 2);
  return [Math.cos, Math.sin].map((turn) => {
    const all = new Float32Array(256);
    for (let i = 0; i < length; i++) all[128 - before + i] = ((1 - Math.cos((2 * Math.PI * i) / length)) / length) * turn((2 * Math.PI * hz * (i - before)) / RATE);
    return all;
  });
}

/** How loud every third of a semitone is, `FRAMES` rows from low to high, as the network wants it. */
function constantQ(sound: Float32Array, waves: ReturnType<ReturnType<typeof layers>['bank']>, low: Float64Array): Float64Array {
  const out = new Float64Array(FRAMES * ALL_BINS);
  let x = Float64Array.from(sound), hop = HOP;
  // Each octave down is the same waves on sound at half the rate.
  for (let bottom = ALL_BINS - OCTAVE; ; bottom -= OCTAVE) {
    const n = x.length;
    // 128 samples more on both sides, mirrored.
    const wide = new Float32Array(n + 256);
    wide.set(x, 128);
    for (let i = 1; i <= 128; i++) {
      wide[128 - i] = x[i]!;
      wide[127 + n + i] = x[n - 1 - i]!;
    }
    const heard = waves(wide, hop);
    for (let i = Math.max(0, -bottom); i < OCTAVE; i++) {
      const bin = bottom + i;
      // The network was taught to weigh long tones against short ones like this.
      const weight = Math.ceil(RATE / (27.5 * 2 ** (bin / OCTAVE)) / (2 ** (1 / OCTAVE) - 1));
      for (let t = 0; t < FRAMES; t++) {
        const a = heard[(t * OCTAVE + i) * 2]!, b = heard[(t * OCTAVE + i) * 2 + 1]!;
        out[t * ALL_BINS + bin] = 10 * Math.log10((a * a + b * b) * weight + 1e-10);
      }
    }
    if (bottom <= 0) break;
    const next = new Float64Array(Math.floor((n - 2) / 2) + 1);
    for (let i = 0; i < next.length; i++) {
      const start = 2 * i - 127;
      let v = 0;
      for (let k = Math.max(0, -start), end = Math.min(256, n - start); k < end; k++) v += x[start + k]! * low[k]!;
      next[i] = v;
    }
    x = next;
    hop /= 2;
  }
  let [least, most] = [Infinity, -Infinity];
  for (const v of out) { if (v < least) least = v; if (v > most) most = v; }
  const range = most - least;
  // The last two numbers are the network's own.
  for (let i = 0; i < out.length; i++) out[i] = (range ? (out[i]! - least) / range : 0) * 2.480741024017334 - 0.8769183158874512;
  return out;
}

/** Where the filters end in the memory, and the numbers they work on begin. */
const SCRATCH = 100_000;

/** Slides filters over `width` pitches at every time; nothing is outside. `step` 3 goes from bins to semitones. */
function layers(weights: Float32Array) {
  const { memory, multiply } = multiplier();
  let used = 0, read = 0;
  const room = (length: number) => { used += length; return used - length; };
  const out = room(16);
  const take = (n: number) => weights.subarray(read, read += n);

  return {
    take,
    /** Compares sound with waves of 256 samples, `FRAMES` times, `hop` samples further each time. */
    bank(waves: Float32Array[]) {
      const start = room(waves.length * 256);
      waves.forEach((w, n) => w.forEach((v, i) => { memory[start + (n - (n % 4)) * 256 + i * 4 + (n % 4)] = v; }));
      return (x: Float32Array, hop: number): Float32Array => {
        memory.set(x, SCRATCH);
        const result = new Float32Array(FRAMES * waves.length);
        for (let t = 0; t < FRAMES; t += 4) {
          for (let n = 0; n < waves.length; n += 4) {
            multiply(4 * (SCRATCH + t * hop), 4 * (start + n * 256), 4 * out, 4 * hop, 8 * hop, 12 * hop, 1024, 0, 1);
            for (let i = 0; i < 16; i++) result[(t + (i >> 2)) * waves.length + n + (i & 3)] = memory[out + i]!;
          }
        }
        return result;
      };
    },
    layer(count: number, channels: number, time: number, pitch: number, width: number, step = 1) {
      const run = pitch * channels, size = time * run, groups = Math.ceil(count / 4);
      const learned = take(count * size), add = take(count);
      // Four filters lie next to each other; where there is only one, the other three are zero.
      const filters = room(groups * 4 * size);
      learned.forEach((v, i) => {
        const filter = Math.floor(i / size);
        memory[filters + (filter - (filter % 4)) * size + (i % size) * 4 + (filter % 4)] = v;
      });
      const side = (pitch - step) / 2, row = (width + 2 * side) * channels, above = (time - 1) / 2, places = width / step;

      return (x: Float32Array): Float32Array => {
        const wide = SCRATCH;
        memory.fill(0, wide, wide + (FRAMES + time - 1) * row);
        for (let t = 0; t < FRAMES; t++) memory.set(x.subarray(t * width * channels, (t + 1) * width * channels), wide + (t + above) * row + side * channels);
        const result = new Float32Array(FRAMES * places * count);
        const next = 4 * step * channels;
        for (let t = 0; t < FRAMES; t++) {
          for (let p = 0; p < places; p += 4) {
            const x = 4 * (wide + t * row + p * step * channels);
            for (let g = 0; g < groups; g++) {
              multiply(x, 4 * (filters + g * 4 * size), 4 * out, next, 2 * next, 3 * next, 4 * run, 4 * (row - run), time);
              for (let n = 0; n < 4; n++) {
                for (let k = 4 * g; k < Math.min(count, 4 * g + 4); k++) result[(t * places + p + n) * count + k] = memory[out + 4 * n + (k % 4)]! + add[k]!;
              }
            }
          }
        }
        return result;
      };
    },
  };
}

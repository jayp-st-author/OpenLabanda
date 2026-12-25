/**
 * No two instruments may measure nearly the same: each has to be worth its place in the browser.
 * SOUND_PAIRS=<how many> with --reporter=default prints the closest pairs, SOUND_TABLE=<id pattern> only those of matching ones.
 */
import { expect, test } from 'vitest';
import { fft, twiddles } from '../src/engine/fft.ts';
import { morePresets } from '../src/instruments/more-presets.ts';
import { instruments } from '../src/instruments/registry.ts';
import type { InstrumentDef } from '../src/instruments/types.ts';
import { RATE, each, render } from './instruments-render.ts';
import { soft } from './soft-kit.ts';

/** Closer than this, in dB, and two sounds are twins. The Grand and the Bright Piano, one sound in two shades, are 5.5 apart. */
const TWINS = 5;
/** Both are among the first seventy: imported songs were measured with them, so they stay as they are. */
const KNOWN = ['reed-lead / trumpet'];
const HOLD = 0.8, LENGTH = 1.2;
/** Every instrument plays the first two, so that all can be compared. The third is an octave where it is at home. */
const notes = (def: InstrumentDef): [pitch: number, velocity: number][] => [[50, 0.9], [50, 0.4], [def.category === 'bass' ? 38 : 69, 0.8]];

const SIZE = 2048, { cos, sin } = twiddles(SIZE);
const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
/** Middles of the spectra in seconds: close together at the start, and two after the key is let go. */
const TIMES = [0.024, 0.06, 0.12, 0.25, 0.45, 0.7, 0.86, 1];
/** A third of an octave each, from 56 Hz. */
const BANDS = 25, bandOf = Int32Array.from({ length: SIZE / 2 }, (_, k) => Math.floor(3 * Math.log2(Math.max(1, k * RATE) / SIZE / 56)));
const STEP = Math.round(0.01 * RATE);

/** One note: power in dB per band and moment, loudness in dB every 10 ms, and how much of each moment is on the sides only. */
interface Heard { bands: Float64Array; curve: Float64Array; sides: Float64Array }

const decibels = (power: Float64Array, range: number) => {
  const floor = Math.max(1e-12, power.reduce((a, b) => Math.max(a, b), 0)) * 10 ** (-range / 10);
  return power.map((v) => 10 * Math.log10(Math.max(v, floor)));
};

async function hear(def: InstrumentDef): Promise<Heard[]> {
  const out: Heard[] = [];
  for (const [pitch, velocity] of notes(def)) {
    const [l, r] = await render(def, LENGTH, (node) => node.play(pitch, velocity, 0, HOLD));
    const bands = new Float64Array(TIMES.length * BANDS), sides = new Float64Array(TIMES.length);
    TIMES.forEach((time, t) => {
      // Two real signals at once: the middle as the real part, the side as the imaginary one.
      const from = Math.round(time * RATE) - SIZE / 2;
      const re = hann.map((w, i) => w * ((l[from + i] ?? 0) + (r[from + i] ?? 0)) / 2), im = hann.map((w, i) => w * ((l[from + i] ?? 0) - (r[from + i] ?? 0)) / 2);
      const mid = re.reduce((a, v) => a + v * v, 0), side = im.reduce((a, v) => a + v * v, 0);
      sides[t] = side / (mid + side + 1e-12);
      fft(re, im, cos, sin);
      for (let k = 1; k < SIZE / 2; k++) {
        const b = bandOf[k]!, m = SIZE - k;
        if (b >= 0 && b < BANDS) bands[t * BANDS + b]! += re[k]! ** 2 + im[k]! ** 2 + re[m]! ** 2 + im[m]! ** 2;
      }
    });
    const curve = Float64Array.from({ length: Math.floor((LENGTH * RATE) / STEP) }, (_, i) => {
      let sum = 0;
      for (let k = i * STEP; k < (i + 1) * STEP; k++) sum += l[k]! ** 2 + r[k]! ** 2;
      return sum / STEP;
    });
    out.push({ bands: decibels(bands, 55), curve: decibels(curve, 40), sides });
  }
  return out;
}

/** Usual difference in dB once both are equally loud. What is louder in either of them counts for more. */
function differ(a: Float64Array[], b: Float64Array[]): number {
  let weights = 0, sum = 0, squares = 0;
  a.forEach((x, n) => {
    const y = b[n]!;
    let lowX = Infinity, lowY = Infinity;
    for (let i = 0; i < x.length; i++) { lowX = Math.min(lowX, x[i]!); lowY = Math.min(lowY, y[i]!); }
    for (let i = 0; i < x.length; i++) {
      const w = Math.max(x[i]! - lowX, y[i]! - lowY), d = x[i]! - y[i]!;
      weights += w; sum += w * d; squares += w * d * d;
    }
  });
  return weights ? Math.sqrt(Math.max(0, squares / weights - (sum / weights) ** 2)) : 0;
}

/** How far apart two instruments are: tone over time, loudness over time and width. All on one side counts like 12 dB. */
function distance(a: Heard[], b: Heard[], same: boolean): number {
  const n = same ? 3 : 2, x = a.slice(0, n), y = b.slice(0, n);
  const width = Math.sqrt(x.reduce((s, h, i) => s + h.sides.reduce((q, v, t) => q + (Math.sqrt(v) - Math.sqrt(y[i]!.sides[t]!)) ** 2, 0), 0) / (n * TIMES.length));
  return Math.hypot(differ(x.map((h) => h.bands), y.map((h) => h.bands)), differ(x.map((h) => h.curve), y.map((h) => h.curve)), 12 * width);
}

test('no two instruments measure nearly the same', () => soft(async () => {
  const all = instruments.filter((i) => !i.pads && i.category !== 'sampler' && i.category !== 'drums');
  const heard = await each(all, hear);
  const later = new Set(morePresets.map((p) => p.id));
  const pairs: { a: string; b: string; far: number }[] = [];
  all.forEach((a, i) => all.slice(0, i).forEach((b, j) => {
    pairs.push({ a: a.id, b: b.id, far: distance(heard[i]!, heard[j]!, (a.category === 'bass') === (b.category === 'bass')) });
  }));
  pairs.sort((p, q) => p.far - q.far);
  const show = (p: (typeof pairs)[number]) => `${p.far.toFixed(2)} ${p.a}${later.has(p.a) ? '' : ' (old)'} / ${p.b}${later.has(p.b) ? '' : ' (old)'}`;
  const pattern = new RegExp(process.env.SOUND_TABLE ?? '');
  if (process.env.SOUND_PAIRS) console.log(pairs.filter((p) => pattern.test(p.a) || pattern.test(p.b)).slice(0, Number(process.env.SOUND_PAIRS)).map(show).join('\n'));
  expect(all.length).toBeGreaterThan(280);
  expect(pairs.filter((p) => p.far < TWINS && !KNOWN.includes(`${p.a} / ${p.b}`)).map(show)).toEqual([]);
}));

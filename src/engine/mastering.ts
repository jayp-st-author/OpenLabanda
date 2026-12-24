/**
 * Mastering: tone and loudness of the finished mix.
 *
 * One processor does all of it. It splits the mix into BANDS and turns each band up or down by an amount
 * read from a table, depending on how loud the whole mix and that band are at the moment. A gentle
 * compressor with an equaliser is such a table, and so is whatever another app's mastering did to a song:
 * `learnMastering` measures it. A limiter keeps peaks under a ceiling.
 *
 * Table layout: for every band, one gain per level of the whole mix, then one per level of the band.
 * The gain that applies is the sum of the two, each read off between its nearest LEVELS.
 */
import type { LearnedMastering, Mastering } from '../model/types.ts';
import { clamp } from '../model/ops.ts';
import { fft, twiddles } from './fft.ts';
import { pacer } from './pacer.ts';
import { defineWorklet } from './worklet.ts';

const SIZE = 2048;
const HOP = 512;
const BANDS = 16;
/** Levels in dB that the table has entries for, `LEVEL_STEP` apart up to 0. */
const LEVELS = 10;
const LEVEL_STEP = 6;
/** A band holds only part of the sound, so its levels are read this much higher. */
const BAND_BOOST = 9;
const CEILING = 0.98;

/** Band centres in Hz, spaced like hearing. */
const centres = Array.from({ length: BANDS }, (_, b) => {
  const place = (hz: number) => 21.4 * Math.log10(1 + 0.00437 * hz);
  const e = place(30) + ((place(18000) - place(30)) * b) / (BANDS - 1);
  return (10 ** (e / 21.4) - 1) / 0.00437;
});

/** Where each FFT bin lies between two bands: 3.25 is a quarter of the way from band 3 to band 4. */
const binBands = (sampleRate: number): Float64Array => new Float64Array(SIZE / 2 + 1).map((_, k) => {
  const hz = (k * sampleRate) / SIZE;
  const above = centres.findIndex((c) => c > hz);
  if (above === 0) return 0;
  return above < 0 ? BANDS - 1 : above - 1 + (hz - centres[above - 1]!) / (centres[above]! - centres[above - 1]!);
});

const window = new Float64Array(SIZE).map((_, i) => Math.sin((Math.PI * i) / SIZE));
/** Turns the sum of a spectrum's powers into the power of the sound, both sides added. */
const POWER = 2 / (SIZE * SIZE);

// --- Presets --------------------------------------------------------------------------------------

export interface MasteringPreset {
  id: string;
  name: string;
  about: string;
  /** dB added to quiet parts, taken back above `from` by `slope` dB per dB. */
  lift: number;
  from: number;
  slope: number;
  /** dB at 40 Hz, 150 Hz, 400 Hz, 1.5 kHz, 4 kHz and 12 kHz. */
  tone: [number, number, number, number, number, number];
  /** 1 leaves the stereo image alone. */
  width: number;
}

/** At full intensity; half is the everyday setting. */
export const MASTERING_PRESETS: MasteringPreset[] = [
  { id: 'balanced', name: 'Balanced', about: 'Even tone and a steady level. Suits most songs.', lift: 9, from: -27, slope: 0.4, tone: [1, 0.5, -1.5, 0, 0.5, 2], width: 1 },
  { id: 'loud', name: 'Loud', about: 'Dense and up front, for energetic songs.', lift: 15, from: -30, slope: 0.6, tone: [1.5, 1, -2, 0.5, 1.5, 2], width: 1 },
  { id: 'clear', name: 'Clear', about: 'Lifts voices and detail out of a dull mix.', lift: 8, from: -26, slope: 0.36, tone: [-1, -1, -3, 1, 3, 5], width: 1 },
  { id: 'warm', name: 'Warm', about: 'Fuller lows and softer highs.', lift: 9, from: -28, slope: 0.42, tone: [2.5, 3, 1, 0, -1.5, -3], width: 1 },
  { id: 'punchy', name: 'Punchy', about: 'Weight in the drums and bass, light on the rest.', lift: 7, from: -20, slope: 0.35, tone: [4, 2, -3, 0, 2, 1.5], width: 1 },
  { id: 'wide', name: 'Wide', about: 'Opens up the stereo image and adds air.', lift: 8, from: -26, slope: 0.36, tone: [0.5, 0, -1.5, 0, 1, 4], width: 1.6 },
  { id: 'gentle', name: 'Gentle', about: 'Barely there. Keeps the difference between soft and loud.', lift: 4, from: -22, slope: 0.18, tone: [0.5, 0, -0.5, 0, 0.5, 1], width: 1 },
];

const db = (x: number): number => 10 ** (x / 20);

/** Read a curve given at a few frequencies, along a logarithmic axis. */
function curveAt(hz: number, points: readonly [number, number][]): number {
  const i = points.findIndex(([f]) => f >= hz);
  if (i <= 0) return points.at(i)![1];
  const [[f0, v0], [f1, v1]] = [points[i - 1]!, points[i]!];
  return v0 + (v1 - v0) * (Math.log(hz / f0) / Math.log(f1 / f0));
}

/** What the processor works with. A band's gain is the table's, raised to `amount`, times its `knobs` entry. */
interface Plan { table: Float64Array; amount: number; knobs: Float64Array; ceiling: number; width: number; input: number; bypass: boolean }

function plan(m: Mastering): Plan {
  const learned = m.preset === 'learned' && m.learned?.table.length === BANDS * LEVELS * 2 ? m.learned : null;
  const preset = MASTERING_PRESETS.find((p) => p.id === m.preset) ?? MASTERING_PRESETS[0]!;
  const tones = [40, 150, 400, 1500, 4000, 12000].map((f, i): [number, number] => [f, preset.tone[i]!]);
  const table = learned ? Float64Array.from(learned.table) : new Float64Array(BANDS * LEVELS * 2);
  if (!learned) {
    centres.forEach((hz, b) => {
      for (let l = 0; l < LEVELS; l++) {
        const level = (l - LEVELS + 1) * LEVEL_STEP;
        table[b * 2 * LEVELS + l] = db(preset.lift - preset.slope * Math.max(0, level - preset.from) + curveAt(hz, tones));
      }
    });
  }
  // A measured table applies as it is at the intensity it was measured at.
  const amount = learned ? (learned.intensity > 0 ? clamp(m.intensity / learned.intensity, 0, 4) : 1) : m.intensity;
  const knobs: [number, number][] = [[80, m.low], [300, 0], [500, m.mid], [2000, m.mid], [3500, 0], [8000, m.high]];
  return {
    table, amount, knobs: Float64Array.from(centres, (hz) => db(curveAt(hz, knobs))), input: clamp(m.input, 0, 16), bypass: m.bypass,
    // The master fader comes after this, so a ceiling above 1 is normal for a mix with that fader pulled down.
    ceiling: learned ? clamp(learned.ceiling, CEILING, 8) : CEILING,
    width: learned ? 1 : 1 + (preset.width - 1) * amount,
  };
}

// --- Processor ------------------------------------------------------------------------------------

/** The gain of each band for the band powers of one moment. Also pasted into the worklet as text. */
function bandGains(power: Float64Array, { table, amount, knobs }: Plan, out: Float64Array, levels: number, step: number, boost: number): void {
  const read = (p: number, extra: number, at: number) => {
    const x = Math.min(levels - 1, Math.max(0, (10 * Math.log10(p + 1e-12) + extra) / step + levels - 1));
    const i = Math.min(levels - 2, Math.floor(x));
    return table[at + i]! * (i + 1 - x) + table[at + i + 1]! * (x - i);
  };
  let total = 0;
  for (const p of power) total += p;
  for (let b = 0; b < out.length; b++) {
    const gain = read(total, 0, b * 2 * levels) + read(power[b]!, boost, (b * 2 + 1) * levels);
    out[b] = Math.max(1e-3, gain) ** amount * knobs[b]!;
  }
}

const LIMIT = 128;

defineWorklet('ol-mastering', `
const fft = ${fft.toString()};
const twiddles = ${twiddles.toString()};
const bandGains = ${bandGains.toString()};
const SIZE = ${SIZE}, HOP = ${HOP}, LIMIT = ${LIMIT}, MASK = SIZE * 2 - 1;
registerProcessor('ol-mastering', class extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super();
    this.o = o;
    this.plan = o.plan;
    this.wet = o.plan.bypass ? 0 : 1;
    this.level = o.plan.input;
    this.t = twiddles(SIZE);
    this.in = [new Float64Array(SIZE * 2), new Float64Array(SIZE * 2)];
    this.out = [new Float64Array(SIZE * 2), new Float64Array(SIZE * 2)];
    this.re = new Float64Array(SIZE);
    this.im = new Float64Array(SIZE);
    this.power = new Float64Array(${BANDS});
    this.gains = new Float64Array(${BANDS});
    this.at = 0;
    this.hold = 1;
    this.edge = 1;
    this.port.onmessage = ({ data }) => { if (data) this.plan = data; else this.dead = true; };
  }
  frame(end) {
    const { re, im, o, plan, power, gains, t } = this;
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & MASK;
      re[i] = this.in[0][p] * o.window[i] * plan.input;
      im[i] = this.in[1][p] * o.window[i] * plan.input;
    }
    // Left and right travel together as one complex signal. The same real gain on bins k and -k filters both.
    fft(re, im, t.cos, t.sin);
    power.fill(0);
    const half = SIZE / 2;
    for (let k = 0; k <= half; k++) {
      const m = (SIZE - k) % SIZE, p = (re[k] * re[k] + im[k] * im[k] + (m === k ? 0 : re[m] * re[m] + im[m] * im[m])) * o.scale;
      const x = o.bins[k], b = Math.floor(x);
      power[b] += p * (b + 1 - x);
      if (x > b) power[b + 1] += p * (x - b);
    }
    bandGains(power, plan, gains, ${LEVELS}, ${LEVEL_STEP}, ${BAND_BOOST});
    for (let k = 0; k <= half; k++) {
      const x = o.bins[k], b = Math.floor(x), m = (SIZE - k) % SIZE;
      const g = gains[b] * (b + 1 - x) + (x > b ? gains[b + 1] * (x - b) : 0);
      re[k] *= g; im[k] *= g;
      if (m !== k) { re[m] *= g; im[m] *= g; }
    }
    fft(im, re, t.cos, t.sin);
    // Overlapping windows add up to SIZE / HOP / 2.
    const scale = 2 * HOP / SIZE / SIZE, wide = (1 + plan.width) / 2, cross = (1 - plan.width) / 2;
    for (let i = 0; i < SIZE; i++) {
      const p = (end - SIZE + i) & MASK, w = o.window[i] * scale;
      this.out[0][p] += (re[i] * wide + im[i] * cross) * w;
      this.out[1][p] += (im[i] * wide + re[i] * cross) * w;
    }
  }
  peak(from) {
    let v = 1e-9;
    for (const ring of this.out) for (let i = 0; i < LIMIT; i++) v = Math.max(v, Math.abs(ring[(from + i) & MASK]));
    return v;
  }
  process([input], [output]) {
    if (this.dead) return false;
    const n = output[0].length, { at, plan } = this;
    for (let c = 0; c < 2; c++) {
      const x = input[c] || input[0];
      // One broken sample would otherwise stay in the limiter for good.
      for (let i = 0; i < n; i++) this.in[c][(at + i) & MASK] = x && Number.isFinite(x[i]) ? x[i] : 0;
    }
    this.at = at + n;
    if (this.at % HOP === 0) this.frame(this.at);
    // The next stretch is already known, so the limiter is down before a peak arrives.
    const from = at - SIZE, target = plan.ceiling / Math.max(plan.ceiling, this.peak(from + LIMIT));
    const next = Math.min(target, this.hold + (1 - this.hold) * 0.04);
    const end = Math.min(this.hold, next), start = this.edge;
    const wet = plan.bypass ? 0 : 1, was = this.wet;
    for (let i = 0; i < n; i++) {
      const p = (from + i) & MASK, k = (i + 1) / n;
      const g = start + (end - start) * k, w = was + (wet - was) * k;
      for (let c = 0; c < 2; c++) {
        output[c][i] = w === 0 ? this.in[c][p] : this.in[c][p] * (1 - w) + this.out[c][p] * g * w;
        this.out[c][p] = 0;
      }
    }
    this.hold = next;
    this.edge = end;
    this.wet = wet;
    return true;
  }
});
`);

export interface MasteringNode {
  input: AudioNode;
  output: AudioNode;
  /** Seconds; the same when bypassed. */
  latency: number;
  update(m: Mastering): void;
  dispose(): void;
}

export function createMastering(ctx: BaseAudioContext, m: Mastering): MasteringNode {
  const node = new AudioWorkletNode(ctx, 'ol-mastering', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
    processorOptions: { plan: plan(m), window, bins: binBands(ctx.sampleRate), scale: POWER },
  });
  return {
    input: node, output: node, latency: SIZE / ctx.sampleRate,
    update: (next) => node.port.postMessage(plan(next)),
    dispose() {
      node.disconnect();
      node.port.postMessage(null);
    },
  };
}

// --- Learning -------------------------------------------------------------------------------------

/**
 * Find the table that turns `dry`, our mix before mastering, into `mix`, the original app's finished one.
 * `delay` is how many seconds later the sound is in `mix`, and `level` what its master fader did after mastering.
 * Null when there is too little sound to learn from.
 */
export async function learnMastering(dry: AudioBuffer, mix: AudioBuffer, { delay = 0, level = 1, name = '', intensity = 0.5 } = {}): Promise<LearnedMastering | null> {
  const { sampleRate } = mix;
  if (dry.sampleRate !== sampleRate) throw new Error('The two mixes have different sample rates and can\'t be compared.');
  const { cos, sin } = twiddles(SIZE);
  const bins = binBands(sampleRate);
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  const sides = (x: AudioBuffer) => [x.getChannelData(0), x.getChannelData(x.numberOfChannels > 1 ? 1 : 0)] as const;
  const bandPower = ([l, r]: readonly [Float32Array, Float32Array], from: number, scale: number, out: Float64Array) => {
    for (let i = 0; i < SIZE; i++) {
      re[i] = (l[from + i] ?? 0) * window[i]!;
      im[i] = (r[from + i] ?? 0) * window[i]!;
    }
    fft(re, im, cos, sin);
    out.fill(0);
    for (let k = 0; k <= SIZE / 2; k++) {
      const m = (SIZE - k) % SIZE;
      const p = (re[k]! ** 2 + im[k]! ** 2 + (m === k ? 0 : re[m]! ** 2 + im[m]! ** 2)) * scale;
      const b = Math.floor(bins[k]!);
      const x = bins[k]! - b;
      out[b]! += p * (1 - x);
      if (x) out[b + 1]! += p * x;
    }
  };

  // Least squares per band: which table entries bring our power closest to theirs. A band's gain depends on
  // two entries for the level of the mix and two for its own, so each moment touches four unknowns.
  const count = LEVELS * 2;
  const system = Array.from({ length: BANDS }, () => ({ a: new Float64Array(count * count), y: new Float64Array(count), ours: 0, both: 0 }));
  const [ours, theirs] = [new Float64Array(BANDS), new Float64Array(BANDS)];
  const [a, b] = [sides(dry), sides(mix)];
  const shift = Math.round(delay * sampleRate);
  const place = (p: number, extra: number): [number, number] => {
    const x = clamp((10 * Math.log10(p + 1e-12) + extra) / LEVEL_STEP + LEVELS - 1, 0, LEVELS - 1);
    const i = Math.min(LEVELS - 2, Math.floor(x));
    return [i, x - i];
  };
  const rest = pacer();
  for (let from = 0; from + SIZE <= Math.min(dry.length, mix.length - shift); from += HOP) {
    await rest();
    bandPower(a, from, POWER, ours);
    bandPower(b, from + shift, POWER / (level * level), theirs);
    const [w, wx] = place(ours.reduce((x, y) => x + y, 0), 0);
    for (let band = 0; band < BANDS; band++) {
      const p = ours[band]!;
      const both = Math.sqrt(p * theirs[band]!);
      const [o, ox] = place(p, BAND_BOOST);
      const s = system[band]!;
      const at = [w, w + 1, LEVELS + o, LEVELS + o + 1];
      const share = [1 - wx, wx, 1 - ox, ox];
      for (let i = 0; i < 4; i++) {
        s.y[at[i]!]! += share[i]! * both;
        for (let j = 0; j < 4; j++) s.a[at[i]! * count + at[j]!]! += share[i]! * share[j]! * p;
      }
      s.ours += p;
      s.both += both;
    }
  }
  if (!system.some((s) => s.ours > 1e-3)) return null;
  const fallback = system.reduce((x, s) => x + s.both, 0) / system.reduce((x, s) => x + s.ours, 0);
  const table = system.flatMap(({ a: m, y, ours: p, both }) => {
    // Levels this song never reaches stay near the band's average.
    const mean = (p > 1e-9 ? both / p : fallback) / 2;
    let pull = 1e-12;
    for (let i = 0; i < count; i++) pull += m[i * count + i]! * 1e-4 / count;
    for (let i = 0; i < count; i++) {
      m[i * count + i]! += pull;
      y[i]! += pull * mean;
    }
    return [...solve(m, y)].map((v) => Math.round(clamp(v, -8, 8) * 1e4) / 1e4);
  });
  let peak = 0;
  for (const side of b) for (const v of side) peak = Math.max(peak, Math.abs(v));
  return { name, intensity, ceiling: Math.round((peak / level) * 1e4) / 1e4, table };
}

/** Solve a symmetric positive system in place by elimination. */
function solve(a: Float64Array, y: Float64Array): Float64Array {
  const n = y.length;
  for (let i = 0; i < n; i++) {
    for (let r = i + 1; r < n; r++) {
      const f = a[r * n + i]! / a[i * n + i]!;
      if (!f) continue;
      for (let c = i; c < n; c++) a[r * n + c]! -= f * a[i * n + c]!;
      y[r]! -= f * y[i]!;
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let c = i + 1; c < n; c++) y[i]! -= a[i * n + c]! * y[c]!;
    y[i]! /= a[i * n + i]!;
  }
  return y;
}

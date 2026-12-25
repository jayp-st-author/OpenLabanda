/** The curves drawn for equalisers and compressors, worked out from the same formulas the browser's filters use. */
import type { ParamValue } from '../../model/types.ts';
import { clamp } from '../../model/ops.ts';

type Params = Record<string, ParamValue>;
export interface Section { type: BiquadFilterType; freq: number; q: number; gain: number }

/** Filter coefficients [b0, b1, b2, a1, a2] as the Web Audio specification defines them. */
export function biquad({ type, freq, q, gain }: Section, sampleRate = 44100): [number, number, number, number, number] {
  const w = 2 * Math.PI * clamp(freq / sampleRate, 1e-6, 0.499999);
  const cos = Math.cos(w);
  const sin = Math.sin(w);
  const A = 10 ** (gain / 40);
  const wide = sin / (2 * Math.max(1e-4, q));
  // Low and high pass read Q in dB; shelves have a fixed slope.
  const pass = sin / (2 * 10 ** (q / 20));
  const shelf = 2 * Math.sqrt(A) * (sin / 2) * Math.SQRT2;
  const by = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): [number, number, number, number, number] => (
    [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
  );
  switch (type) {
    case 'lowpass': return by((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + pass, -2 * cos, 1 - pass);
    case 'highpass': return by((1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + pass, -2 * cos, 1 - pass);
    case 'bandpass': return by(wide, 0, -wide, 1 + wide, -2 * cos, 1 - wide);
    case 'notch': return by(1, -2 * cos, 1, 1 + wide, -2 * cos, 1 - wide);
    case 'allpass': return by(1 - wide, -2 * cos, 1 + wide, 1 + wide, -2 * cos, 1 - wide);
    case 'peaking': return by(1 + wide * A, -2 * cos, 1 - wide * A, 1 + wide / A, -2 * cos, 1 - wide / A);
    case 'lowshelf': return by(
      A * (A + 1 - (A - 1) * cos + shelf), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - shelf),
      A + 1 + (A - 1) * cos + shelf, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - shelf,
    );
    case 'highshelf': return by(
      A * (A + 1 + (A - 1) * cos + shelf), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - shelf),
      A + 1 - (A - 1) * cos + shelf, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - shelf,
    );
  }
}

/** Gain in dB of filters in a row, at one frequency. */
export function response(sections: readonly Section[], freq: number, sampleRate = 44100): number {
  const w = (2 * Math.PI * freq) / sampleRate;
  let db = 0;
  for (const s of sections) {
    const [b0, b1, b2, a1, a2] = biquad(s, sampleRate);
    const square = (c0: number, c1: number, c2: number) => (
      (c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w)) ** 2 + (c1 * Math.sin(w) + c2 * Math.sin(2 * w)) ** 2
    );
    db += 10 * Math.log10(Math.max(1e-12, square(b0, b1, b2)) / Math.max(1e-12, square(1, a1, a2)));
  }
  return db;
}

// --- Equalisers -----------------------------------------------------------------------------

/** A point on the curve that can be dragged. Keys that are missing don't move. */
export interface Handle {
  label: string;
  freq: number;
  /** Height on the curve in dB. */
  gain: number;
  freqKey?: string;
  gainKey?: string;
  qKey?: string;
  /** Switch that turns the point on. */
  onKey?: string;
  on: boolean;
}
export interface EqPicture { sections: Section[]; handles: Handle[]; range: number; level: number }

const interpolate = (table: readonly (readonly [number, number])[], x: number): number => {
  const i = table.findIndex(([at]) => at >= x);
  if (i === 0) return table[0]![1];
  if (i < 0) return table.at(-1)![1];
  const [x0, y0] = table[i - 1]!;
  const [x1, y1] = table[i]!;
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
};

// The seven-band slider effect's measured feel, as in src/effects/eq.ts; test/dock-effects.test.ts compares the two.
const HEIGHT = [[0, 0], [3, 2.6], [6, 4.5], [12, 10.5], [15, 18.3]] as const;
const WIDTH = [[3, 3.2], [6, 3], [12, 1.9], [15, 1.4]] as const;
const SLIDERS = [100, 200, 400, 800, 1600, 3200];

/** Types whose height the gain setting changes. */
export const hasGain = (type: string): boolean => ['peaking', 'lowshelf', 'highshelf'].includes(type);

/** What to draw for an equaliser, or null for effects without a curve. `p` must be complete; see `resolveParams`. */
export function eqPicture(id: string, p: Params): EqPicture | null {
  const n = (key: string) => Number(p[key]);
  const bell = (key: string) => ({ freqKey: `${key}Freq`, gainKey: `${key}Gain` });
  switch (id) {
    case 'graphic-eq-7': {
      const sections = SLIDERS.map((freq): Section => {
        const v = n(`gainAt${freq}Hz`);
        return {
          type: 'peaking', freq, gain: Math.sign(v) * interpolate(HEIGHT, Math.abs(v)),
          q: 1 / (2 * Math.sinh((Math.LN2 / 2) * interpolate(WIDTH, Math.abs(v)))),
        };
      });
      sections.push({ type: 'highshelf', freq: 1200, q: 1, gain: (n('gainAt6400Hz') * 8.6) / 12 });
      const handles = [...SLIDERS, 6400].map((freq): Handle => (
        { label: freq < 1000 ? `${freq} Hz` : `${freq / 1000} kHz`, freq, gain: n(`gainAt${freq}Hz`), gainKey: `gainAt${freq}Hz`, on: true }
      ));
      return { sections, handles, range: 18, level: n('level') };
    }
    case 'three-band-eq': return {
      sections: [
        { type: 'lowshelf', freq: n('lowFreq'), q: 1, gain: n('lowGain') }, { type: 'peaking', freq: n('midFreq'), q: n('midQ'), gain: n('midGain') },
        { type: 'highshelf', freq: n('highFreq'), q: 1, gain: n('highGain') },
      ],
      handles: [
        { label: 'Low', freq: n('lowFreq'), gain: n('lowGain'), ...bell('low'), on: true },
        { label: 'Mid', freq: n('midFreq'), gain: n('midGain'), ...bell('mid'), qKey: 'midQ', on: true },
        { label: 'High', freq: n('highFreq'), gain: n('highGain'), ...bell('high'), on: true },
      ],
      range: 30, level: 0,
    };
    case 'cuts-and-bell-eq': return {
      sections: [
        { type: 'highpass', freq: n('hpfFreq'), q: 1, gain: 0 }, { type: 'peaking', freq: n('peakFreq'), q: n('peakQ'), gain: n('peakGain') },
        { type: 'lowpass', freq: n('lpfFreq'), q: 1, gain: 0 },
      ],
      handles: [
        { label: 'Low Cut', freq: n('hpfFreq'), gain: 0, freqKey: 'hpfFreq', on: true },
        { label: 'Bell', freq: n('peakFreq'), gain: n('peakGain'), ...bell('peak'), qKey: 'peakQ', on: true },
        { label: 'High Cut', freq: n('lpfFreq'), gain: 0, freqKey: 'lpfFreq', on: true },
      ],
      range: 30, level: 0,
    };
    case 'filter': {
      const type = String(p.filterType) as BiquadFilterType;
      return {
        sections: [{ type, freq: n('frequency'), q: n('q'), gain: n('gain') }],
        handles: [{
          label: 'Filter', freq: n('frequency'), gain: hasGain(type) ? n('gain') : 0, freqKey: 'frequency',
          gainKey: hasGain(type) ? 'gain' : undefined, qKey: 'q', on: true,
        }],
        range: 40, level: 0,
      };
    }
    case 'parametric-eq': {
      const points = Array.from({ length: 8 }, (_, i) => {
        const key = `filter${i}`;
        const type = String(p[`${key}Type`]) as BiquadFilterType;
        return { key, type, on: p[`${key}Active`] === true, freq: n(`${key}Freq`), q: n(`${key}Bandwidth`), gain: n(`${key}Gain`) };
      });
      return {
        sections: points.filter((x) => x.on).map(({ type, freq, q, gain }) => ({ type, freq, q, gain })),
        handles: points.map((x, i) => ({
          label: `Point ${i + 1}`, freq: x.freq, gain: hasGain(x.type) ? x.gain : 0, freqKey: `${x.key}Freq`,
          gainKey: hasGain(x.type) ? `${x.key}Gain` : undefined, qKey: `${x.key}Bandwidth`, onKey: `${x.key}Active`, on: x.on,
        })),
        range: 24, level: 0,
      };
    }
    default: return null;
  }
}

const LOW = 20;
const HIGH = 20000;
/** 0..1 across the picture, low to high notes. */
export const freqToX = (freq: number): number => Math.log(freq / LOW) / Math.log(HIGH / LOW);
export const xToFreq = (x: number): number => LOW * (HIGH / LOW) ** x;

// --- Compressors ----------------------------------------------------------------------------

/** Steady output level for a steady input level, both in dBFS; null for effects without such a curve. */
export function levelCurve(id: string, p: Params): ((level: number) => number) | null {
  const n = (key: string) => Number(p[key]);
  // The formulas of src/effects/dynamics.ts and `ol-squeeze`; test/dock-curves.test.ts compares the two.
  /** What is taken away from a level that is `over` dB above the threshold. */
  const less = (over: number, slope: number, knee: number) => (
    over * 2 >= knee ? slope * over : over * 2 > -knee ? (slope * (over + knee / 2) ** 2) / (2 * knee) : 0
  );
  /** These two listen to their own output, so what they take away has to be found: halve the range until it fits. */
  const gentle = (threshold: number, ratio: number, makeup: number) => (x: number) => {
    const t = Math.abs(threshold);
    let [low, high] = [0, 120];
    for (let i = 0; i < 20; i++) {
      const middle = (low + high) / 2;
      if (less(x - middle + 2.3 + 2 * t, 1 - 1 / ratio, 27) > middle) low = middle; else high = middle;
    }
    return x - low + 0.3 * t + makeup;
  };
  switch (id) {
    case 'compressor': {
      // The browser's compressor: the knee sits above the threshold, and part of the loss is made up automatically.
      const [thr, ratio, knee] = [n('threshold'), n('ratio'), n('knee')];
      const lose = 1 / ratio - 1;
      const curve = (x: number) => {
        if (x <= thr) return x;
        if (x < thr + knee) return x + (lose * (x - thr) ** 2) / (2 * knee);
        return x + lose * (x - thr - knee / 2);
      };
      const makeup = -0.6 * curve(0) + 20 * Math.log10(n('makeupGain'));
      return (x) => curve(x) + makeup;
    }
    case 'smooth-compressor': return gentle(n('threshold'), n('ratio'), n('makeupGain'));
    case 'leveler': return gentle(n('threshold'), p.mode === 'limit' ? 10 : 4, n('makeupGain'));
    case 'peak-compressor': return (x) => x - less(x + 8 + n('gain'), 1 - 1 / Number(p.ratio), 0) + n('gain') + n('makeup') + 1.4;
    default: return null;
  }
}

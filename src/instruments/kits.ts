/** Drum kits. Every hit is synthesised once per sample rate, then played by the sample engine. */
import type { ParamValue } from '../model/types.ts';
import type { ParamDef } from '../effects/types.ts';
import type { InstrumentDef } from './types.ts';
import { clipOf, createSynth, type Clip } from './synth.ts';
import { knobs } from './presets.ts';

/** One ingredient of a hit. Times in seconds; `decay` is the time to fall 60 dB. */
interface Layer {
  src: 'sine' | 'tri' | 'noise' | 'metal' | 'modes';
  gain: number;
  decay: number;
  attack?: number;
  hold?: number;
  /** Pitch, where the pitch starts, and how fast it falls. For `metal` and `modes`, the lowest partial. */
  hz?: number;
  from?: number;
  sweep?: number;
  /** [ratio, level, relative decay] */
  modes?: [number, number, number][];
  hp?: number;
  lp?: number;
  bp?: number;
  q?: number;
  /** Extra starts before the main one, as in a hand clap or a shaker. */
  bursts?: number[];
}

interface Hit {
  layers: Layer[];
  peak: number;
  pan?: number;
  drive?: number;
}

interface Finish {
  drive?: number;
  /** Hold each value for this many samples, and round it to this many steps. */
  hold?: number;
  steps?: number;
  lp?: number;
}

const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  return (seed >>> 0) / 4294967296;
};

/** Two-pole low, high or band pass, in place. */
function filter(x: Float64Array, type: 'lp' | 'hp' | 'bp', hz: number, q: number, rate: number): void {
  const g = Math.tan(Math.PI * Math.min(hz / rate, 0.45)), k = 1 / q, a = 1 / (1 + g * (g + k));
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!, bp = a * s1 + g * a * (v - s2), lp = s2 + g * bp;
    s1 = 2 * bp - s1;
    s2 = 2 * lp - s2;
    x[i] = type === 'lp' ? lp : type === 'bp' ? bp * k : v - k * bp - lp;
  }
}

const METAL = [1, 1.483, 1.8, 2.546, 2.63, 3.897];

function source(l: Layer, x: Float64Array, rate: number, rnd: () => number): void {
  const n = x.length, hz = l.hz ?? 440;
  if (l.src === 'noise') {
    for (let i = 0; i < n; i++) x[i] = rnd() * 2 - 1;
  } else if (l.src === 'modes') {
    for (const [ratio, level, decay] of l.modes!) {
      const w = (2 * Math.PI * hz * ratio) / rate, k = Math.exp(-6.9 / (decay * l.decay * rate));
      if (w > 2.8) continue;
      const c = Math.cos(w) * k, s = Math.sin(w) * k;
      let a = level, b = 0;
      // Stops once it has died away, long before the numbers get slow to compute.
      for (let i = 0, end = Math.min(n, decay * l.decay * rate * 1.7); i < end; i++) {
        x[i]! += b;
        const t = c * a - s * b;
        b = s * a + c * b;
        a = t;
      }
    }
  } else if (l.src === 'metal') {
    // Six clashing square waves with softened edges.
    for (const ratio of METAL) {
      const d = (hz * ratio) / rate;
      let p = rnd();
      const edge = (t: number) => (t < d ? -((1 - t / d) ** 2) : t > 1 - d ? (1 - (1 - t) / d) ** 2 : 0);
      for (let i = 0; i < n; i++) {
        x[i]! += (p < 0.5 ? 1 : -1) + edge(p) - edge((p + 0.5) % 1);
        p = (p + d) % 1;
      }
    }
  } else {
    let p = 0;
    for (let i = 0; i < n; i++) {
      x[i] = l.src === 'sine' ? Math.sin(2 * Math.PI * p) : 1 - 4 * Math.abs(((p + 0.75) % 1) - 0.5);
      p = (p + (hz + ((l.from ?? hz) - hz) * Math.exp(-i / rate / (l.sweep ?? 0.03))) / rate) % 1;
    }
  }
}

export function renderHit(hit: Hit, finish: Finish, rate: number, seed: number): Float32Array {
  const rnd = random(seed);
  const seconds = (l: Layer) => (l.hold ?? 0) + (l.bursts?.at(-1) ?? 0) + l.decay * 1.1 + 0.005;
  const size = Math.ceil(rate * Math.max(...hit.layers.map(seconds)));
  const out = new Float64Array(size);
  for (const l of hit.layers) {
    const length = Math.ceil(rate * seconds(l));
    const x = new Float64Array(length);
    source(l, x, rate, rnd);
    if (l.hp) { filter(x, 'hp', l.hp, l.q ?? 0.7, rate); filter(x, 'hp', l.hp, 0.7, rate); }
    if (l.bp) filter(x, 'bp', l.bp, l.q ?? 1.5, rate);
    if (l.lp) filter(x, 'lp', l.lp, 0.7, rate);
    // Even out the sources, so that `gain` means the same for each of them.
    let sum = 0;
    const m = Math.min(length, Math.ceil(rate * 0.03));
    for (let i = 0; i < m; i++) sum += x[i]! ** 2;
    const level = l.gain / (Math.sqrt(sum / m) * 1.414 + 1e-9);
    const attack = Math.max(l.attack ?? 0, 0.0003), hold = l.hold ?? 0;
    const starts = [...(l.bursts ?? []), 0].sort((a, b) => a - b), last = starts.at(-1)!;
    let from = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      while (starts.length > 1 && t >= starts[1]!) { starts.shift(); from = starts[0]!; }
      const u = t - from;
      // Bursts are short; only the last start rings for the full decay. Resonances carry their own.
      const fall = l.src === 'modes' ? 1 : Math.exp((-6.9 * Math.max(0, u - hold)) / (from < last ? 0.03 : l.decay));
      out[i]! += x[i]! * level * Math.min(1, u / attack) * fall;
    }
  }
  const drive = 1 + (hit.drive ?? 0) * 6 + (finish.drive ?? 0) * 6;
  const peakOf = () => out.reduce((a, v) => Math.max(a, Math.abs(v)), 1e-9);
  let peak = peakOf();
  if (drive > 1) for (let i = 0; i < size; i++) out[i] = Math.tanh((out[i]! / peak) * drive);
  if (finish.steps) {
    const { hold = 1, steps } = finish;
    for (let i = 0; i < size; i++) out[i] = i % hold ? out[i - 1]! : Math.round((out[i]! * steps) / (drive > 1 ? 1 : peak)) / steps;
  }
  if (finish.lp) filter(out, 'lp', finish.lp, 0.7, rate);
  peak = peakOf();
  const tail = Math.ceil(rate * 0.004);
  return Float32Array.from(out, (v, i) => (v / peak) * hit.peak * Math.min(1, (size - 1 - i) / tail));
}

// --- Ingredients ---------------------------------------------------------------------------------

/** Partials spread like those of a cymbal: dense, inharmonic, high ones dying first. */
const cymbal = (seed: number, count = 70, top = 34): [number, number, number][] => {
  const rnd = random(seed);
  return Array.from({ length: count }, (_, i) => {
    const r = top ** ((i + rnd()) / count);
    return [r, (0.4 + rnd()) * (0.35 + Math.min(1, r / 8)), (0.5 + 0.7 * rnd()) / (1 + r / 22)];
  });
};
const drumhead: [number, number, number][] = [[1, 1, 1], [1.59, 0.5, 0.5], [2.14, 0.3, 0.35], [2.3, 0.22, 0.3], [2.65, 0.15, 0.25], [2.92, 0.12, 0.2]];

const noise = (gain: number, decay: number, rest: Partial<Layer> = {}): Layer => ({ src: 'noise', gain, decay, ...rest });
const tone = (hz: number, from: number, sweep: number, gain: number, decay: number, rest: Partial<Layer> = {}): Layer =>
  ({ src: 'sine', hz, from, sweep, gain, decay, ...rest });
const modes = (hz: number, gain: number, decay: number, list = drumhead, rest: Partial<Layer> = {}): Layer =>
  ({ src: 'modes', hz, gain, decay, modes: list, ...rest });

/** Machine kick: a falling sine and a click. */
const kick = (hz: number, from: number, sweep: number, decay: number, click: number, drive = 0, hold = 0): Hit => ({
  peak: 0.9, drive,
  layers: [tone(hz, from, sweep, 1, decay, { hold }), noise(click, 0.012, { lp: 5000 })],
});
/** Skin and beater, as a microphone hears it. */
const skinKick = (hz: number, decay: number, beater: number): Hit => ({
  peak: 0.9,
  layers: [tone(hz, hz * 2.4, 0.018, 1, decay), modes(hz * 1.7, 0.25, decay * 0.4), noise(beater, 0.02, { bp: 3200, q: 0.8 }), noise(0.12, 0.12, { lp: 500 })],
});
const snare = (hz: number, body: number, bodyDecay: number, wires: number, decay: number, bright: number): Hit => ({
  peak: 0.75,
  layers: [tone(hz, hz * 1.5, 0.012, body, bodyDecay), tone(hz * 1.78, hz * 2.2, 0.01, body * 0.5, bodyDecay * 0.7), noise(wires, decay, { hp: bright }), noise(wires * 0.6, decay * 0.45, { bp: bright * 0.6, q: 0.7 })],
});
const skinSnare = (hz: number, ring: number, wires: number, decay: number): Hit => ({
  peak: 0.75,
  layers: [modes(hz, 0.8, ring), noise(wires, decay, { hp: 1800, lp: 11000 }), noise(wires * 0.7, decay * 0.5, { bp: 1100, q: 0.6 }), noise(0.5, 0.008, { hp: 2500 })],
});
const machineHat = (hz: number, hp: number, decay: number, air = 0.4): Hit => ({
  peak: 0.34, pan: 0.2,
  layers: [{ src: 'metal', hz, gain: 1, decay, hp }, noise(air, decay * 0.8, { hp })],
});
const skinHat = (decay: number, seed: number): Hit => ({
  peak: 0.34, pan: 0.25,
  layers: [modes(900, 0.6, decay * 1.3, cymbal(seed, 60, 14), { hp: 5000 }), noise(1, decay, { hp: 7000, hold: 0.015 }), noise(0.5, 0.012, { bp: 4500 })],
});
const hats = (make: (decay: number) => Hit, open: number, closed = 0.07): Record<number, Hit> =>
  ({ 42: make(closed), 44: { ...make(closed * 0.7), peak: 0.24 }, 46: make(open) });
const machineToms = (hz: number, decay: number, drive = 0): Record<number, Hit> => Object.fromEntries(
  [[41, 1, -0.35], [45, 1.4, 0], [48, 1.9, 0.35]].map(([pitch, r, pan]) => [pitch, { peak: 0.75, pan, drive, layers: [tone(hz * r!, hz * r! * 1.7, 0.04, 1, decay / r! ** 0.4), noise(0.12, 0.03, { lp: 3000 })] }]),
);
const skinToms = (hz: number, decay: number): Record<number, Hit> => Object.fromEntries(
  [[41, 1, -0.4], [45, 1.35, 0], [48, 1.8, 0.4]].map(([pitch, r, pan]) => [pitch, { peak: 0.75, pan, layers: [tone(hz * r!, hz * r! * 1.25, 0.05, 1, decay / r! ** 0.4), modes(hz * r!, 0.45, decay * 0.5), noise(0.3, 0.02, { bp: 2200, q: 0.7 })] }]),
);
const clap = (hz: number, decay: number): Hit => ({ peak: 0.6, layers: [noise(1, decay, { bp: hz, q: 1.1, bursts: [0.01, 0.021, 0.031] }), noise(0.35, decay * 0.7, { hp: hz * 2, bursts: [0.01, 0.021, 0.031] })] });
const rim = (hz: number, decay = 0.05): Hit => ({ peak: 0.5, layers: [modes(hz, 1, decay, [[1, 1, 1], [2.7, 0.7, 0.6], [4.6, 0.3, 0.4]]), noise(0.4, 0.006, { hp: 2000 })] });
const crash = (seed: number, decay: number, hz = 330): Hit => ({ peak: 0.5, pan: -0.3, layers: [modes(hz, 0.9, decay, cymbal(seed), { hp: 500 }), noise(0.7, decay * 0.5, { hp: 4500 }), noise(0.5, 0.08, { bp: 3000, q: 0.5 })] });
const ride = (seed: number, decay: number): Hit => ({ peak: 0.36, pan: 0.35, layers: [modes(420, 0.6, decay, cymbal(seed, 60, 26), { hp: 700 }), modes(2900, 0.5, decay * 0.4, [[1, 1, 1], [1.51, 0.6, 0.7], [2.17, 0.4, 0.5]]), noise(0.25, 0.03, { hp: 5000 })] });
const machineCymbal = (hz: number, decay: number, peak: number, pan: number): Hit => ({ peak, pan, layers: [{ src: 'metal', hz, gain: 0.8, decay, hp: 4000 }, noise(0.8, decay * 0.7, { hp: 5500 })] });
const cowbell = (hz = 545, decay = 0.35): Hit => ({ peak: 0.45, pan: -0.2, layers: [{ src: 'metal', hz, gain: 1, decay, bp: hz * 1.6, q: 2 }, modes(hz, 0.8, decay, [[1, 1, 1], [1.48, 0.9, 1], [2.9, 0.25, 0.4]])] });
const shaker = (hz = 6500, decay = 0.07, attack = 0.02): Hit => ({ peak: 0.28, pan: -0.35, layers: [noise(1, decay, { bp: hz, q: 1, attack, hold: attack })] });
const tambourine = (decay = 0.2): Hit => ({ peak: 0.34, pan: 0.3, layers: [modes(4200, 0.8, decay, cymbal(9, 24, 3)), noise(0.7, decay * 0.6, { hp: 6500, bursts: [0.018] })] });
const claves = (hz = 2450): Hit => ({ peak: 0.45, pan: 0.15, layers: [modes(hz, 1, 0.09, [[1, 1, 1], [2.8, 0.15, 0.4]])] });
const hand = (hz: number, decay: number, slap: number, pan: number): Hit => ({ peak: 0.6, pan, layers: [tone(hz, hz * 1.15, 0.02, 1, decay), modes(hz, 0.4, decay * 0.5), noise(slap, 0.025, { bp: 1900, q: 0.8 })] });
const agogo = (hz: number, pan: number): Hit => ({ peak: 0.4, pan, layers: [modes(hz, 1, 0.45, [[1, 1, 1], [2.61, 0.6, 0.6], [4.4, 0.35, 0.4], [6.3, 0.15, 0.3]])] });
const triangle = (decay: number): Hit => ({ peak: 0.28, pan: 0.45, layers: [modes(1650, 1, decay, [[1, 0.3, 1], [2.42, 0.8, 0.9], [3.66, 0.7, 0.8], [5.1, 0.6, 0.6], [6.9, 0.4, 0.5]])] });

const names: Record<number, string> = {
  36: 'Kick', 37: 'Rim', 38: 'Snare', 39: 'Clap', 41: 'Low Tom', 42: 'Closed Hat', 44: 'Pedal Hat', 45: 'Mid Tom', 46: 'Open Hat',
  48: 'High Tom', 49: 'Crash', 51: 'Ride', 54: 'Tambourine', 56: 'Cowbell', 70: 'Shaker', 75: 'Claves',
};

interface Kit {
  id: string;
  name: string;
  hits: Record<number, Hit>;
  finish?: Finish;
  names?: Record<number, string>;
}

const small = { 54: tambourine(), 56: cowbell(), 70: shaker(), 75: claves() };

const list: Kit[] = [
  { id: 'studio-kit', name: 'Studio Kit', hits: { ...small, 36: skinKick(58, 0.38, 0.35), 37: rim(1700), 38: skinSnare(190, 0.22, 0.8, 0.24), 39: clap(1300, 0.18), ...hats((d) => skinHat(d, 3), 0.7, 0.15), ...skinToms(88, 0.6), 49: crash(5, 2.6), 51: ride(6, 2.4) } },
  { id: 'rock-kit', name: 'Rock Kit', finish: { drive: 0.2 }, hits: { ...small, 36: skinKick(52, 0.45, 0.7), 37: rim(1500), 38: skinSnare(165, 0.3, 1.1, 0.36), 39: clap(1200, 0.22), ...hats((d) => skinHat(d, 13), 0.9, 0.09), ...skinToms(74, 0.8), 49: crash(15, 3), 51: ride(16, 2.6) } },
  { id: 'boom-kit', name: 'Boom Kit', hits: { ...small, 36: kick(48, 110, 0.03, 1.4, 0.15), 37: rim(1750, 0.03), 38: snare(180, 0.9, 0.16, 0.6, 0.2, 2600), 39: clap(1050, 0.24), ...hats((d) => machineHat(310, 7500, d, 0.1), 0.75, 0.08), ...machineToms(82, 0.7), 49: machineCymbal(330, 1.8, 0.4, -0.3), 51: machineCymbal(420, 1.1, 0.28, 0.35), 56: { ...cowbell(540, 0.5), pan: 0 } } },
  { id: 'club-kit', name: 'Club Kit', hits: { ...small, 36: kick(51, 260, 0.022, 0.55, 0.4, 0.15, 0.03), 37: rim(1900, 0.035), 38: snare(195, 0.8, 0.13, 0.9, 0.24, 1900), 39: clap(1250, 0.26), ...hats((d) => machineHat(430, 8000, d, 0.9), 0.55), ...machineToms(95, 0.55, 0.1), 49: machineCymbal(390, 1.9, 0.45, -0.3), 51: machineCymbal(520, 1.3, 0.3, 0.35) } },
  { id: 'trap-kit', name: 'Trap Kit', hits: { ...small, 36: kick(44, 190, 0.028, 0.95, 0.5, 0.45), 37: rim(2100, 0.04), 38: snare(215, 0.7, 0.1, 1.1, 0.19, 3200), 39: clap(1600, 0.2), ...hats((d) => machineHat(480, 9000, d, 0.6), 0.5, 0.045), ...machineToms(70, 0.8, 0.3), 49: machineCymbal(450, 2.2, 0.42, -0.3), 51: machineCymbal(600, 1, 0.26, 0.35), 70: shaker(8500, 0.05, 0.012) } },
  { id: 'dusty-kit', name: 'Dusty Kit', finish: { drive: 0.25, hold: 2, steps: 90, lp: 7500 }, hits: { ...small, 36: skinKick(57, 1, 0.1), 37: rim(1300, 0.06), 38: skinSnare(205, 0.18, 0.7, 0.28), 39: clap(1000, 0.16), ...hats((d) => skinHat(d, 23), 0.45, 0.08), ...skinToms(84, 1.2), 49: crash(25, 1.6), 51: ride(26, 1.5) } },
  { id: 'warehouse-kit', name: 'Warehouse Kit', finish: { drive: 0.3 }, hits: { ...small, 36: kick(47, 340, 0.016, 0.5, 0.5, 0.7, 0.05), 37: rim(1400, 0.07), 38: snare(170, 0.6, 0.1, 1, 0.16, 2400), 39: clap(1450, 0.3), ...hats((d) => machineHat(520, 7000, d, 0.7), 0.4, 0.05), ...machineToms(65, 0.45, 0.5), 49: machineCymbal(300, 2.4, 0.42, -0.3), 51: machineCymbal(470, 0.9, 0.3, 0.35) } },
  { id: 'house-kit', name: 'House Kit', hits: { ...small, 36: kick(48, 160, 0.02, 0.8, 0.15, 0.6, 0.12), 37: rim(1650, 0.045), 38: snare(205, 0.6, 0.11, 0.85, 0.2, 2200), 39: clap(1150, 0.32), ...hats((d) => machineHat(400, 7200, d, 1.2), 0.42, 0.06), ...machineToms(105, 0.4), 49: machineCymbal(360, 1.7, 0.42, -0.3), 51: machineCymbal(500, 1.2, 0.3, 0.35), 70: shaker(7500, 0.06, 0.025) } },
  {
    id: 'percussion-kit', name: 'Percussion Kit',
    names: { 36: 'Box Drum Low', 38: 'Box Drum Slap', 42: 'Short Shaker', 46: 'Long Shaker', 54: 'Tambourine', 56: 'Cowbell', 60: 'High Bongo', 61: 'Low Bongo', 62: 'Muted Conga', 63: 'Open Conga', 64: 'Low Conga', 67: 'High Agogo', 68: 'Low Agogo', 75: 'Claves', 76: 'Woodblock', 81: 'Triangle' },
    hits: {
      36: { peak: 0.85, layers: [tone(72, 105, 0.02, 1, 0.3), modes(190, 0.3, 0.12), noise(0.2, 0.02, { lp: 2000 })] },
      38: { peak: 0.65, layers: [modes(330, 0.6, 0.09), noise(0.9, 0.09, { bp: 2600, q: 0.6 }), noise(0.4, 0.14, { hp: 4000 })] },
      42: shaker(6000, 0.05, 0.012), 46: shaker(5500, 0.22, 0.04), 54: tambourine(0.25), 56: cowbell(560, 0.3),
      60: hand(420, 0.16, 0.5, 0.25), 61: hand(310, 0.22, 0.4, 0.1), 62: hand(255, 0.07, 0.9, -0.1), 63: hand(240, 0.4, 0.35, -0.2), 64: hand(165, 0.5, 0.3, -0.35),
      67: agogo(920, 0.3), 68: agogo(660, 0.3), 75: claves(), 76: { peak: 0.5, pan: -0.25, layers: [modes(880, 1, 0.1, [[1, 1, 1], [2.45, 0.5, 0.5], [4.1, 0.2, 0.3]])] }, 81: triangle(2.4),
    },
  },
];

// --- Instruments ---------------------------------------------------------------------------------

/** Notes that mean nearly the same drum; a kit without one plays its neighbour. */
const similar = [[35, 36], [38, 40], [31, 37], [41, 43], [45, 47], [48, 50], [49, 52, 55, 57], [51, 53, 59], [58, 69, 70, 82], [42, 70, 82], [75, 76, 77]];

function nearestPad(pitch: number, has: (p: number) => boolean): number | null {
  if (has(pitch)) return pitch;
  const group = similar.find((g) => g.includes(pitch) && g.some(has));
  if (group) return group.find(has)!;
  for (let d = 1; d < 128; d++) for (const p of [pitch - d, pitch + d]) if (has(p)) return p;
  return null;
}

const defs: ParamDef[] = [
  { type: 'number', key: 'tune', label: 'Tune', min: -12, max: 12, default: 0, unit: 'st' },
  { type: 'number', key: 'length', label: 'Length', min: 0, max: 1, default: 1, unit: '' },
  { type: 'number', key: 'tone', label: 'Tone', min: 500, max: 20000, default: 20000, unit: 'Hz', curve: 'log' },
  { ...knobs.drive!, default: 0 },
  { ...knobs.width!, default: 1 },
];
const preset = { kind: 'sample', gain: 0.85, mode: 0, tune: 0, length: 1, tone: 20000, veltone: true, drive: 0, drivebus: 80, width: 1, release: 0.05 };

const rendered = new Map<string, Clip>();

function clip(kit: Kit, pitch: number, rate: number): Clip {
  const key = `${kit.id}/${pitch}@${rate}`;
  let made = rendered.get(key);
  if (!made) {
    made = { rate, channels: [renderHit(kit.hits[pitch]!, kit.finish ?? {}, rate, pitch * 7919)] };
    rendered.set(key, made);
  }
  return made;
}

// --- Another sound for one drum --------------------------------------------------------------

/** `sound.36` = 'boom-kit/36' plays that kit's kick on note 36, whatever the track's own kit is. */
export const SOUND = 'sound.';

/** The drum such a setting names, or null when we don't have it: then the kit's own is heard. */
export function drumSound(value: ParamValue | undefined): { kit: Kit; pitch: number; name: string } | null {
  const [id, note] = String(value).split('/');
  const kit = list.find((k) => k.id === id), pitch = Number(note);
  return kit?.hits[pitch] ? { kit, pitch, name: (kit.names ?? names)[pitch]! } : null;
}

const families = [[41, 45, 48, 60, 61, 62, 63, 64], [36, 41], [38, 37, 39], [54, 70, 75, 56, 76, 67, 68, 81], [42, 44, 46, 70], [49, 51]];

/** What can take a drum's place: first the same drum of the other kits, then related ones. A sound that kits share is listed once. */
export function soundsFor(kitId: string, pitch: number): { drum: string; sounds: { value: string; label: string }[] }[] {
  const own = list.find((k) => k.id === kitId);
  const same = nearestPad(pitch, (p) => list.some((k) => k.hits[p]))!;
  const seen = new Set<Hit>(own?.finish || !own?.hits[same] ? [] : [own.hits[same]]);
  return [same, ...(families.find((f) => f.includes(same)) ?? []).filter((p) => p !== same)].map((p) => {
    const drum = names[p] ?? list.find((k) => k.names?.[p])!.names![p]!;
    const sounds = list.flatMap((kit) => {
      const hit = kit.hits[p];
      if (!hit || (p === same && kit === own) || (!kit.finish && seen.has(hit))) return [];
      if (!kit.finish) seen.add(hit);
      const name = (kit.names ?? names)[p]!;
      return [{ value: `${kit.id}/${p}`, label: name === drum ? kit.name : `${kit.name}: ${name}` }];
    });
    return { drum, sounds };
  }).filter((group) => group.sounds.length);
}

const NOTES = Array.from({ length: 128 }, (_, pitch) => pitch);

export const kits: InstrumentDef[] = list.map((kit) => ({
  id: kit.id,
  name: kit.name,
  category: 'drums',
  params: defs,
  pads: Object.keys(kit.hits).map(Number).map((pitch) => ({ pitch, name: (kit.names ?? names)[pitch]! })),
  /** `pads` are drums the user has given a sound from a file. */
  create(ctx, params, { pads, getAudio }) {
    const own = Object.fromEntries(Object.keys(kit.hits).map((pitch) => [pitch, clip(kit, Number(pitch), ctx.sampleRate)]));
    const chosen = (value: ParamValue | undefined): Clip | null => {
      const sound = drumSound(value);
      return sound && clip(sound.kit, sound.pitch, ctx.sampleRate);
    };
    const swapped = new Map(Object.entries(params).flatMap(([key, value]) => {
      const sound = key.startsWith(SOUND) && chosen(value);
      return sound ? [[Number(key.slice(SOUND.length)), sound] as const] : [];
    }));
    const files = pads.flatMap((p) => { const buffer = getAudio(p.assetId); return buffer ? [[p.assetId, clipOf(buffer)] as const] : []; });
    const synth = createSynth(ctx, {
      preset,
      defs,
      params,
      audio: { ...own, ...Object.fromEntries(swapped), ...Object.fromEntries(files) },
      // Every note has a place, also those the kit has no drum for, because they can be given a sound too.
      // A new sound stays where the drum was, left or right, and hats go on cutting each other off.
      pads: NOTES.map((pitch) => ({
        pitch, name: '', assetId: pads.find((p) => p.pitch === pitch)?.assetId ?? String(pitch), gain: 1, pan: kit.hits[pitch]?.pan ?? 0, tune: 0, offset: 0, length: 0,
        chokeGroup: pitch === 42 || pitch === 44 || pitch === 46 ? 1 : 0, oneShot: true,
      })),
      map: (pitch) => (swapped.has(pitch) || pads.some((p) => p.pitch === pitch) ? pitch : nearestPad(pitch, (p) => p in kit.hits)),
      oneShot: () => true,
    });
    return {
      ...synth,
      set(key, value) {
        if (!key.startsWith(SOUND)) { synth.set(key, value); return; }
        const pitch = Number(key.slice(SOUND.length)), sound = chosen(value);
        if (sound) swapped.set(pitch, sound); else swapped.delete(pitch);
        const now = sound ?? own[pitch];
        if (now) (synth.output as AudioWorkletNode).port.postMessage({ audio: { [pitch]: now } });
      },
    };
  },
}));

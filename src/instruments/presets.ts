/** The melodic sounds: settings for the engines in synth-worklet.ts, and which of them are knobs. */
import type { NumberParam, ParamDef } from '../effects/types.ts';
import type { InstrumentCategory } from './types.ts';

/** A list draws a wave of its own: the level of each harmonic. */
type Wave = 'saw' | 'pulse' | 'tri' | 'sine' | number[];
type Kind = 'sub' | 'fm' | 'modal' | 'pluck';

export interface Preset {
  id: string;
  name: string;
  category: InstrumentCategory;
  /** More words to find it by. */
  words?: string;
  kind: Kind;
  /** Keys of `knobs` below; each one starts at the preset's own value. Those that every instrument has are added in `defsOf`. */
  macros: string;
  /** Output level. Measured, so that every instrument is equally loud; SOUND_TABLE=<id pattern> makes test/instruments.test.ts print it. */
  gain: number;
  release: number;
  attack?: number;
  /** Seconds to fall 60 dB. */
  decay?: number;
  sustain?: number;
  bright?: number;
  width?: number;
  glide?: number;
  drive?: number;
  /** Drive the sum of all notes, as an amplifier does; the number is how hard. */
  drivebus?: number;
  /** Speaker low-pass after the drive, Hz. */
  cab?: number;
  vibrato?: number;
  vibrate?: number;
  /** Seconds before vibrato sets in. */
  vibdelay?: number;
  /** Pitch drop at the start: semitones and seconds. */
  sweep?: number;
  sweeptime?: number;
  knock?: number;
  knockhz?: number;
  knocktime?: number;
  chorus?: number;
  chorusrate?: number;
  chorusdepth?: number;
  trem?: number;
  tremrate?: number;
  trempan?: boolean;
  /** Fixed resonances [Hz, Q, gain], how much of them, and how much direct sound. */
  body?: [number, number, number][];
  resonance?: number;
  dry?: number;
  /** Takes away what is below, Hz. */
  lowcut?: number;
  /** Everything above is softened, Hz. */
  tone?: number;
  /** Width for sounds that are the same on both sides. */
  widen?: number;
  /** Pitch that goes up and down by this many semitones, so many times a second. */
  siren?: number;
  sirenrate?: number;
  /** One voice at a time. */
  mono?: boolean;
  /** A pattern each note plays by itself: [semitones, level] for each step, steps in a beat, and how much of a step sounds. */
  arp?: [number, number][];
  arprate?: number;
  arpgate?: number;
  /** How fast a step dies away: 0 stays, 1 falls evenly, more falls sooner. */
  arpfall?: number;
  /** More voices for the same note: these settings instead of the preset's own. `blend` is how much of them. */
  layers?: (Partial<Preset> & { semis?: number; level?: number })[];
  blend?: number;

  // Subtractive. Oscillators are [wave, semitones, level, pulse width].
  oscs?: [Wave, number, number, number?][];
  unison?: number;
  detune?: number;
  pwm?: number;
  noise?: number;
  noisetrack?: number;
  noiseq?: number;
  chiff?: number;
  cutoff?: number;
  res?: number;
  poles?: 2 | 4;
  track?: number;
  /** Octaves the filter opens per unit of velocity. */
  velf?: number;
  envamt?: number;
  fattack?: number;
  fdecay?: number;
  fsustain?: number;
  wah?: number;
  wahrate?: number;

  // FM. Operators are [ratio, level or index, decay, sustain, target (-1 = heard), velocity], modulators first.
  ops?: [number, number, number, number, number, number][];

  // Modal. Partials are [ratio, level, relative decay]; without them it is a hammered string.
  modes?: [number, number, number][];
  sustained?: boolean;
  velb?: number;
  keydecay?: number;
  /** Cents between the paired strings or bars. */
  twin?: number;
  inharm?: number;
  strike?: number;
  tilt?: number;
  damp?: number;

  // Plucked string (also uses `damp`): pluck point, pickup point, hardness in Hz, noise.
  pick?: number;
  pickup?: number;
  hard?: number;
  grit?: number;
}

const knob = (key: string, label: string, min: number, max: number, unit = '', curve?: 'log'): Omit<NumberParam, 'default'> =>
  ({ type: 'number', key, label, min, max, unit, ...(curve && { curve }) });

export const knobs = Object.fromEntries([
  knob('cutoff', 'Cutoff', 60, 18000, 'Hz', 'log'),
  knob('res', 'Resonance', 0, 1),
  knob('envamt', 'Filter envelope', 0, 7, 'oct'),
  knob('fdecay', 'Filter decay', 0.03, 6, 's', 'log'),
  knob('bright', 'Brightness', 0, 1),
  knob('attack', 'Attack', 0.001, 4, 's', 'log'),
  knob('decay', 'Decay', 0.05, 40, 's', 'log'),
  knob('sustain', 'Sustain', 0, 1),
  knob('release', 'Release', 0.02, 8, 's', 'log'),
  knob('detune', 'Detune', 0, 60, 'cents'),
  knob('width', 'Stereo width', 0, 1),
  knob('glide', 'Glide', 0, 0.5, 's'),
  knob('drive', 'Drive', 0, 1),
  knob('vibrato', 'Vibrato', 0, 100, 'cents'),
  knob('chorus', 'Chorus', 0, 1),
  knob('trem', 'Tremolo', 0, 1),
  knob('tremrate', 'Tremolo speed', 0.3, 10, 'Hz', 'log'),
  knob('noise', 'Breath', 0, 1),
  knob('knock', 'Attack noise', 0, 1),
  knob('sweep', 'Punch', 0, 36, 'st'),
  knob('resonance', 'Body', 0, 2),
  knob('pick', 'Pluck position', 0.04, 0.5),
  knob('grit', 'Pluck noise', 0, 1),
  knob('wah', 'Movement', 0, 3, 'oct'),
  knob('pwm', 'Pulse movement', 0, 1),
  knob('wahrate', 'Movement speed', 0.05, 12, 'Hz', 'log'),
  knob('blend', 'Second layer', 0, 1.5),
  knob('arprate', 'Steps in a beat', 0, 8),
  knob('arpgate', 'Step length', 0.1, 0.98),
  knob('siren', 'Pitch swing', 0, 12, 'st'),
  knob('sirenrate', 'Swing speed', 0.1, 12, 'Hz', 'log'),
  knob('tone', 'Tone', 200, 20000, 'Hz', 'log'),
  knob('widen', 'Stereo width', 0, 1),
  knob('octave', 'Octave', -2, 2),
].map((k) => [k.key, k]));

const ALONE: InstrumentCategory[] = ['bass', 'synth', 'brass', 'wind', 'chip'];

/**
 * The knobs of an instrument: first its own, then those every instrument has, as far as they aren't among them.
 * Until they are turned, the added ones leave the sound as it is.
 */
export function defsOf(preset: Preset): { own: number; usual: Record<string, number | boolean>; defs: ParamDef[] } {
  const own = preset.macros.split(' '), has = (key: string) => own.includes(key);
  const alone = has('glide') || ALONE.includes(preset.category);
  const wide = preset.kind === 'sub' && (preset.unison ?? 1) > 1 && !!preset.width;
  const more = ['attack', 'release', ...(has('cutoff') ? [] : ['tone']), ...(alone ? ['glide'] : []), 'vibrato', ...(has('width') ? [] : [wide ? 'width' : 'widen']), 'octave'].filter((key) => !has(key));
  const usual: Record<string, number | boolean> = { attack: 0.001, glide: 0, vibrato: 0, widen: 0, octave: 0, tone: 20000, mono: false };
  for (const key of [...own, ...more, 'mono']) usual[key] = (preset[key as 'attack'] ?? usual[key]) || 0;
  const defs: ParamDef[] = [...own, ...more].map((key) => ({ ...knobs[key]!, default: usual[key] as number }));
  if (alone) defs.push({ type: 'switch', key: 'mono', label: 'One voice at a time', default: !!usual.mono });
  // Only for the added ones: a preset's own knob without a value here never had one, and songs were saved with it like that.
  return { own: own.length, usual: Object.fromEntries(defs.slice(own.length).map((d) => [d.key, usual[d.key]!])), defs };
}

/** Organ stops 16', 5 1/3', 8', 4', 2 2/3', 2', 1 3/5', 1 1/3', 1' at 0..8. */
export const drawbars = (...levels: number[]): [number, number, number][] =>
  levels.map((v, i) => [[0.5, 1.5, 1, 2, 3, 4, 5, 6, 8][i]!, v / 8, 0] as [number, number, number]).filter((m) => m[1] > 0);

export const wood: [number, number, number][] = [[95, 1.2, 0.5], [205, 2, 0.7], [410, 2, 0.35]];
export const violin: [number, number, number][] = [[280, 3, 0.7], [470, 3, 0.8], [1100, 2, 0.4], [2700, 1.5, 0.6]];

export const piano = { category: 'keys', kind: 'modal', inharm: 0.0004, strike: 0.12, tilt: 0.75, damp: 0.9, knockhz: 160, knocktime: 0.05, body: [[110, 1, 0.3], [240, 1.4, 0.3]], macros: 'bright decay release knock width resonance' } satisfies Partial<Preset>;
export const organ = { category: 'organ', kind: 'modal', sustained: true, attack: 0.005, bright: 0.5, velb: 0.9, macros: 'bright attack release chorus trem tremrate drive' } satisfies Partial<Preset>;
export const mallet = { category: 'mallet', kind: 'modal', macros: 'bright decay release knock trem tremrate width', knocktime: 0.02, trem: 0, tremrate: 5 } satisfies Partial<Preset>;
export const lead = { category: 'synth', kind: 'sub', macros: 'cutoff res attack release detune glide vibrato chorus', glide: 0, vibdelay: 0.25, vibrato: 0, chorus: 0, res: 0.1, detune: 0 } satisfies Partial<Preset>;
export const pad = { category: 'pad', kind: 'sub', macros: 'cutoff res attack release detune wah width chorus', res: 0.1, wah: 0, width: 0.9, chorus: 0.4 } satisfies Partial<Preset>;
export const pluckSynth = { category: 'pluck', kind: 'sub', macros: 'cutoff res envamt fdecay decay release detune chorus', sustain: 0, chorus: 0 } satisfies Partial<Preset>;
export const bass = { category: 'bass', kind: 'sub', macros: 'cutoff res envamt fdecay decay release glide drive', glide: 0, drive: 0 } satisfies Partial<Preset>;
export const bowed = { category: 'strings', kind: 'sub', macros: 'cutoff attack release detune vibrato width resonance', body: violin, dry: 0.7, resonance: 1 } satisfies Partial<Preset>;
export const horn = { category: 'brass', kind: 'sub', macros: 'cutoff envamt attack release detune vibrato noise chorus', chorus: 0, noise: 0.01 } satisfies Partial<Preset>;
export const wind = { category: 'wind', kind: 'sub', macros: 'cutoff attack release vibrato noise glide resonance', glide: 0, resonance: 1 } satisfies Partial<Preset>;
export const guitar = { category: 'guitar', kind: 'pluck', macros: 'bright decay release pick grit resonance chorus', chorus: 0, resonance: 1 } satisfies Partial<Preset>;
export const amped = { category: 'guitar', kind: 'pluck', macros: 'bright decay release pick drive chorus trem', chorus: 0, trem: 0, tremrate: 5, grit: 0.1 } satisfies Partial<Preset>;
export const stringBass = { category: 'bass', kind: 'pluck', macros: 'bright decay release pick grit glide drive', glide: 0, drive: 0, grit: 0.05 } satisfies Partial<Preset>;

export const presets: Preset[] = [
  // Pianos and electric pianos
  { ...piano, id: 'grand-piano', name: 'Grand Piano', gain: 0.233, bright: 0.5, decay: 14, release: 0.35, twin: 0.9, knock: 0.25, width: 0.35 },
  { ...piano, id: 'bright-piano', name: 'Bright Piano', gain: 0.225, bright: 0.78, decay: 11, release: 0.28, twin: 1.4, tilt: 0.6, knock: 0.3, width: 0.4 },
  { ...piano, id: 'upright-piano', name: 'Upright Piano', gain: 0.255, bright: 0.45, decay: 8, release: 0.3, twin: 3.2, inharm: 0.0008, damp: 1.4, knock: 0.45, width: 0.25, body: [[180, 1.5, 0.6], [420, 2, 0.5]] },
  { ...piano, id: 'felt-piano', name: 'Felt Piano', gain: 0.307, bright: 0.12, decay: 7, release: 0.45, twin: 1.5, damp: 2.2, knock: 0.7, knockhz: 120, width: 0.2 },
  { id: 'tine-piano', name: 'Tine Electric Piano', category: 'keys', kind: 'fm', gain: 0.129, macros: 'bright decay release drive chorus trem tremrate', bright: 0.5, decay: 1, release: 0.25, drive: 0.12, chorus: 0.15, trem: 0.3, tremrate: 4.5, trempan: true,
    ops: [[14, 0.15, 0.5, 0, 2, 1.3], [1, 1.1, 5, 0.6, 3, 0.5], [1, 0.45, 1.5, 0, -1, 0.3], [1, 0.8, 15, 0, -1, 0], [2, 0.65, 15, 0, -1, 0.3], [3, 0.25, 12, 0, -1, 0.5], [4, 0.05, 12, 0, -1, 0.5]] },
  { id: 'reed-piano', name: 'Reed Electric Piano', category: 'keys', kind: 'fm', gain: 0.118, macros: 'bright decay release drive chorus trem tremrate', bright: 0.5, decay: 1, release: 0.18, drive: 0.35, chorus: 0, trem: 0.35, tremrate: 5.8,
    ops: [[2, 0.85, 4, 0.3, 1, 1.2], [1, 0.8, 6, 0, -1, 0], [5, 0.3, 0.4, 0, 3, 1], [3, 0.12, 1.5, 0, -1, 1]] },
  { id: 'glass-piano', name: 'Glass Electric Piano', category: 'keys', kind: 'fm', gain: 0.189, macros: 'bright decay release drive chorus trem tremrate', bright: 0.5, decay: 1, release: 0.4, drive: 0, chorus: 0.55, trem: 0, tremrate: 4,
    ops: [[14, 0.6, 1.2, 0, 1, 1.2], [1.002, 0.5, 6, 0, -1, 0], [1, 1.1, 7, 0.1, 3, 1.2], [0.999, 0.6, 9, 0, -1, 0]] },
  { id: 'synth-keys', name: 'Synth Keys', category: 'keys', kind: 'sub', gain: 0.154, macros: 'cutoff res envamt fdecay attack release detune chorus', oscs: [['saw', 0, 0.6], ['pulse', 0.06, 0.5, 0.4]], unison: 2, detune: 6, width: 0.6, cutoff: 900, res: 0.2, envamt: 2, fdecay: 1.2, fsustain: 0.2, attack: 0.003, decay: 4, sustain: 0.4, release: 0.3, chorus: 0.4 },

  // Organs and plucked keyboards
  { ...organ, id: 'drawbar-organ', name: 'Drawbar Organ', gain: 0.0696, modes: [...drawbars(8, 6, 8, 5, 0, 3, 0, 0, 2), [3, 0.5, 0.5]], release: 0.05, chorus: 0.5, chorusrate: 6.2, chorusdepth: 0.35, trem: 0.2, tremrate: 6.2, trempan: true, drive: 0.1, drivebus: 20, knock: 0.05, knockhz: 3000, knocktime: 0.006 },
  { ...organ, id: 'rock-organ', name: 'Overdriven Organ', gain: 0.0485, modes: [...drawbars(8, 8, 8, 6, 5, 4, 2, 2, 5), [3, 0.4, 0.4]], release: 0.05, chorus: 0.6, chorusrate: 6.6, chorusdepth: 0.4, trem: 0.25, tremrate: 6.6, trempan: true, drive: 0.5, drivebus: 14, cab: 5500, knock: 0.08, knockhz: 3000, knocktime: 0.006 },
  { ...organ, id: 'pipe-organ', name: 'Church Organ', gain: 0.0885, modes: [[0.5, 0.5, 0], [1, 1, 0], [2.001, 0.8, 0], [2.998, 0.35, 0], [4.003, 0.5, 0], [5, 0.15, 0], [6.004, 0.25, 0], [8.006, 0.28, 0], [12.01, 0.1, 0], [16.02, 0.07, 0]], twin: 3, attack: 0.05, release: 0.6, width: 0.6, chorus: 0.2, chorusrate: 0.4, trem: 0, tremrate: 4, drive: 0, knock: 0.04, knockhz: 1200, knocktime: 0.05 },
  { ...organ, id: 'reed-organ', name: 'Pump Organ', gain: 0.0789, modes: Array.from({ length: 14 }, (_, i): [number, number, number] => [i + 1, [1, 0.7, 0.75, 0.4, 0.45, 0.3, 0.3][i] ?? 1.6 / (i + 1), 0]), twin: 5, attack: 0.07, release: 0.12, chorus: 0, trem: 0.08, tremrate: 3, drive: 0 },
  { id: 'funk-keys', name: 'Funk Keys', category: 'keys', kind: 'pluck', gain: 0.0951, macros: 'bright decay release pick drive chorus trem', bright: 0.62, decay: 3.5, release: 0.05, damp: 0.06, pick: 0.12, pickup: 0.17, hard: 7000, grit: 0.1, knock: 0.15, knockhz: 1500, knocktime: 0.01, drive: 0.15, drivebus: 20, chorus: 0, trem: 0, tremrate: 5 },
  { id: 'harpsichord', name: 'Harpsichord', category: 'keys', kind: 'pluck', gain: 0.0916, macros: 'bright decay release pick grit resonance chorus', bright: 0.7, decay: 4, release: 0.1, damp: 0.04, pick: 0.09, hard: 12000, grit: 0.15, knock: 0.12, knockhz: 2500, knocktime: 0.012, body: [[300, 1.5, 0.4], [900, 1.5, 0.3]], resonance: 1, chorus: 0.2, chorusdepth: 0.5 },

  // Bells and mallets
  { ...mallet, id: 'celesta', name: 'Celesta', gain: 0.158, modes: [[1, 1, 1], [2.02, 0.12, 0.6], [4.1, 0.35, 0.35], [8.3, 0.08, 0.15]], bright: 0.5, decay: 2.6, release: 0.5, knock: 0.2, knockhz: 1800, width: 0.4 },
  { ...mallet, id: 'music-box', name: 'Music Box', gain: 0.149, modes: [[1, 1, 1], [2.0, 0.25, 0.8], [5.3, 0.3, 0.3], [6.27, 0.35, 0.4], [11.2, 0.12, 0.15]], bright: 0.6, decay: 2.2, release: 0.9, knock: 0.35, knockhz: 4000, knocktime: 0.008, width: 0.5 },
  { ...mallet, id: 'glockenspiel', name: 'Glockenspiel', gain: 0.136, modes: [[1, 1, 1], [2.756, 0.45, 0.45], [5.404, 0.28, 0.25], [8.933, 0.14, 0.12]], bright: 0.55, decay: 3.2, release: 1.2, knock: 0.2, knockhz: 5000, knocktime: 0.006, width: 0.4 },
  { ...mallet, id: 'vibraphone', name: 'Vibraphone', gain: 0.201, modes: [[1, 1, 1], [4, 0.22, 0.3], [9.9, 0.07, 0.1]], twin: 0.6, bright: 0.45, decay: 6, release: 0.5, knock: 0.2, knockhz: 700, trem: 0.45, tremrate: 5, width: 0.3 },
  { ...mallet, id: 'marimba', name: 'Marimba', gain: 0.267, modes: [[1, 1, 1], [3.93, 0.3, 0.25], [9.2, 0.1, 0.1]], bright: 0.45, decay: 1.1, release: 0.4, knock: 0.5, knockhz: 500, width: 0.3, keydecay: 14 },
  { ...mallet, id: 'xylophone', name: 'Xylophone', gain: 0.31, modes: [[1, 1, 1], [3, 0.55, 0.4], [6.1, 0.3, 0.2], [10.5, 0.15, 0.1]], bright: 0.65, decay: 0.6, release: 0.25, knock: 0.6, knockhz: 1500, knocktime: 0.012, width: 0.3, keydecay: 14 },
  { ...mallet, id: 'kalimba', name: 'Thumb Piano', gain: 0.233, modes: [[1, 1, 1], [5.9, 0.16, 0.12], [2, 0.08, 0.7], [11, 0.06, 0.06]], bright: 0.45, decay: 1.8, release: 0.4, knock: 0.7, knockhz: 380, knocktime: 0.025, width: 0.2 },
  { ...mallet, id: 'tubular-bells', name: 'Tubular Bells', gain: 0.118, modes: [[0.5, 0.18, 1], [1, 1, 1], [1.505, 0.65, 0.75], [2.1, 0.5, 0.6], [2.8, 0.38, 0.45], [3.6, 0.25, 0.3], [4.5, 0.18, 0.2]], twin: 2.5, bright: 0.5, decay: 6, release: 2, knock: 0.2, knockhz: 1500, width: 0.6 },
  { ...mallet, id: 'steel-pan', name: 'Steel Pan', gain: 0.191, modes: [[1, 1, 1], [2.003, 0.75, 0.6], [3.01, 0.4, 0.4], [4.02, 0.25, 0.3], [5.2, 0.1, 0.2]], twin: 4, bright: 0.5, decay: 1.6, release: 0.5, knock: 0.3, knockhz: 900, width: 0.4 },
  { id: 'glass-bell', name: 'Glass Bell', category: 'mallet', kind: 'fm', gain: 0.203, macros: 'bright decay release drive chorus trem tremrate', bright: 0.5, decay: 1, release: 1.5, drive: 0, chorus: 0.4, trem: 0, tremrate: 3,
    ops: [[3.5, 1.3, 3, 0, 1, 1.2], [1, 0.8, 6, 0, -1, 0], [7.02, 0.6, 1, 0, 3, 1.2], [2.003, 0.3, 3, 0, -1, 0]] },

  // Leads
  { ...lead, id: 'saw-lead', name: 'Saw Lead', gain: 0.117, oscs: [['saw', 0, 1]], unison: 2, detune: 9, width: 0.4, cutoff: 4500, res: 0.15, envamt: 0.8, fdecay: 0.4, attack: 0.004, release: 0.18, vibrato: 12, chorus: 0.2 },
  { ...lead, id: 'stacked-lead', name: 'Stacked Saw Lead', gain: 0.0993, oscs: [['saw', 0, 1], ['saw', 12, 0.3]], unison: 7, detune: 22, width: 1, cutoff: 9000, attack: 0.004, release: 0.3 },
  { ...lead, id: 'square-lead', name: 'Square Lead', gain: 0.0865, oscs: [['pulse', 0, 0.8, 0.5]], cutoff: 3500, attack: 0.004, release: 0.12, vibrato: 14, chorus: 0.15 },
  { ...lead, id: 'chip-lead', name: 'Chip Lead', category: 'chip', gain: 0.096, oscs: [['pulse', 0, 0.8, 0.25]], cutoff: 14000, attack: 0.001, release: 0.04, vibrato: 0, velf: 3 },
  { ...lead, id: 'soft-lead', name: 'Soft Lead', gain: 0.104, oscs: [['tri', 0, 1], ['saw', 0, 0.2]], cutoff: 1200, velf: 3.5, attack: 0.015, release: 0.2, vibrato: 18, chorus: 0.25, glide: 0.04 },
  { ...lead, id: 'whistle-lead', name: 'Whistle Lead', gain: 0.0896, oscs: [['sine', 0, 1], ['tri', 12, 0.25]], cutoff: 800, velf: 4, track: 1, noise: 0.02, attack: 0.02, release: 0.12, vibrato: 25, glide: 0.06 },
  { ...lead, id: 'hollow-lead', name: 'Hollow Lead', gain: 0.0916, oscs: [['pulse', 0, 0.7, 0.35], ['pulse', 7.02, 0.2, 0.5]], unison: 2, detune: 7, width: 0.5, pwm: 0.8, cutoff: 2600, res: 0.35, envamt: 1.2, fdecay: 0.5, attack: 0.006, release: 0.25, chorus: 0.4 },

  // Plucks
  { ...pluckSynth, id: 'saw-pluck', name: 'Saw Pluck', gain: 0.28, oscs: [['saw', 0, 1]], unison: 3, detune: 10, width: 0.7, cutoff: 350, res: 0.2, envamt: 4.5, fdecay: 0.45, decay: 1.4, release: 0.3 },
  { ...pluckSynth, id: 'soft-pluck', name: 'Soft Pluck', gain: 0.348, oscs: [['tri', 0, 1], ['pulse', 12, 0.15, 0.5]], detune: 0, cutoff: 400, res: 0.1, envamt: 3, fdecay: 0.35, decay: 1.2, release: 0.35, chorus: 0.3 },
  { ...pluckSynth, id: 'square-pluck', name: 'Hollow Pluck', gain: 0.21, oscs: [['pulse', 0, 0.8, 0.5]], detune: 0, cutoff: 300, res: 0.4, envamt: 4, fdecay: 0.3, decay: 1, release: 0.2, chorus: 0.2 },
  { ...guitar, id: 'harp', name: 'Harp', category: 'pluck', gain: 0.0993, bright: 0.45, decay: 5, release: 0.9, damp: 0.1, pick: 0.42, hard: 2600, grit: 0.05, body: [[180, 1.5, 0.4], [420, 1.5, 0.4]] },
  { ...guitar, id: 'zither', name: 'Zither', category: 'world', gain: 0.085, bright: 0.9, decay: 5, release: 0.6, damp: 0.09, pick: 0.15, hard: 3000, grit: 0.25, sweep: 0.35, sweeptime: 0.05, body: [[350, 2, 0.8], [800, 2, 0.5]] },

  // Pads and voices
  { ...pad, id: 'warm-pad', name: 'Warm Pad', gain: 0.129, oscs: [['saw', 0, 1], ['tri', -12, 0.35]], unison: 4, detune: 12, cutoff: 750, attack: 0.35, release: 1.4, wah: 0.25, wahrate: 0.15 },
  { ...pad, id: 'bright-pad', name: 'Bright Pad', gain: 0.118, oscs: [['saw', 0, 1], ['saw', 12, 0.35]], unison: 5, detune: 16, cutoff: 4200, attack: 0.25, release: 1.6 },
  { ...pad, id: 'dark-pad', name: 'Dark Pad', gain: 0.102, oscs: [['pulse', 0, 0.7, 0.4], ['saw', -12, 0.4]], unison: 3, detune: 9, pwm: 0.6, cutoff: 380, res: 0.25, poles: 4, attack: 0.5, release: 2, wah: 0.4, wahrate: 0.1 },
  { ...pad, id: 'sweep-pad', name: 'Sweep Pad', gain: 0.0533, oscs: [['saw', 0, 1], ['pulse', 0.05, 0.5, 0.3]], unison: 4, detune: 14, pwm: 0.5, cutoff: 900, res: 0.5, attack: 0.3, release: 1.8, wah: 1.5, wahrate: 0.22 },
  { ...pad, id: 'glass-pad', name: 'Glass Pad', gain: 0.127, oscs: [['sine', 0, 0.8], ['tri', 12, 0.4], ['tri', 19.02, 0.2], ['tri', 24, 0.15]], unison: 3, detune: 8, cutoff: 1100, velf: 4.5, attack: 0.3, release: 2.2, chorus: 0.7 },
  { ...pad, id: 'air-pad', name: 'Air Pad', gain: 0.171, macros: 'cutoff res attack release detune noise width chorus', oscs: [['tri', 0, 0.7], ['saw', 12, 0.12]], unison: 4, detune: 14, noise: 0.35, noisetrack: 4, noiseq: 2.5, cutoff: 5000, attack: 0.45, release: 2 },
  { ...pad, id: 'choir', name: 'Choir Aahs', category: 'voice', gain: 0.333, macros: 'cutoff attack release detune vibrato noise width chorus', oscs: [['saw', 0, 1]], unison: 5, detune: 17, noise: 0.06, noisetrack: 3, cutoff: 2400, velf: 3.5, attack: 0.18, release: 0.7, vibrato: 14, vibrate: 5, body: [[750, 6, 1], [1150, 7, 0.6], [2850, 9, 0.35], [3700, 9, 0.18], [260, 1.5, 0.25]], dry: 0.03, chorus: 0.4 },
  { ...pad, id: 'choir-ooh', name: 'Choir Oohs', category: 'voice', gain: 0.173, macros: 'cutoff attack release detune vibrato noise width chorus', oscs: [['saw', 0, 1]], unison: 5, detune: 15, noise: 0.05, noisetrack: 2, cutoff: 1500, velf: 3.5, attack: 0.22, release: 0.8, vibrato: 12, vibrate: 4.8, body: [[340, 3, 1], [820, 7, 0.4], [2600, 9, 0.06]], dry: 0.05, chorus: 0.4 },

  // Basses
  { ...bass, id: 'sub-bass', name: 'Sub Bass', gain: 0.0679, macros: 'cutoff attack release glide drive vibrato', oscs: [['sine', 0, 1], ['tri', 0, 0.5]], cutoff: 450, velf: 4.5, attack: 0.006, release: 0.12, drive: 0.15, vibrato: 0 },
  { ...bass, id: 'boom-bass', name: 'Boom Bass', gain: 0.072, macros: 'cutoff sweep decay release glide drive knock', oscs: [['sine', 0, 1], ['saw', 0, 0.6]], cutoff: 4500, velf: 2, sweep: 14, sweeptime: 0.018, attack: 0.001, decay: 30, sustain: 0, release: 0.5, glide: 0.03, drive: 0.6, knock: 0.15, knockhz: 1200, knocktime: 0.015 },
  { ...bass, id: 'acid-bass', name: 'Squelch Bass', gain: 0.078, oscs: [['saw', 0, 1]], poles: 4, cutoff: 260, res: 0.75, envamt: 3.2, fdecay: 0.45, decay: 3, sustain: 0.4, release: 0.06, glide: 0.05, drive: 0.4, velf: 2.5 },
  { ...bass, id: 'detuned-bass', name: 'Detuned Bass', gain: 0.0798, macros: 'cutoff res detune wah attack release glide drive', oscs: [['saw', 0, 1], ['sine', -12, 0.35]], unison: 3, detune: 32, width: 0.7, poles: 4, cutoff: 1200, velf: 2, res: 0.2, wah: 0.3, wahrate: 0.3, attack: 0.005, release: 0.12, drive: 0.35 },
  { ...bass, id: 'synth-bass', name: 'Synth Bass', gain: 0.0737, oscs: [['saw', 0, 0.7], ['pulse', 0.05, 0.5, 0.5], ['sine', -12, 0.2]], poles: 2, cutoff: 1500, velf: 0.7, res: 0.35, envamt: 2.6, fdecay: 0.5, fsustain: 0.8, decay: 3, sustain: 0.3, release: 0.09, drive: 0.5, attack: 0.03 },
  { id: 'fm-bass', name: 'Metal Bass', category: 'bass', kind: 'fm', gain: 0.119, macros: 'bright decay release drive glide chorus', bright: 0.5, decay: 1, release: 0.08, drive: 0.25, glide: 0, chorus: 0, ops: [[3, 0.9, 0.35, 0, 1, 1.2], [1, 1.5, 1.2, 0.25, 2, 1.2], [1, 0.9, 4, 0.35, -1, 0]] },
  { ...stringBass, id: 'electric-bass', name: 'Finger Bass', gain: 0.0771, bright: 0.45, decay: 7, release: 0.09, damp: 0.16, pick: 0.2, pickup: 0.13, hard: 1300, knock: 0.15, knockhz: 300, knocktime: 0.02 },
  { ...stringBass, id: 'pick-bass', name: 'Pick Bass', gain: 0.0906, bright: 0.65, decay: 7, release: 0.07, damp: 0.09, pick: 0.09, pickup: 0.11, hard: 3500, grit: 0.12, drive: 0.12, knock: 0.2, knockhz: 1800, knocktime: 0.01 },
  { ...stringBass, id: 'upright-bass', name: 'Upright Bass', gain: 0.0754, macros: 'bright decay release pick grit glide resonance', bright: 0.4, decay: 3, release: 0.12, damp: 0.3, pick: 0.3, hard: 900, sweep: 0.25, sweeptime: 0.04, knock: 0.3, knockhz: 180, body: [[75, 1.2, 0.7], [160, 1.8, 0.7], [600, 2, 0.4]], resonance: 1 },

  // Strings
  { ...bowed, id: 'string-ensemble', name: 'String Ensemble', gain: 0.0855, oscs: [['saw', 0, 1]], unison: 6, detune: 15, width: 1, cutoff: 3200, attack: 0.12, release: 0.45, vibrato: 7, noise: 0.03, noisetrack: 4 },
  { ...bowed, id: 'warm-strings', name: 'Warm Strings', gain: 0.0949, oscs: [['saw', 0, 1], ['saw', -12, 0.25]], unison: 6, detune: 13, width: 0.9, cutoff: 1300, attack: 0.28, release: 0.8, vibrato: 8 },
  { ...bowed, id: 'synth-strings', name: 'Synth Strings', gain: 0.136, macros: 'cutoff attack release detune pwm width chorus', oscs: [['saw', 0, 0.8], ['pulse', 12, 0.3, 0.4]], unison: 4, detune: 11, pwm: 0.6, width: 0.8, cutoff: 3800, attack: 0.1, release: 0.6, chorus: 0.8, body: [], dry: 1 },
  { ...bowed, id: 'solo-strings', name: 'Solo Strings', gain: 0.114, macros: 'cutoff attack release vibrato noise glide resonance', oscs: [['saw', 0, 1]], cutoff: 3600, attack: 0.07, release: 0.18, vibrato: 22, vibdelay: 0.15, vibrate: 5.6, noise: 0.07, noisetrack: 5, chiff: 2, glide: 0.03, dry: 0.5 },
  { ...guitar, id: 'pizzicato', name: 'Pizzicato Strings', category: 'strings', gain: 0.15, bright: 0.22, decay: 2.2, release: 1, damp: 0.15, pick: 0.4, hard: 900, grit: 0.05, body: violin, chorus: 0.2 },

  // Brass and wind
  { ...horn, id: 'brass-section', name: 'Brass Section', gain: 0.113, oscs: [['saw', 0, 1]], unison: 4, detune: 10, width: 0.7, cutoff: 900, velf: 3.5, envamt: 1.8, fattack: 0.05, fdecay: 1, fsustain: 0.6, attack: 0.03, release: 0.14, vibrato: 6, vibdelay: 0.4, sweep: -0.4, sweeptime: 0.03, noise: 0.03 },
  { ...horn, id: 'synth-brass', name: 'Synth Brass', gain: 0.106, oscs: [['saw', 0, 0.8], ['saw', 0.08, 0.6]], unison: 2, detune: 9, width: 0.7, cutoff: 500, res: 0.2, envamt: 2.6, fattack: 0.06, fdecay: 1.2, fsustain: 0.4, attack: 0.02, release: 0.25, vibrato: 0, chorus: 0.4 },
  { ...horn, id: 'trumpet', name: 'Solo Trumpet', gain: 0.0982, macros: 'cutoff envamt attack release vibrato noise glide resonance', oscs: [['saw', 0, 1]], cutoff: 1500, velf: 3, envamt: 1.2, fattack: 0.04, fdecay: 0.5, fsustain: 0.6, attack: 0.02, release: 0.1, vibrato: 14, vibdelay: 0.35, sweep: -0.5, sweeptime: 0.02, noise: 0.03, glide: 0, body: [[1200, 2, 1], [2400, 2, 0.6]], resonance: 1 },
  { ...horn, id: 'soft-horn', name: 'Soft Horn', gain: 0.0656, macros: 'cutoff envamt attack release vibrato noise glide resonance', oscs: [['saw', 0, 0.7], ['tri', 0, 0.5]], cutoff: 600, velf: 2.5, envamt: 1, fattack: 0.08, fdecay: 0.8, fsustain: 0.6, attack: 0.05, release: 0.2, vibrato: 5, vibdelay: 0.4, noise: 0.02, glide: 0, body: [[340, 2, 0.8], [750, 2, 0.4]], resonance: 1 },
  { ...wind, id: 'flute', name: 'Flute', gain: 0.122, oscs: [['tri', 0, 0.8], ['sine', 12, 0.3], ['sine', 19.02, 0.08]], cutoff: 1100, velf: 3.5, track: 0.8, attack: 0.05, release: 0.12, vibrato: 14, vibdelay: 0.25, vibrate: 5, noise: 0.12, noisetrack: 2, noiseq: 1.5, chiff: 2.5, body: [[800, 1.2, 0.3]] },
  { ...wind, id: 'clarinet', name: 'Clarinet', gain: 0.096, oscs: [['pulse', 0, 0.7, 0.5]], cutoff: 1800, velf: 2.5, attack: 0.035, release: 0.09, vibrato: 5, vibdelay: 0.4, noise: 0.03, noisetrack: 3, chiff: 1, body: [[1500, 2, 0.4]] },
  { ...wind, id: 'reed-lead', name: 'Tenor Reed', gain: 0.0993, oscs: [['saw', 0, 0.8], ['pulse', 0, 0.3, 0.3]], cutoff: 2200, velf: 3, envamt: 0.8, fattack: 0.03, fdecay: 0.4, fsustain: 0.5, attack: 0.025, release: 0.1, vibrato: 18, vibdelay: 0.2, sweep: -0.8, sweeptime: 0.03, noise: 0.1, noisetrack: 4, chiff: 1.5, body: [[520, 2.5, 0.9], [1300, 3, 0.8], [2600, 3, 0.5]], dry: 0.6 },

  // Guitars
  { ...guitar, id: 'nylon-guitar', name: 'Nylon Guitar', gain: 0.1, bright: 0.45, decay: 3.5, release: 0.2, damp: 0.17, pick: 0.28, hard: 2200, grit: 0.08, knock: 0.15, knockhz: 220, body: wood },
  { ...guitar, id: 'steel-guitar', name: 'Steel Guitar', gain: 0.0807, bright: 0.6, decay: 6, release: 0.18, damp: 0.055, pick: 0.17, hard: 6500, grit: 0.22, knock: 0.15, knockhz: 1800, knocktime: 0.012, body: wood },
  { ...amped, id: 'clean-guitar', name: 'Clean Electric Guitar', gain: 0.0798, bright: 0.52, decay: 7, release: 0.12, damp: 0.08, pick: 0.2, pickup: 0.24, hard: 4500, drive: 0.12, drivebus: 20, cab: 5200, chorus: 0.25 },
  { ...amped, id: 'muted-guitar', name: 'Muted Guitar', gain: 0.222, bright: 0.42, decay: 0.7, release: 0.08, damp: 0.3, pick: 0.12, pickup: 0.2, hard: 3500, grit: 0.15, drive: 0.15, drivebus: 20, cab: 5000 },
  { ...amped, id: 'drive-guitar', name: 'Overdriven Guitar', gain: 0.0476, bright: 0.5, decay: 9, release: 0.12, damp: 0.09, pick: 0.15, pickup: 0.15, hard: 5000, drive: 0.5, drivebus: 22, cab: 5500 },
];


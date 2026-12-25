import { defineWorklet } from '../engine/worklet.ts';
import { audioParam, effect, glide, num, pick, type Graph } from './kit.ts';
import { AUTOPITCH_FRAMES, tuneFrames } from './processors.ts';
import type { ParamDef } from './types.ts';
import { noiseProcessor, noiseFrames } from './noise.ts';
import { harmonyProcessor, vocoderProcessor } from './voices.ts';

const keys = Object.fromEntries('C C# D D# E F F# G G# A A# B'.split(' ').map((name, i) => [i, name]));
const scales: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10],
  'harmonic-minor': [0, 2, 3, 5, 7, 8, 11], 'melodic-minor': [0, 2, 3, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], 'major-pentatonic': [0, 2, 4, 7, 9], 'minor-pentatonic': [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10], chromatic: Array.from({ length: 12 }, (_, i) => i),
};
const key = [
  pick('tonic', 'Key', keys),
  pick('scale', 'Scale', Object.fromEntries(Object.keys(scales).map((s) => [s, s[0]!.toUpperCase() + s.slice(1).replace('-', ' ')]))),
];
const mix = num('mix', 'Mix', 0, 1, 1);

// Names and worklet parameters stay in step. Choices travel as indices, scales as AutoPitch masks.
function processor(name: string, params: ParamDef[], code?: string, frames?: (rate: number) => number) {
  if (code) {
    const defaults = Object.fromEntries(params.map((p) => [p.key, p.type === 'number' ? p.default : 0]));
    defineWorklet(name, code.replace('DESCRIPTORS', JSON.stringify(defaults)));
  }
  return (g: Graph) => {
    const node = g.worklet(name);
    const on = Object.fromEntries(params.map((p) => [p.key, (at: number) => {
      const param = audioParam(node, p.key);
      if (p.type === 'number' && p.key !== 'bands' && !p.key.startsWith('interval')) return glide(param, g.n(p.key), at);
      const value = p.key === 'scale' ? scales[g.s(p.key)]!.reduce((mask, step) => mask | (1 << step), 0)
        : p.type === 'choice' ? p.options.findIndex((o) => o.value === g.s(p.key)) : Math.round(g.n(p.key));
      if (at < 0) param.value = value;
      else param.setValueAtTime(value, at);
    }]));
    return { input: node, output: node, on, latency: (frames?.(g.ctx.sampleRate) ?? 0) / g.ctx.sampleRate };
  };
}

const reduction = [
  num('amount', 'Amount', 0, 30, 12, 'dB'), num('sensitivity', 'Sensitivity', 0, 1, 0.5),
  num('release', 'Release', 15, 250, 55, 'ms', 'log'),
];
export const noiseRemoval = effect({
  id: 'noise-removal', name: 'Noise Removal', category: 'dynamics', bandlab: [],
  about: 'Learns steady hiss, hum and room noise from quiet moments and lowers them between and under notes.',
  params: reduction, build: processor('ol-noise', reduction, noiseProcessor, () => noiseFrames),
});

const tuning = [...key, num('strength', 'Strength', 0, 1, 1), mix];
export const vocalTune = effect({
  id: 'vocal-tune', name: 'Vocal Tune', category: 'pitch', bandlab: [],
  about: 'Pulls a solo voice to the closest note in the chosen scale.',
  params: tuning, build: processor('ol-autopitch', tuning, undefined, () => AUTOPITCH_FRAMES),
});

const voices = [
  ...key, num('dry', 'Original', 0, 1, 1),
  ...[2, -2, 4, -4].flatMap((interval, i) => {
    const n = i + 1;
    return [
      pick('mode' + n, 'Voice ' + n, { steps: 'Scale steps', fixed: 'Semitones' }),
      num('interval' + n, 'Interval ' + n, -12, 12, interval),
      num('level' + n, 'Level ' + n, 0, 1, i === 0 ? 0.45 : 0),
      num('pan' + n, 'Pan ' + n, -1, 1, [0, 0.5, -0.8, 0.8][i]!),
      num('spread' + n, 'Spread ' + n, 0, 1, 0.25),
    ];
  }),
];
export const vocalHarmonizer = effect({
  id: 'vocal-harmonizer', name: 'Harmonizer', category: 'pitch',
  // A kind of vocal tuning, not an effect: the tuned voice with a copy one octave lower under it. Three tracks agree on its level.
  // With the copy a little later and lower, all four tracks measured come closer than with one right on the voice.
  bandlab: ['modernRap'], bandlabDefaults: { modernRap: { mode1: 'fixed', interval1: -12, level1: 0.9, spread1: 1 } },
  about: 'Stacks four voices around a solo line. Two scale steps make a third, and spread offsets timing and tuning.',
  params: voices, build: processor('ol-harmony', voices, harmonyProcessor, tuneFrames),
});

const carrier = [
  pick('mode', 'Carrier', { chord: 'Fixed chord', follow: 'Follow voice' }), pick('root', 'Root', keys),
  pick('chord', 'Chord', { major: 'Major', minor: 'Minor', fifth: 'Fifth', seventh: 'Dominant seventh', single: 'Single note' }),
  num('saw', 'Saw', 0, 1, 0.8), num('pulse', 'Pulse', 0, 1, 0.2), num('noise', 'Noise', 0, 1, 0.04),
  num('bands', 'Bands', 8, 40, 24), num('attack', 'Attack', 1, 100, 5, 'ms', 'log'),
  num('release', 'Release', 5, 500, 55, 'ms', 'log'), num('formant', 'Formant Shift', -12, 12, 0, 'st'),
  num('sibilance', 'Sibilance', 0, 1, 0.45), mix,
];
export const vocoder = effect({
  id: 'vocoder', name: 'Vocoder', category: 'pitch', bandlab: [],
  about: 'Shapes a synth chord or a pitch-following oscillator with the vowels and consonants of your voice.',
  params: carrier, build: processor('ol-vocoder', carrier, vocoderProcessor),
});

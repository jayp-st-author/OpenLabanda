/** Characters of the vocal tuning: settings on top of the plain one. Key, scale, strength and mix stay the singer's own. */
import type { AutoPitch, ParamValue } from '../model/types.ts';

type Extra = Pick<AutoPitch, 'way' | 'vibrato' | 'voices' | 'octave' | 'formant' | 'colour'>;
export interface Character { id: string; name: string; group: CharacterGroup; about: string; settings: Extra }

export const CHARACTER_GROUPS = ['Solo', 'Together', 'Machines', 'Elsewhere'] as const;
export type CharacterGroup = (typeof CHARACTER_GROUPS)[number];

const fx = (type: string, params: Record<string, ParamValue> = {}) => ({ type, params });
const voice = (interval: number, level: number, pan = 0) => ({ interval, level, pan });
const gain = (dB: number) => fx('gain', { gain: dB });
const band = (low: number, high: number) => fx('cuts-and-bell-eq', { hpfFreq: low, lpfFreq: high });
const make = (group: CharacterGroup) => (id: string, name: string, about: string, settings: Extra): Character => ({ id, name, group, about, settings });
const [solo, together, machine, elsewhere] = CHARACTER_GROUPS.map(make) as [ReturnType<typeof make>, ReturnType<typeof make>, ReturnType<typeof make>, ReturnType<typeof make>];

export const characters: Character[] = [
  solo('first-take', 'First Take', 'Leaves you alone until a note is clearly off.', { way: 'gentle', vibrato: 1, colour: [fx('one-knob-warmth', { amount: 0.25 })] }),
  solo('steady-hand', 'Steady Hand', 'In tune, with your own vibrato.', { vibrato: 1, colour: [fx('leveler', { threshold: 8, makeupGain: 2 })] }),
  solo('glass-edge', 'Glass Edge', 'Notes snap into place, bright and clean.', { way: 'tight', colour: [fx('one-knob-air', { amount: 0.5 })] }),
  solo('basement', 'Basement', 'Your line again an octave below.', { way: 'tight', octave: { up: false, level: 0.6 } }),
  solo('small-hours', 'Small Hours', 'A little bigger, close and dark.', { vibrato: 0.6, formant: -2, colour: [band(70, 9000)] }),
  solo('secret', 'Secret', 'A whisper that follows every word.', {
    vibrato: 0.5, colour: [fx('vocoder', { mode: 'follow', saw: 0, pulse: 0, noise: 1, sibilance: 0.6, bands: 32, mix: 0.45 }), gain(2)],
  }),

  together('upstairs', 'Upstairs', 'A third above you.', { voices: [voice(2, 0.55, 0.3)] }),
  together('downstairs', 'Downstairs', 'A third below you.', { voices: [voice(-2, 0.6, -0.3)] }),
  together('two-friends', 'Two Friends', 'A third above on one side, a third below on the other.', { voices: [voice(2, 0.5, -0.8), voice(-2, 0.5, 0.8)] }),
  together('open-road', 'Open Road', 'A fifth above and an octave below, wide open.', { voices: [voice(4, 0.45, 0.6)], octave: { up: false, level: 0.4 } }),
  together('full-stairwell', 'Full Stairwell', 'A wide choir in a tall room.', {
    voices: [voice(2, 0.5, -0.9), voice(4, 0.4, 0.9)], octave: { up: false, level: 0.35 },
    colour: [fx('vocal-doubler', { depth: 0.7, spread: 1 }), fx('vocal-reverb', { dryWetMix: 0.3, size: 6 }), gain(-2)],
  }),
  together('family-table', 'Family Table', 'A sixth below and a third above, close together and dry.', { way: 'tight', voices: [voice(-5, 0.5, -0.4), voice(2, 0.4, 0.4)] }),

  machine('coin-slot', 'Coin Slot', 'An old game console sings.', { way: 'tight', colour: [fx('lo-fi', { bitDepth: 6, downsample: 9 }), band(200, 7000)] }),
  machine('tin-heart', 'Tin Heart', 'A robot with your melody.', {
    way: 'tight', colour: [fx('vocoder', { mode: 'follow', saw: 0.5, pulse: 0.6, noise: 0.02, bands: 20, release: 30, sibilance: 0.6 })],
  }),
  machine('long-distance', 'Long Distance', 'The other end of an old phone line.', { colour: [band(420, 3200), fx('overdrive', { amount: 4, tone: 4500 }), gain(4)] }),
  machine('dead-battery', 'Dead Battery', 'A toy that runs low: small voice, rough and shaking.', {
    way: 'tight', formant: 4, colour: [fx('digital-wreck', { crush: 0.35, fidelity: 0.4 }), fx('vibrato', { amount: 18, speed: 7 })],
  }),
  machine('neon-stack', 'Neon Stack', 'Hard notes, an octave on top, and a short echo.', {
    way: 'tight', octave: { up: true, level: 0.4 },
    colour: [fx('echo', { delayUnitSelection: 'syncDelay', syncDelay: 'sixteenthNote', feedback: 0.25, cutoff: 5000, dryWetMix: 0.2 })],
  }),
  machine('worn-tape', 'Worn Tape', 'A cassette that has been played too often.', { vibrato: 0.5, colour: [fx('tape', { drive: 5, wow: 75 }), band(130, 6000)] }),

  elsewhere('gentle-giant', 'Gentle Giant', 'Far bigger than you, at the same notes.', { formant: -5, octave: { up: false, level: 0.35 } }),
  elsewhere('pocket-size', 'Pocket Size', 'Far smaller than you, at the same notes.', { formant: 5 }),
  elsewhere('fish-tank', 'Fish Tank', 'From behind thick glass, slowly turning.', { vibrato: 0.5, colour: [band(60, 900), fx('ensemble-chorus', { speed: 0.4, depth: 8, wet: 7 }), gain(-2)] }),
  elsewhere('empty-station', 'Empty Station', 'One voice, a huge hall, and nobody there.', { vibrato: 1, colour: [fx('studio-reverb', { mix: 5, size: 9, color: 4 }), gain(2)] }),
  elsewhere('glow-worm', 'Glow Worm', 'An octave above that melts into light.', { octave: { up: true, level: 0.45 }, colour: [fx('shimmer-reverb', { mix: 0.35, shimmer: 0.6 })] }),
  elsewhere('slow-orbit', 'Slow Orbit', 'It circles around you and leaves a trail.', {
    voices: [voice(4, 0.3, 0.9)], colour: [fx('phaser', { rate: 0.2 }), fx('auto-pan', { rateHz: 0.35, spread: 0.7 }), fx('ping-pong-delay', { feedback: 0.35, dryWetMix: 0.2 })],
  }),
];

/** The tuning with this character. It remembers what the track had before the first one, null for no tuning at all. */
export function withCharacter(tuning: AutoPitch, character: Character, had: AutoPitch | null = tuning): AutoPitch {
  const { way: _w, vibrato: _v, voices: _o, octave: _u, formant: _f, colour: _c, character: worn, before = null, ...plain } = tuning;
  return { ...plain, bypass: false, ...structuredClone(character.settings), character: character.id, before: worn ? before : had };
}

/** Exactly what the track had before its first character. Without one nothing changes. */
export const withoutCharacter = (tuning: AutoPitch | null): AutoPitch | null => (tuning?.character ? tuning.before ?? null : tuning);

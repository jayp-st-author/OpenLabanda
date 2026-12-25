/**
 * Every effect and instrument by itself, played from several places of a song: in an export and by the player, on a whole
 * block of the audio system and beside one. Whatever counts blocks, waves or beats has to count them from the start of the song.
 *
 * Nothing sounds before the places where playing starts, so an echo or a gate has nothing to remember. What remembers
 * for ever how it began, in sound that never pauses, gets two seconds to forget it.
 */
import { expect, test } from 'vitest';
import { effects } from '../src/effects/registry.ts';
import { createGraph } from '../src/engine/graph.ts';
import { renderProject } from '../src/engine/offline.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { instrumentById, instruments } from '../src/instruments/registry.ts';
import type { AutoPitch, ParamValue, Project, Track } from '../src/model/types.ts';
import type { ParamDef } from '../src/effects/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { apart, soft } from './soft-kit.ts';

/** The first sound comes after `quiet` seconds: a line of sawtooth notes with vibrato over a chord, and hits. */
function music(quiet: number, seconds: number): AudioBuffer {
  const hiss = noise(seconds * SR, 3), from = Math.round(quiet * SR);
  let turn = 0;
  const line = hiss.map((hit, i) => {
    const t = (i - from) / SR, k = Math.floor(t / 0.31), into = t - k * 0.31;
    if (t < 0) return 0;
    turn += (440 * 2 ** (([57, 60, 64, 62, 67][k % 5]! - 69) / 12) * (1 + 0.004 * Math.sin(33 * t))) / SR;
    const chord = [110, 164.8, 261.6].reduce((sum, hz) => sum + Math.sin(2 * Math.PI * hz * t), 0);
    return 0.3 * (2 * (turn % 1) - 1) * Math.min(1, into / 0.01, (0.31 - into) / 0.02) + 0.06 * chord + 0.25 * hit * Math.exp(-40 * (t % 0.62));
  });
  return audio(line, line.map((v, i) => 0.7 * v + 0.02 * hiss[i]! * Number(i >= from)));
}

/** Settings away from the usual ones, because many effects do nothing at those. */
const turned = (params: ParamDef[]): Record<string, ParamValue> => Object.fromEntries(params.map((p) => [p.key,
  p.type === 'switch' ? true : p.type === 'choice' ? p.options.at(-1)!.value : p.curve === 'log' ? p.min * (p.max / p.min) ** 0.6 : p.min + (p.max - p.min) * 0.63]));

type Sounds = Map<string, AudioBuffer>;
const sides = (b: AudioBuffer, from = 0, to = b.length) => [0, 1].map((c) => b.getChannelData(c).slice(from, to));
const exported = async (p: Project, sounds: Sounds, start: number, end: number) => sides(await renderProject(p, sounds, { start: start / SR, end: end / SR, tail: 0, groups: 1, workers: false }));
/** What the player does when it has been open for `open` blocks. */
async function played(p: Project, sounds: Sounds, start: number, end: number, open: number) {
  const at = open * 128 + (start % 128), ctx = new OfflineAudioContext(2, at + end - start + SR / 4, SR), graph = await createGraph(ctx, p, sounds);
  graph.schedule(start / SR, at / SR);
  const out = await ctx.startRendering(), late = at + Math.round(graph.latency * SR);
  graph.dispose();
  return sides(out, late, late + end - start);
}

/** How much playing from `start` differs from there on from the export of the whole, in dB, `after` frames later. */
async function off(track: Track, sounds: Sounds, start: number, end: number, after = 0) {
  const p = { ...song(track), mastering: null }, whole = await exported(p, sounds, 0, end), part = await played(p, sounds, start, end, 173);
  return apart(part.map((x) => x.subarray(after)), whole.map((x) => x.subarray(start + after))).off;
}

async function wrong(all: [name: string, Track][], play: (t: Track) => Promise<number>) {
  const out: string[] = [];
  for (const [name, t] of all) {
    const db = await play(t);
    if (!(db < -80)) out.push(`${name} differs by ${db.toFixed(1)} dB`);
  }
  return out;
}
const withEffect = (length: number, type: string, params: Record<string, ParamValue>) => audioTrack('t', [{ duration: length }], { effects: [{ id: 'x', type, bypass: false, params }] });

test('every effect sounds the same wherever playing starts', () => soft(async () => {
  const sounds = new Map([['a', music(0.45, 1.1)]]);
  const autoPitch: AutoPitch = { bypass: false, tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.9, mix: 1 };
  expect(await wrong([
    ...effects.map((e): [string, Track] => [e.id, withEffect(1.1, e.id, turned(e.params))]),
    // Turned, it follows the voice.
    ['vocoder with a chord', withEffect(1.1, 'vocoder', {})],
    ['vocal tuning', audioTrack('t', [{ duration: 1.1 }], { autoPitch })],
  ], (t) => off(t, sounds, 17787, 1.1 * SR))).toEqual([]);
}));

test('what swings is in its place from the first sample on', () => soft(async () => {
  const sounds = new Map([['a', music(0, 0.4)]]), moving = effects.filter((e) => ['modulation', 'creative', 'drive'].includes(e.category));
  expect(await wrong(moving.map((e): [string, Track] => [e.id, withEffect(0.4, e.id, turned(e.params))]), (t) => off(t, sounds, 0, 0.4 * SR))).toEqual([]);
}));

test('sound that never pauses is shifted and turned around the same two seconds after any start', () => soft(async () => {
  const sounds = new Map([['a', music(0, 3)]]);
  expect(await wrong([
    ['down', withEffect(3, 'pitch-shifter', { shift: -5 })], ['up', withEffect(3, 'pitch-shifter', { shift: 7 })], ['octaver', withEffect(3, 'octaver', {})],
    ...[0.1, 0.5].map((intervalTimeSec): [string, Track] => [`${intervalTimeSec} s backwards`, withEffect(3, 'reverser', { intervalUnitSelection: 'intervalTimeSec', intervalTimeSec })]),
  ], (t) => off(t, sounds, 17639, 3 * SR, 2 * SR))).toEqual([]);
}));

test('every instrument sounds the same wherever playing starts', () => soft(async () => {
  const sounds = new Map([['a', audio(noise(4000, 2).map((v, i) => 0.3 * v * Math.exp(-i / 1000)))]]);
  const notes = [36, 60, 64, 42].map((pitch, k) => ({ pitch, velocity: 0.8, start: 0.45 + k * 0.1301, duration: 0.11 }));
  const pads = notes.map(({ pitch }) => ({ pitch, name: '', assetId: 'a', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: false }));
  expect(await wrong(instruments.map((def): [string, Track] => [def.id, midiTrack('t', notes, { duration: 2 }, { instrument: { id: def.id, params: turned(def.params), pads: def.id === 'sampler' ? pads : [] } })]),
    (t) => off(t, sounds, 17787, SR))).toEqual([]);
}));

test('an instrument keeps its place in the song when the player has been open for hours', () => soft(async () => {
  const play = async (open: number) => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    await prepareWorklets(ctx);
    const node = instrumentById('saw-pluck')!.create(ctx, { chorus: 0.5 }, { bpm: 120, pads: [], getAudio: () => undefined });
    node.output.connect(ctx.destination);
    // As if the song had begun so many seconds ago, which leaves as little room for fractions.
    node.sync(0.1, open);
    node.play(60, 0.8, 0.2, 0.4);
    return sides(await ctx.startRendering());
  };
  // Three hours of whole turns of the chorus.
  expect(apart(await play(10800 + 1 / 4096), await play(1 / 4096)).off).toBeLessThan(-80);
}));

/** The knobs every instrument has besides its own, and the sounds that only the later instruments use. */
import { expect, test, vi } from 'vitest';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { createSynth } from '../src/instruments/synth.ts';
import { drumSound } from '../src/instruments/kits.ts';
import { defaultInstrumentParams, instrumentById, instruments, matchImported } from '../src/instruments/registry.ts';
import type { InstrumentNode } from '../src/instruments/types.ts';
import type { ParamValue } from '../src/model/types.ts';
import { RATE, brightness, cut, db, probe, render, rms } from './instruments-render.ts';

const melodic = instruments.filter((i) => !i.pads && i.id !== 'sampler');
const play = (id: string, params: Record<string, ParamValue>, score: (n: InstrumentNode) => void = (n) => { n.play(57, 0.8, 0.05, 0.9); }) => (
  render(instrumentById(id)!, 1.2, score, { params })
);
const sounds = (id: string, list: Record<string, ParamValue>[], score?: (n: InstrumentNode) => void) => Promise.all(list.map((p) => play(id, p, score)));
const level = (sound: Awaited<ReturnType<typeof play>>, hz: number, at: number) => probe(sound[0], hz, Math.round(at * RATE), 8820).level;

test('there are at least 220, with names and ids of their own', () => {
  expect(melodic.length).toBeGreaterThanOrEqual(220);
  expect(instruments.filter((i) => i.pads).length).toBeGreaterThanOrEqual(17);
  for (const key of ['id', 'name'] as const) expect(new Set(instruments.map((i) => i[key].toLowerCase())).size).toBe(instruments.length);
});

test('each has attack, release, tone, vibrato, width and octave; one-voice sounds glide', () => {
  const lacks = melodic.flatMap((i) => {
    const has = (...keys: string[]) => i.params.some((p) => keys.includes(p.key));
    return [['attack'], ['release'], ['tone', 'cutoff'], ['vibrato'], ['width', 'widen'], ['octave'], ...(['bass', 'synth'].includes(i.category) ? [['glide'], ['mono']] : [])]
      .filter((keys) => !has(...keys)).map((keys) => `${i.id} ${keys[0]}`);
  });
  expect(lacks).toEqual([]);
  expect(melodic.filter((i) => new Set(i.params.map((p) => p.key)).size !== i.params.length)).toEqual([]);
  const outside = melodic.flatMap((i) => i.params.filter((p) => p.type === 'number' && !(p.default >= p.min && p.default <= p.max)).map((p) => `${i.id} ${p.key}`));
  expect(outside).toEqual([]);
});

test('a song saved before these knobs plays the same as one with them untouched', async () => {
  for (const id of ['grand-piano', 'warm-pad', 'sub-bass', 'flute', 'nylon-guitar']) {
    const def = instrumentById(id)!, added = ['tone', 'widen', 'octave', 'mono', 'glide', 'attack', 'vibrato'];
    const saved = Object.fromEntries(Object.entries(defaultInstrumentParams(def)).filter(([key]) => !added.includes(key)));
    const bare = async (params: Record<string, ParamValue>) => {
      const ctx = new OfflineAudioContext(2, RATE, RATE);
      await prepareWorklets(ctx);
      const node = def.create(ctx, params, { bpm: 120, pads: [], getAudio: () => undefined });
      node.output.connect(ctx.destination);
      node.play(57, 0.8, 0.05, 0.5);
      return (await ctx.startRendering()).getChannelData(0).slice();
    };
    expect(await bare(saved), id).toEqual(await bare(defaultInstrumentParams(def)));
  }
});

test('tone, attack, octave and width do what they say', async () => {
  const [plain, dull, slow, up, wide] = await sounds('harpsichord', [{}, { tone: 500 }, { attack: 0.8 }, { octave: 1 }, { widen: 1 }]);
  expect(brightness(dull!)).toBeLessThan(0.7 * brightness(plain!));
  expect(db(rms(cut(slow!, 0.05, 0.15)) / rms(cut(plain!, 0.05, 0.15)))).toBeLessThan(-6);
  expect(level(plain!, 220, 0.3)).toBeGreaterThan(10 * level(up!, 220, 0.3));
  expect(level(up!, 440, 0.3)).toBeGreaterThan(level(up!, 220, 0.3) * 10);
  const apart = ([l, r]: typeof plain & object) => rms([l.map((v, i) => v - r[i]!), r.map(() => 0)]);
  expect(apart(wide!)).toBeGreaterThan(2 * apart(plain!));
});

test('one voice at a time: the second note takes over, sliding there with glide, and the first comes back', async () => {
  const line = (n: InstrumentNode) => { n.play(57, 0.8, 0.05, 1); n.play(69, 0.8, 0.4, 0.3); };
  const [poly, mono, slide] = await sounds('saw-lead', [{}, { mono: true }, { mono: true, glide: 0.4 }], line);
  // While both are held, only one voice sounds both.
  expect(level(poly!, 220, 0.5)).toBeGreaterThan(0.3 * level(poly!, 220, 0.15));
  expect(level(mono!, 220, 0.5)).toBeLessThan(0.05 * level(mono!, 220, 0.15));
  expect(level(mono!, 440, 0.45)).toBeGreaterThan(5 * level(slide!, 440, 0.4));
  expect(level(mono!, 220, 0.8)).toBeGreaterThan(0.5 * level(mono!, 220, 0.15));
});

test('a pattern plays its notes in time with the song', async () => {
  const sound = await play('octave-runner', {});
  // Four steps to a beat at 120: the fundamental sounds in the first, and the second is an octave higher.
  const step = (i: number) => probe(sound[0], 220, Math.round((0.05 + i * 0.125) * RATE), 5000).level;
  expect(step(0)).toBeGreaterThan(3 * step(1));
  expect(step(2)).toBeGreaterThan(3 * step(3));
});

test('names from other apps: known ones keep their sound, and vague ones find a closer one in the family', () => {
  const id = (name: string, type = '') => matchImported(name, type).id;
  expect([id('Grand Piano'), id('Acoustic Guitar'), id('Zorblax', 'guitar'), id('Zorblax', 'drums')]).toEqual(['grand-piano', 'steel-guitar', 'steel-guitar', 'studio-kit']);
  expect([id('Charango'), id('Cuatro Venezolano', 'guitar'), id('Requinto 2'), id('Reggaeton Drums'), id('Orchestral Kit')])
    .toEqual(['andean-charango', 'plains-cuatro', 'requinto-guitar', 'dembow-kit', 'orchestra-kit']);
  // Another family than the type says: no.
  expect(id('Charango', 'bass')).toBe('synth-bass');
  expect(drumSound('dembow-kit/36')?.name).toBe('Kick');
});

test('wrong-type switch values are safely coerced to 0 or 1', async () => {
  const ctx = new OfflineAudioContext(2, RATE, RATE);
  await prepareWorklets(ctx);
  const defs = [{ key: 'mono', label: 'Mono', type: 'switch' as const, default: false }];
  const preset = { kind: 'sub', oscs: [['sine', 0, 1]], attack: 0.002, decay: 2, sustain: 1, release: 0.2, gain: 0.2, mono: false };
  const node = createSynth(ctx, { preset, defs, params: { mono: 'yes' } });
  const param = (node.output as AudioWorkletNode).parameters.get('m0')!;
  expect(param.value).toBe(0);
  const set = vi.spyOn(param, 'setValueAtTime');
  for (const input of [5, 0.4, 0.5, -1, Number.NaN, true, false]) node.set('mono', input);
  expect(set.mock.calls.map(([v]) => v)).toEqual([1, 0, 1, 0, 0, 1, 0]);
  set.mockRestore();

  const on = createSynth(ctx, { preset, defs: [{ ...defs[0]!, default: true }], params: { mono: 'yes' } });
  expect((on.output as AudioWorkletNode).parameters.get('m0')!.value).toBe(1);

  // Audio sanity: a string switch value must not produce NaN or break mono rendering.
  const line = (n: InstrumentNode) => { n.play(57, 0.8, 0.05, 0.8); n.play(69, 0.8, 0.3, 0.3); };
  const [str, big, under, half] = await sounds('saw-lead', [{ mono: 'yes' }, { mono: 5 }, { mono: 0.4 }, { mono: 0.5 }], line);
  expect(level(str!, 220, 0.45)).toBeGreaterThan(0.3 * level(str!, 220, 0.15));
  expect(level(under!, 220, 0.45)).toBeGreaterThan(0.3 * level(under!, 220, 0.15));
  expect(level(big!, 220, 0.45)).toBeLessThan(0.05 * level(big!, 220, 0.15));
  expect(level(half!, 220, 0.45)).toBeLessThan(0.05 * level(half!, 220, 0.15));
});

test('layered voice stealing kills every layer of the stolen note together', async () => {
  const renderCap = async (layers: object[], heldCount: number) => {
    const ctx = new OfflineAudioContext(2, Math.round(RATE * 0.25), RATE);
    await prepareWorklets(ctx);
    const preset = { kind: 'sub', oscs: [['sine', 0, 1]], attack: 0.002, decay: 5, sustain: 1, release: 1, gain: 0.05, layers };
    const node = createSynth(ctx, { preset, defs: [], params: {} });
    node.output.connect(ctx.destination);
    node.play(45, 0.8, 0.01, 0.04);
    for (let i = 0; i < heldCount; i++) node.play(72 + i, 0.8, 0.06, 0.5);
    node.play(95, 0.8, 0.08, 0.5);
    const data = (await ctx.startRendering()).getChannelData(0);
    return (hz: number, sec: number) => probe(data, hz, Math.round(sec * RATE), 1764).level;
  };
  // 2-layer: 20 notes = 40 voices, note 20 triggers stealing; both layers of note 0 must die together.
  const two = await renderCap([{ semis: 12, level: 1 }], 19);
  expect(two(110, 0.02)).toBeGreaterThan(0.01);
  expect(two(220, 0.02)).toBeGreaterThan(0.01);
  expect(two(110, 0.14)).toBeLessThan(0.05 * two(110, 0.02));
  expect(two(220, 0.14)).toBeLessThan(0.05 * two(220, 0.02));
  // 3-layer: 13 notes = 39 voices, note 13 needs 3 more (42 > 40); all three layers of note 0 must die together.
  const three = await renderCap([{ semis: 12, level: 1 }, { semis: 19, level: 1 }], 12);
  expect(three(110, 0.02)).toBeGreaterThan(0.01);
  expect(three(220, 0.02)).toBeGreaterThan(0.01);
  expect(three(330, 0.02)).toBeGreaterThan(0.01);
  expect(three(110, 0.14)).toBeLessThan(0.05 * three(110, 0.02));
  expect(three(220, 0.14)).toBeLessThan(0.05 * three(220, 0.02));
  expect(three(330, 0.14)).toBeLessThan(0.05 * three(330, 0.02));
});

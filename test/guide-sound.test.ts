/** What a changed effect of an imported track sounds like, next to the original app's render with the same change. */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fft, twiddles } from '../src/engine/fft.ts';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { matches } from '../src/engine/match.ts';
import * as ops from '../src/model/ops.ts';
import { lane, type Effect, type Project, type Region, type Track } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { likeChromium } from './soft-kit.ts';
import { NodeWorker, started } from './workers.ts';

type Sides = Float32Array[];
/** How loud the difference between two sounds is against the second, in dB. */
function apart(a: Sides, b: Sides, from = 0, to = b[0]!.length): number {
  let [off, all] = [0, 1e-30];
  b.forEach((data, c) => { for (let i = Math.round(from); i < to; i++) { off += (a[c]![i]! - data[i]!) ** 2; all += data[i]! ** 2; } });
  return 10 * Math.log10(off / all + 1e-30);
}
const louder = (x: Sides, by: number): Sides => x.map((data) => data.map((v) => v * by));
const [BANDS, WIDE] = [9, 4096], { cos, sin } = twiddles(WIDE);
/** How many dB two sounds are apart in each octave, on average over what can be heard of the second. A filter leaves phases alone, so samples say little. */
function unlike(a: Sides, b: Sides, to = b[0]!.length): number {
  const levels = (x: Sides) => Array.from({ length: Math.floor(to / WIDE) }, (_, n) => {
    const [re, im] = x.map((data) => Float64Array.from(data.subarray(n * WIDE, (n + 1) * WIDE), (v, i) => v * Math.sin((Math.PI * i) / WIDE) ** 2)) as [Float64Array, Float64Array];
    fft(re, im, cos, sin);
    const power = new Array<number>(BANDS).fill(1e-9);
    for (let k = 4; k < WIDE / 2; k++) power[Math.min(BANDS - 1, Math.floor(Math.log2(k / 4)))]! += re[k]! ** 2 + im[k]! ** 2 + re[WIDE - k]! ** 2 + im[WIDE - k]! ** 2;
    return power.map((v) => 10 * Math.log10(v));
  });
  const [x, y] = [levels(a), levels(b)], top = Math.max(...y.flat()) - 50;
  const off = y.flatMap((row, n) => row.flatMap((v, k) => (v > top ? [Math.abs(v - x[n]![k]!)] : [])));
  return off.reduce((sum, v) => sum + v, 0) / off.length;
}
/** A song whose render was made by effects that are a little different from ours, so what an edit should sound like is known. */
describe('a changed effect of an imported track', () => {
  const LENGTH = 6;
  const pluck = (hz: number, seed: number) => noise(LENGTH * SR, seed).map((n, i) => {
    const t = (i / SR) % 0.5, wave = [1, 2, 3, 4, 5].reduce((sum, h) => sum + Math.sin(2 * Math.PI * h * hz * (1 + Math.floor(i / SR / 0.5) % 4 / 4) * t) / h, 0);
    return (0.2 * wave + 0.04 * n) * Math.exp(-6 * t) * Math.min(1, t * 400);
  });
  const dry = audio(pluck(220, 1), pluck(221, 2));
  const fx = (id: string, type: string, params: Effect['params']): Effect => ({ id, type, bypass: false, params });
  /** Theirs has a tone of its own as well, which nobody edits. */
  const effects = (off = 0): Effect[] => [
    fx('eq', 'three-band-eq', { lowGain: 2 + off, highGain: 5 - off }),
    fx('comp', 'leveler', { threshold: 12 + 4 * off, makeupGain: 3 }),
    fx('tone', 'three-band-eq', { lowGain: -6 * off, midGain: 5 * off, highGain: -5 * off }),
    fx('delay', 'studio-delay', { time: 0.17, wet: 20 + 4 * off, regen: 30 - 3 * off }),
    fx('room', 'studio-reverb', { mix: 2 + 0.3 * off, size: 2, color: 5 + 0.5 * off }),
  ];
  const clips = [{ id: 'one', start: 0.5, duration: 1.5 }, { id: 'two', start: 4, duration: 1.5, offset: 3 }];
  const track = (off = 0, extra: Partial<Track> = {}) => audioTrack('t', clips, { effects: effects(off), volume: 0.8, ...extra });
  const assets = Object.fromEntries(['a', 'render'].map((id) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav', duration: LENGTH }]));
  const play = async (p: Project, render?: AudioBuffer, options: RenderOptions = {}): Promise<Sides> => {
    const out = await renderProject(p, new Map([['a', dry], ...(render ? [['render', render] as const] : [])]), { start: 0, end: LENGTH, tail: 0, ...options });
    return [0, 1].map((c) => out.getChannelData(c).slice());
  };
  /** Where nothing goes through its fader. */
  const renderOf = async (t: Track): Promise<AudioBuffer> => audio(...await play({ ...song({ ...t, volume: 1 }), assets }) as Float32Array<ArrayBuffer>[]);
  const open = (t: Track): Project => ops.withOriginals({ ...song({ ...t, playback: 'exact', exact: { assetId: 'render' } }), assets });
  const editable = (p: Project) => ops.updateTrack(p, 't', { playback: 'editable' });
  const theirs = renderOf(track(1));
  const plain = theirs.then((render) => play(open(track()), render));
  const p = open(track());
  /** Without the effects that take long to work out. */
  const short = (off = 0) => track(off, { effects: effects(off).slice(0, 3) });
  const quick = open(short()), quickly = theirs.then(() => renderOf(short(1)));
  const knob = (id: string, params: Effect['params'], from = p) => ops.updateEffect(from, 't', id, { params: { ...from.tracks[0]!.effects.find((e) => e.id === id)!.params, ...params } });

  /** The same edit to the ones that made the render. What only they have different stays so. */
  const edits: [string, (p: Project) => Project][] = [
    ['a knob', (q) => knob('eq', { midFreq: 700, highGain: -12 }, q)],
    ['one turned off', (q) => ops.updateEffect(q, 't', 'delay', { bypass: true })],
    ['one removed', (q) => ops.removeEffect(q, 't', 'eq')],
    ['a louder reverb', (q) => knob('room', { mix: 8, size: 7 }, q)],
    ['another order', (q) => ops.moveEffect(q, 't', 'delay', 0)],
    ['one in between', (q) => ops.addEffect(q, 't', fx('new', 'three-band-eq', { lowGain: -15 }), 1)],
    ['less of them all', (q) => ops.editTrack(q, 't', (t) => ({ ...t, fxMix: 0.7 }))],
    ['automation', (q) => ops.setAutomation(q, 't', lane.effect('eq', 'highGain'), [{ time: 0, value: 5 }, { time: 5, value: -30 }])],
    ['a lane for how much', (q) => ops.setAutomation(q, 't', lane.fxMix, [{ time: 0, value: 1 }, { time: 5, value: 0.6 }])],
    ['another place for a clip as well', (q) => ops.mapRegions(knob('eq', { highGain: -12 }, q), new Set(['two']), (r) => ({ ...r, start: 3.5 }) as Region)],
  ];
  test.each(edits)('%s sounds more like the original with it than ours does', async (_name, edit) => {
    const render = await theirs, q = edit(p);
    expect(ops.isGuided(q.tracks[0]!)).toBe(true);
    const [truth, guided, ours] = await Promise.all([play(edit({ ...song(track(1)), assets })), play(q, render), play(editable(q))]);
    // Up to where a render that moved along with its clip ends.
    const [near, far] = [guided, ours].map((x) => unlike(x, truth, 5.5 * SR)) as [number, number];
    expect(near, `${near} dB instead of ${far}`).toBeLessThan(far * 0.6);
  });

  test('without a change, or with one taken back, it is the render, bit for bit', async () => {
    const render = await theirs;
    expect(await plain).toEqual([0, 1].map((c) => render.getChannelData(c).map((v) => v * Math.fround(0.8))));
    const { effects } = p.tracks[0]!;
    for (const [, edit] of edits.slice(0, 4)) {
      const back = ops.editTrack(edit(p), 't', (t) => ({ ...t, effects, fxMix: 1 }));
      expect(ops.isGuided(back.tracks[0]!)).toBe(false);
      expect(await play(back, render)).toEqual(await plain);
    }
  }, 60_000);

  test('where the change does nothing, it is still the render', async () => {
    const render = await theirs;
    // From the fourth second on. The filter hears a window ahead.
    const q = ops.setAutomation(p, 't', lane.effect('eq', 'highGain'), [{ time: 0, value: 5 }, { time: 4, value: 5 }, { time: 4.1, value: -30 }]);
    const out = await play(q, render);
    expect(apart(out, await plain, 0, 3.9 * SR)).toBeLessThan(-100);
    expect(apart(out, await plain, 4.1 * SR)).toBeGreaterThan(-30);
  });

  test('a longer reverb rings on where the render has died away', async () => {
    const render = await theirs, edit = (q: Project) => knob('room', { mix: 8, size: 9 }, q);
    const level = (x: Sides) => 10 * Math.log10(x.reduce((sum, data) => sum + data.subarray(3 * SR, 3.9 * SR).reduce((a, v) => a + v * v, 0), 0) / 0.9 / SR / 2 + 1e-12);
    const [truth, guided] = [level(await play(edit({ ...song(track(1)), assets }))), level(await play(edit(p), render))];
    expect(level(await plain)).toBeLessThan(truth - 6);
    expect(Math.abs(guided - truth)).toBeLessThan(6);
  });

  test('with its last effect turned off, it plays its clips and nothing else', async () => {
    const render = await quickly, q = ['eq', 'comp', 'tone'].reduce((x, id) => ops.updateEffect(x, 't', id, { bypass: true }), quick);
    const clean = await play({ ...song(track(0, { effects: [] })), assets });
    // Also where the clips have been edited, and whatever the equaliser for our effects would do.
    matches.set('render', { instrument: null, gains: [6, ...new Array<number>(9).fill(3)] });
    expect(await play(q, render)).toEqual(clean);
    matches.delete('render');
    const moved = (p: Project) => ops.mapRegions(p, new Set(['two']), (r) => ({ ...r, start: 3.5 }) as Region);
    expect(await play(moved(q), render)).toEqual(await play(moved({ ...song(track(0, { effects: [] })), assets })));
    expect(apart(await play(ops.addEffect(q, 't', fx('new', 'gain', { gain: -6.0206 })), render), louder(clean, 0.5))).toBeLessThan(-80);
    expect(await play(ops.updateEffect(ops.updateEffect(ops.updateEffect(q, 't', 'eq', { bypass: false }), 't', 'comp', { bypass: false }), 't', 'tone', { bypass: false }), render)).toEqual(await play(quick, render));
  });

  test('new effects at the end play on top of what the change made', async () => {
    const render = await quickly, turned = knob('eq', { highGain: -12 }, quick);
    const half = await play(ops.addEffect(turned, 't', fx('new', 'gain', { gain: -6.0206 })), render);
    expect(apart(half, louder(await play(turned, render), 0.5))).toBeLessThan(-80);
  });

  test('notes and instruments work the same way', async () => {
    const notes = Array.from({ length: 8 }, (_, i) => ({ start: i / 2, duration: 0.3, pitch: 50 + (i * 5) % 17, velocity: 0.8 }));
    const keys = (off: number) => midiTrack('t', notes, { id: 'k', start: 0.5, duration: 4.5 }, { effects: effects(off).slice(0, 3), instrument: { id: 'keys', params: {}, pads: [] } as never });
    const render = await renderOf(keys(1)), q = open(keys(0));
    const edit = (x: Project) => knob('eq', { highGain: -20, midGain: -9 }, x);
    const truth = await play(edit({ ...song(keys(1)), assets }));
    expect(unlike(await play(edit(q), render), truth)).toBeLessThan(unlike(await play(editable(edit(q))), truth) / 2);
    // Without any effects left, comparing still takes time, which an export has to cut off.
    const bare = await play(['eq', 'comp', 'tone'].reduce((x, id) => ops.removeEffect(x, 't', id), q), render, { includeMaster: false });
    const begins = (x: Sides) => x[0]!.findIndex((v) => Math.abs(v) > 0.01) / SR;
    expect(begins(bare)).toBeGreaterThan(0.45);
    expect(begins(bare)).toBeLessThan(0.52);
  });

  test.each([
    ['all of them off', (q: Project) => ['chorus', 'drive'].reduce((x, id) => ops.updateEffect(x, 't', id, { bypass: true }), q)],
    ['the chorus faster', (q: Project) => knob('chorus', { rate: 3.5 }, q)],
  ] as const)('a chorus and an overdrive, %s: as loud as it should be', async (_name, edit) => {
    const notes = Array.from({ length: 10 }, (_, i) => ({ start: i / 2, duration: 0.45, pitch: 52 + (i * 5) % 12, velocity: 0.8 }));
    const keys = (off: number) => midiTrack('t', notes, { id: 'k', start: 0, duration: 5 }, {
      effects: [fx('chorus', 'chorus', { rate: 0.4 + 0.06 * off, depth: 0.5 - 0.07 * off }), fx('drive', 'overdrive', { amount: 2 + 0.05 * off })],
      instrument: { id: 'tine-piano', params: {}, pads: [] } as never,
    });
    const [truth, guided] = [await play(edit({ ...song(keys(1)), assets })), await play(edit(open(keys(0))), await renderOf(keys(1)))];
    const level = (x: Sides, from = 0, to = 5) => 10 * Math.log10(x.reduce((sum, data) => sum + data.subarray(from * SR, to * SR).reduce((a, v) => a + v * v, 0), 0));
    expect(Math.abs(level(guided) - level(truth))).toBeLessThan(1);
    for (let s = 0; s < 5; s++) expect(Math.abs(level(guided, s, s + 1) - level(truth, s, s + 1)), `second ${s}`).toBeLessThan(2.5);
  });

  test('at another tempo it goes on with what the render has of its clips', async () => {
    const notBeats = knob('eq', { highGain: -12 }, quick);
    const slow = ops.setTempo(notBeats, 100);
    expect([slow.tracks[0]!.playback, ops.isGuided(slow.tracks[0]!)]).toEqual(['exact', true]);
    const truth = await play(ops.setTempo(knob('eq', { highGain: -12 }, { ...song(short(1)), assets }), 100));
    const render = await quickly;
    expect(unlike(await play(slow, render), truth)).toBeLessThan(unlike(await play(editable(slow)), truth) / 2);
    expect(ops.setTempo(slow, 120).tracks[0]!.effects).toEqual(notBeats.tracks[0]!.effects);
    expect(apart(await play(ops.setTempo(slow, 120), render), await play(notBeats, render))).toBeLessThan(-100);
  });

  test('saved, opened, copied and frozen, it sounds the same', async () => {
    const render = await quickly, q = knob('eq', { highGain: -12 }, quick), out = await play(q, render);
    const file = validateProject({ ...structuredClone(q), format: 'openlab-project', version: 1 } as never);
    expect(await play(ops.withOriginals(file), render)).toEqual(out);
    const copy = ops.duplicateTrack(q, 't');
    expect(await play({ ...copy, tracks: [copy.tracks[1]!] }, render)).toEqual(out);
    // Freezing and stems play the track alone, before its fader.
    const [t] = q.tracks;
    expect(apart(louder(await play(ops.alone(q, ops.beforeFader(t!)), render, { includeMaster: false }), 0.8), out)).toBeLessThan(-120);
    expect(await play(q, render, { onlyTracks: ['t'] })).toEqual(out);
  });

  describe('in workers', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
    test('it comes out the same as in one go', async () => {
      const render = await theirs, late = fx('late', 'overdrive', {});
      const q: Project = { ...ops.addEffect(knob('room', { mix: 6 }), 't', late, 1) };
      const two = { ...q, tracks: [...q.tracks, audioTrack('other', [{ start: 1, duration: 4 }], { effects: [fx('amp', 'overdrive', {})] })] };
      const one = await likeChromium(() => play(two, render, { groups: 1 }));
      expect(apart(await play(two, render, { groups: 2 }), await play(two, render, { groups: 1 }))).toBeLessThan(-120);
      vi.stubGlobal('Worker', NodeWorker);
      vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(3);
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      started.length = 0;
      const out = await play(two, render, { workers: true });
      expect([warned.mock.calls, started.some((w) => w.url.includes('/soft/'))]).toEqual([[], true]);
      expect(apart(out, one)).toBeLessThan(-90);
    }, 60_000);
  });
});

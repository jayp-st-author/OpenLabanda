/** The processor that plays a changed effect on the original app's render, and the mixer around it. */
import { describe, expect, test } from 'vitest';
import { createGraph, type Graph } from '../src/engine/graph.ts';
import { createGuide } from '../src/engine/guide.ts';
import { renderProject } from '../src/engine/offline.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import * as ops from '../src/model/ops.ts';
import { lane, type Effect, type Project, type Region, type Track } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';
import { both } from './soft-kit.ts';

type Sides = Float32Array[];
const LATE = 2048;
/** How loud the difference between two sounds is against the second, in dB. */
function apart(a: Sides, b: Sides, from = 0, to = b[0]!.length): number {
  let [off, all] = [0, 1e-30];
  b.forEach((data, c) => { for (let i = Math.round(from); i < to; i++) { off += (a[c]![i]! - data[i]!) ** 2; all += data[i]! ** 2; } });
  return 10 * Math.log10(off / all + 1e-30);
}
/** Noise that comes and goes, different on both sides. */
const sound = (frames: number, seed = 1): Sides => [seed, seed + 50].map((s) => noise(frames, s).map((v, i) => v * 0.3 * (0.5 + 0.5 * Math.sin(i / 9000)) ** 2));
const louder = (x: Sides, by: number): Sides => x.map((data) => data.map((v) => v * by));

describe('the difference that a change makes', () => {
  /** What comes out for a render and our sound then, now and by itself, each `waits` frames early. */
  const guided = async (inputs: (Sides | null)[], waits: [number, number, number, number] = [0, 0, 0, 0]): Promise<Sides> => {
    const frames = Math.max(...inputs.map((x) => x?.[0]!.length ?? 0));
    const ctx = new OfflineAudioContext(2, frames + 8192, SR);
    await prepareWorklets(ctx);
    const guide = createGuide(ctx, waits.map((w) => w / SR) as typeof waits);
    expect(Math.round(guide.latency * SR)).toBe(LATE);
    inputs.forEach((x, i) => {
      if (!x) return;
      const early = x.map((data) => { const out = new Float32Array(frames + 8192); out.set(data, 4096 - waits[i]!); return out; });
      const source = new AudioBufferSourceNode(ctx, { buffer: audio(...early) });
      source.connect(guide.node, 0, i);
      source.start();
    });
    guide.node.connect(ctx.destination);
    const out = await ctx.startRendering();
    return [0, 1].map((c) => out.getChannelData(c).slice(4096 + LATE, 4096 + LATE + frames));
  };
  const one = (by = 1) => louder(sound(SR), by);
  const render = sound(SR, 7);

  test('nothing changes without one, to the last bits', async () => {
    expect(apart(await guided([render, one(), one(), null]), render)).toBeLessThan(-120);
    // Nor where neither of ours has any sound.
    expect(apart(await guided([render, null, null, null]), render)).toBeLessThan(-120);
    expect(apart(await guided([render, one(), one(), null], [0, 300, 1777, 1777]), render)).toBeLessThan(-120);
  });

  test('the render gets as much louder or softer as ours, on each side', async () => {
    for (const by of [0.5, 2, 3.9]) expect(apart(await guided([render, one(), one(by), null]), louder(render, by))).toBeLessThan(-60);
    const [left] = one(), [, right] = one(0.25);
    expect(apart(await guided([render, one(), [left!, right!], null]), [render[0]!, render[1]!.map((v) => v / 4)])).toBeLessThan(-60);
    expect(Math.max(...(await guided([render, one(), null, null])).flatMap((x) => [...x]).map(Math.abs))).toBeLessThan(1e-3);
  });

  test('where ours clearly match, the render is turned by as much as they are', async () => {
    expect(apart(await guided([render, one(), one(-0.5), null]), louder(render, -0.5))).toBeLessThan(-60);
    // One side alone, and an all-pass filter, which only shifts the phase.
    const [left] = one(), [, right] = one(-1);
    expect(apart(await guided([render, one(), [left!, right!], null]), [render[0]!, render[1]!.map((v) => -v)])).toBeLessThan(-60);
    const shifted = (x: Sides) => x.map((data) => { let [a, b] = [0, 0]; return data.map((v) => { b = 0.6 * (b - v) + a; a = v; return -b; }); });
    expect(apart(await guided([render, one(), shifted(one()), null]), shifted(render))).toBeLessThan(-35);
    // Two sounds that have nothing to do with each other say nothing about that.
    const out = await guided([render, one(), sound(SR, 3), null]);
    const both = out[0]!.reduce((sum, v, i) => sum + v * render[0]![i]!, 0), all = [out[0]!, render[0]!].map((x) => x.reduce((sum, v) => sum + v * v, 0));
    expect(both / Math.sqrt(all[0]! * all[1]!)).toBeGreaterThan(0.9);
  });

  test('a much louder one is as loud as it should be', async () => {
    for (const by of [5, -20]) expect(apart(await guided([one(), one(), one(by), null]), one(by))).toBeLessThan(-60);
  });

  test('what the render has nothing of comes from our own sound', async () => {
    const quiet = louder(render, 0);
    expect(apart(await guided([quiet, null, one(), null], [0, 40, 700, 700]), one())).toBeLessThan(-60);
    // But only once where it plays by itself.
    expect(apart(await guided([quiet, null, one(), one()], [0, 40, 700, 700]), one())).toBeLessThan(-60);
    expect(apart(await guided([quiet, one(), one(), one()], [0, 40, 700, 700]), one())).toBeLessThan(-120);
  });

  test('notches that wander elsewhere in the render don\'t make it louder', async () => {
    // Like a chorus: the sound and a copy a little later, by a time that swings.
    const hum = Float32Array.from({ length: 3 * SR }, (_, i) => [1, 2, 3, 4, 5, 6, 7].reduce((sum, h) => sum + 0.05 * Math.sin((2 * Math.PI * h * 331 * i) / SR), 0));
    const dry = [hum, hum], swept = (from: number): Sides => dry.map((x) => x.map((v, i) => {
      const at = i - 600 - 250 * Math.sin(i / 9000 + from), j = Math.floor(at);
      return v + 0.8 * ((x[j] ?? 0) + (at - j) * ((x[j + 1] ?? 0) - (x[j] ?? 0)));
    }));
    const [theirs, ours] = [swept(0), swept(2)], level = (x: Sides) => 10 * Math.log10(x.reduce((sum, d) => sum + d.reduce((a, v) => a + v * v, 0), 0));
    // Turned off, and swinging in another way.
    const off = level(await guided([theirs, ours, dry, null])) - level(dry), other = level(await guided([theirs, ours, swept(4), null])) - level(theirs);
    expect([Math.abs(off), Math.abs(other)].every((x) => x < 0.3), `${off} and ${other} dB`).toBe(true);
  });

  test('a moment that sounds the same stays as it is', async () => {
    const now = one();
    // The second half is five times as loud, on one side.
    now[0]!.forEach((_, i, x) => { if (i > SR / 2) x[i]! *= 5; });
    const out = await guided([render, one(), now, null]);
    expect(apart(out, render, 0, SR / 2 - 2048)).toBeLessThan(-120);
    const step = (x: Float32Array) => x.reduce((most, v, i) => Math.max(most, i ? Math.abs(v - x[i - 1]!) : 0), 0);
    expect(step(out[1]!)).toBeLessThanOrEqual(step(render[1]!) * 1.001);
  });

  test('a sound after nothing at all is the same as after silence', async () => {
    // In the workers, what has ended sends nothing. In the library of the tests, it sends zeros.
    const [ours, theirs] = await both(async () => {
      const ctx = new OfflineAudioContext(2, 2 * SR, SR), at = 30_100;
      await prepareWorklets(ctx);
      const guide = createGuide(ctx, [0, 0, 0, 0]);
      const play = (x: Sides, i: number, from: number) => { const source = new AudioBufferSourceNode(ctx, { buffer: audio(...x as Float32Array<ArrayBuffer>[]) }); source.connect(guide.node, 0, i); source.start(from / SR); };
      [render, one(), louder(sound(SR, 3), 0.5)].forEach((x, i) => { play(x.map((data) => data.slice(0, 500)), i, 0); play(x, i, at); });
      guide.node.connect(ctx.destination);
      const out = await ctx.startRendering();
      return [0, 1].map((c) => out.getChannelData(c).slice(at, at + 2 * LATE));
    });
    expect(apart(ours, theirs)).toBeLessThan(-120);
  });

  test('its windows can move while it plays', async () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    await prepareWorklets(ctx);
    const guide = createGuide(ctx, [0, 0, 0, 0]);
    [render, one(), one(0.5)].forEach((x, i) => { const source = new AudioBufferSourceNode(ctx, { buffer: audio(...x as Float32Array<ArrayBuffer>[]) }); source.connect(guide.node, 0, i); source.start(); });
    for (const [at, frame] of [[0, 0], [0.3, 200], [0.5, 77]] as const) guide.sync(at, at + frame / SR);
    guide.node.connect(ctx.destination);
    const out = await ctx.startRendering();
    expect(apart([0, 1].map((c) => out.getChannelData(c).slice(LATE)), louder(render, 0.5), 0, SR - LATE)).toBeLessThan(-60);
  });

  test('workers play the same', async () => {
    const [ours, theirs] = await both(() => guided([render, one(), louder(sound(SR, 3), 2), one(0.5)], [0, 128, 555, 555]));
    expect(apart(ours, theirs)).toBeLessThan(-140);
  });

  test('a broken sample is gone right away', async () => {
    const now = one();
    now[0]![5000] = NaN; now[1]![6000] = Infinity;
    const out = await guided([render, one(), now, null]);
    expect(out.every((x) => x.every(Number.isFinite))).toBe(true);
    expect(apart(out, render, 30_000)).toBeLessThan(-100);
  });

  test('silence costs next to nothing, and sounds the same as never having stopped', async () => {
    const gap = (x: Sides) => x.map((data) => { const out = new Float32Array(SR * 6); out.set(data); out.set(data, SR * 5); return out; });
    const out = await guided([gap(render), gap(one()), gap(one(0.5)), null]);
    expect(apart(out, gap(louder(render, 0.5)))).toBeLessThan(-60);
    expect(out.every((x) => x.subarray(SR * 2, SR * 4.9).every((v) => v === 0))).toBe(true);
    // What rings on far below what can be heard is silence too, and leaves the render alone.
    expect(await guided([render, one(3e-8), one(1e-8), null])).toEqual(await guided([render, null, null, null]));
  });
});

describe('a track with a changed effect', () => {
  const fx = (id: string, type: string, params: Effect['params']): Effect => ({ id, type, bypass: false, params });
  const open = (t: Track): Project => ops.withOriginals({
    ...song({ ...t, playback: 'exact', exact: { assetId: 'render' } }), assets: Object.fromEntries(['a', 'render'].map((id) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav' }])),
  });
  const gain = (id: string, value: number, type = 'gain'): Effect => fx(id, type, type === 'late' ? { frames: value } : { gain: value });
  const steady = open(audioTrack('t', [{ id: 'one', start: 0, duration: 4 }], { effects: [gain('g', 1), gain('l', 300, 'late')] }));
  const sounds = new Map([['a', audio(noise(4 * SR, 1), noise(4 * SR, 2))], ['render', audio(noise(4 * SR, 3), noise(4 * SR, 4))]]);
  const set = (value: number, from = steady) => ops.updateEffect(from, 't', 'g', { params: { gain: value } });
  const strip = (g: Graph) => g.strips.get('t')!;

  test('turning a knob on only moves the effect as it is now', async () => {
    const deps = standIns(), graph = await createGraph(new OfflineAudioContext(2, SR, SR), steady, sounds, { deps });
    const before = strip(graph);
    graph.update(set(0.5));
    const first = strip(graph);
    expect([first === before, first.chains.map((c) => !!c.was)]).toEqual([false, [true, false]]);
    expect(first.latency).toBeCloseTo((300 + LATE) / SR, 9);
    const now = first.effect('g');
    deps.sets.length = 0;
    for (const v of [0.6, 0.7]) graph.update(set(v));
    expect([strip(graph) === first, first.effect('g') === now, deps.sets.map((s) => s[1])]).toEqual([true, true, [0.6, 0.7]]);
    expect(first.chains[0]!.chain.node('g')).not.toBe(now);
    // Back where it was, the render plays by itself again.
    graph.update(set(1));
    expect([strip(graph) === first, strip(graph).chains.length, strip(graph).latency]).toEqual([false, 0, 0]);
    graph.update(ops.updateEffect(set(0.5), 't', 'l', { bypass: true }));
    expect(strip(graph).latency).toBeCloseTo((300 + LATE) / SR, 9);
    graph.dispose();
  });

  test('a render works out what is the same before the change only once', async () => {
    const chains = async (p: Project, render = true) => {
      const graph = await createGraph(new OfflineAudioContext(2, SR, SR), p, sounds, { deps: standIns(), render });
      const out = strip(graph).chains.map(({ chain, was, after }) => [['g', 'l'].filter((id) => chain.node(id)).join(''), !!was, Math.round(after * SR)]);
      return graph.dispose(), out;
    };
    const late = ops.updateEffect(steady, 't', 'l', { params: { frames: 200 } });
    expect(await chains(late)).toEqual([['g', false, 0], ['l', true, 0], ['l', false, 0]]);
    expect(await chains(late, false)).toEqual([['gl', true, 0], ['gl', false, 0]]);
    expect(await chains(set(0.5))).toEqual([['gl', true, 0], ['gl', false, 0]]);
    // Not when automation moves it in another way, or when the dry sound joins in at the end.
    expect((await chains(ops.setAutomation(late, 't', lane.effect('g', 'gain'), [{ time: 0, value: 1 }]))).length).toBe(2);
    expect((await chains(ops.editTrack(late, 't', (t) => ({ ...t, fxMix: 0.5 })))).length).toBe(2);
  });

  test('it sounds the same wherever playing begins, and however late other tracks are', async () => {
    const q = ops.setAutomation(steady, 't', lane.effect('g', 'gain'), Array.from({ length: 16 }, (_, i) => ({ time: i / 4, value: i % 2 ? 2 : 0.2 })));
    const other = ops.addTrack(q, audioTrack('late', [], { effects: [gain('x', 5000, 'late')] }));
    const play = async (p: Project, frame: number, from = 0) => {
      const ctx = new OfflineAudioContext(2, 4 * SR, SR), graph = await createGraph(ctx, p, sounds, { deps: standIns() });
      graph.schedule(from, frame / SR);
      const late = frame + Math.round(graph.latency * SR) - Math.round(from * SR), out = await ctx.startRendering();
      graph.dispose();
      return [0, 1].map((c) => out.getChannelData(c).slice(late + 1.5 * SR, late + 2.5 * SR));
    };
    const usual = await play(q, 0);
    for (const [p, frame, from] of [[q, 128], [q, 12_345], [q, 0, 0.7], [other, 0]] as const) expect(apart(await play(p, frame, from), usual), `${frame} ${from}`).toBeLessThan(-90);
  });

  test('it stays in time with the other tracks, whichever way is longer', async () => {
    const deps = standIns, late = (id: string, frames: number) => gain(id, frames, 'late');
    const render = sounds.get('render')!;
    for (const q of [set(0.5), ops.addEffect(set(0.5), 't', late('more', 700), 0), ops.updateEffect(set(0.5), 't', 'l', { bypass: true })]) {
      const out = await renderProject(q, sounds, { deps: deps(), start: 0, end: 4, tail: 0 });
      const half = [0, 1].map((c) => render.getChannelData(c).map((v) => v / 2));
      expect(apart([0, 1].map((c) => out.getChannelData(c)), half, 0, 3.9 * SR)).toBeLessThan(-60);
    }
  });

  test('our own sound joins in where the render has nothing', async () => {
    const q = ops.addRegion(set(0.5), 't', { ...steady.tracks[0]!.regions[0]!, id: 'new', start: 5, duration: 2, gain: 0.5 } as Region);
    const out = await renderProject(q, sounds, { deps: standIns(), start: 0, end: 7, tail: 0 });
    const own = [0, 1].map((c) => sounds.get('a')!.getChannelData(c).map((v) => v / 4).subarray(0, 2 * SR));
    expect(apart([0, 1].map((c) => out.getChannelData(c).subarray(5 * SR)), own, 0.05 * SR, 1.9 * SR)).toBeLessThan(-50);
  });

  test('a key played by hand is heard once, and right away', async () => {
    const deps = standIns(), keys = open(midiTrack('t', [], {}, { effects: [gain('g', 1)] }));
    const ctx = new OfflineAudioContext(2, SR, SR);
    const graph = await createGraph(ctx, set(0.5, keys), new Map([['render', audio(new Float32Array(SR))]]), { deps });
    graph.schedule(0, 0);
    expect(graph.noteOn('t', 64, 0.25)).toBe(true);
    const out = (await ctx.startRendering()).getChannelData(0);
    expect([out[1000], out[SR / 2]]).toEqual([expect.closeTo(0.25, 5), expect.closeTo(0.25, 5)]);
  });
});

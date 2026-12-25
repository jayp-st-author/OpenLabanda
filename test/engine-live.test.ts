/** Changing the song while it plays, on an offline context that is paused half-way. */
import { describe, expect, test, vi } from 'vitest';
import { buildChain } from '../src/effects/chain.ts';
import { createGraph, type EffectChain, type Graph } from '../src/engine/graph.ts';
import type { AudioRegion, Project, Track } from '../src/model/types.ts';
import { lane } from '../src/model/types.ts';
import { newMastering, sliceRegion, soundSignature, withOriginals } from '../src/model/ops.ts';
import { audio, audioTrack, midiTrack, song, SR, standIns } from './engine-kit.ts';

const LENGTH = 1.5;
const CHANGE = 0.5;
const one = () => new Map([['one', audio(new Float32Array(3 * SR).fill(1))]]);
const clip = { assetId: 'one', duration: 3 };
const effect = (gain: number, id = 'g') => ({ id, type: 'gain', bypass: false, params: { gain } });

/** Plays `p`, calls `change` at 0.5 s, and returns the left side. */
async function play(p: Project, change: (g: Graph) => unknown, sounds = one(), real = {}): Promise<Float32Array> {
  for (;;) {
    const ctx = new OfflineAudioContext(2, LENGTH * SR, SR);
    const graph = await createGraph(ctx, p, sounds, { deps: { ...standIns(), ...real } });
    graph.schedule(0, 0, Infinity, LENGTH);
    let paused = false;
    ctx.suspend(CHANGE).then(async () => {
      paused = true;
      await change(graph);
      await ctx.resume();
    }).catch(() => {});
    const out = await ctx.startRendering();
    // Under Node a busy computer can miss the pause.
    if (!paused) continue;
    const data = new Float32Array(out.length);
    out.copyFromChannel(data, 0);
    return data;
  }
}
const edit = (change: Partial<Track>) => (g: Graph) => g.update({ ...g.project, tracks: g.project.tracks.map((t, i) => (i ? t : { ...t, ...change })) });
const before = (d: Float32Array) => d[Math.round(0.49 * SR)];
const after = (d: Float32Array) => d[Math.round(0.9 * SR)];
const range = (d: Float32Array, from: number, to: number) => {
  const part = d.subarray(Math.round(from * SR), Math.round(to * SR));
  return [part.reduce((a, b) => Math.min(a, b)), part.reduce((a, b) => Math.max(a, b))];
};

describe('levels', () => {
  const base = song(audioTrack('t', [clip], { effects: [effect(0.5)] }));
  test.each<[string, Partial<Track>, number]>([
    ['volume', { volume: 0.5 }, 0.25],
    ['pan', { pan: 1 }, 0],
    ['mute', { muted: true }, 0],
    ['wet/dry', { fxMix: 0 }, 1],
    ['an effect setting', { effects: [effect(0.25)] }, 0.25],
    ['an effect less', { effects: [] }, 1],
    ['an effect bypassed and one added', { effects: [effect(0.5), effect(0.5, 'h')] }, 0.25],
    ['volume automation', { automation: { volume: [{ time: 0, value: 0 }, { time: 1.8, value: 1 }] } }, 0.125],
    ['wet/dry automation', { automation: { fxMix: [{ time: 0, value: 0 }, { time: 1.8, value: 1 }] } }, 0.75],
  ])('%s', async (_, change, want) => {
    const d = await play(base, edit(change));
    expect([before(d), after(d)]).toEqual([0.5, expect.closeTo(want, 3)]);
  });

  test('taking automation away returns to the fader', async () => {
    const t = audioTrack('t', [clip], { volume: 0.3, automation: { volume: [{ time: 0, value: 0.8 }] } });
    const d = await play(song(t), edit({ automation: {} }));
    expect([before(d), after(d)]).toEqual([expect.closeTo(0.8, 5), expect.closeTo(0.3, 5)]);
  });

  test('solo and unsolo in one go, and the master', async () => {
    const p = song(audioTrack('t', [clip]), audioTrack('u', [clip], { volume: 0.5 }));
    const d = await play(p, (g) => {
      edit({ muted: true })(g);
      edit({ muted: false })(g);
      g.update({ ...g.project, masterVolume: 0.5, tracks: g.project.tracks.map((t) => ({ ...t, solo: t.id === 'u' })) });
    });
    expect([before(d), after(d)]).toEqual([1.5, expect.closeTo(0.25, 5)]);
  });

  test('a bus appears, changes its return and goes', async () => {
    const bus = { id: 'b', name: 'B', returnLevel: 0.5, effects: [] };
    const p = song(audioTrack('t', [clip], { sends: [{ busId: 'b', level: 0.5 }], automation: { [lane.send('b')]: [{ time: 0, value: 0.4 }] } }));
    expect(after(await play(p, (g) => g.update({ ...g.project, buses: [bus] })))).toBeCloseTo(1.2, 4);
    const withBus = { ...p, buses: [bus] };
    expect(after(await play(withBus, (g) => g.update({ ...g.project, buses: [{ ...bus, returnLevel: 1 }] })))).toBeCloseTo(1.4, 4);
    expect(after(await play(withBus, (g) => g.update({ ...g.project, buses: [{ ...bus, effects: [effect(2)] }] })))).toBeCloseTo(1.4, 4);
    expect(after(await play(withBus, (g) => g.update({ ...g.project, buses: [] })))).toBeCloseTo(1, 4);
  });
});

describe('buses while playing', () => {
  const late = { id: 'l', type: 'late', bypass: false, params: { frames: 4000 } };
  const bus = (effects: ReturnType<typeof effect>[] | [typeof late], returnLevel = 0.5) => ({ id: 'b', name: 'B', returnLevel, effects });
  const t = audioTrack('t', [clip], { sends: [{ busId: 'b', level: 1 }] });
  /** The biggest step between two samples. */
  const jump = (d: Float32Array) => d.subarray(Math.round(0.2 * SR)).reduce((m, v, i, all) => Math.max(m, i ? Math.abs(v - all[i - 1]!) : 0), 0);

  test('a new track leaves no hole, however late the buses are', async () => {
    const d = await play({ ...song(t), buses: [bus([late])] }, (g) => g.update({ ...g.project, tracks: [t, audioTrack('n')] }));
    for (const v of range(d, 0.2, LENGTH)) expect(v).toBeCloseTo(1.5, 5);
  });

  test('one that goes, changes its effects or joins does so without a click', async () => {
    const p = { ...song(t), buses: [bus([])] };
    const gone = await play(p, (g) => g.update({ ...g.project, buses: [] }));
    expect([before(gone), after(gone)]).toEqual([1.5, 1]);
    expect(jump(gone)).toBeLessThan(0.01);
    const changed = await play(p, (g) => g.update({ ...g.project, buses: [bus([effect(1)])] }));
    for (const v of range(changed, 0.2, LENGTH)) expect(v).toBeCloseTo(1.5, 2);
    const joined = await play({ ...p, buses: [] }, (g) => g.update({ ...g.project, buses: [bus([])] }));
    expect([before(joined), after(joined)]).toEqual([1, 1.5]);
    expect(jump(joined)).toBeLessThan(0.01);
    const unsent = await play(p, edit({ sends: [] }));
    expect([after(unsent), jump(unsent) < 0.01]).toEqual([1, true]);
  });
});

describe('stretched clips while playing', () => {
  const fast = { ...clip, playbackRate: 1.5, preservePitch: true };

  test('a split and a trim need nothing new; a longer clip gets a longer copy', async () => {
    const deps = standIns();
    const stretched = vi.fn(deps.stretched);
    const t = audioTrack('t', [{ ...fast, duration: 0.6 }]);
    const sounds = new Map([['one', audio(new Float32Array(30 * SR).fill(1))]]);
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), song(t), sounds, { deps: { ...deps, stretched } });
    expect(stretched.mock.calls.map(([, s]) => [s.from, s.to])).toEqual([[0, 2 * SR]]);
    const r = t.regions[0] as AudioRegion;
    const change = async (regions: AudioRegion[]) => { edit({ regions })(graph); await graph.prepare(); };
    await change([...sliceRegion(r, 0, 0.3), ...sliceRegion(r, 0.3, 1)] as AudioRegion[]);
    await change(sliceRegion(r, 0.1, 0.5) as AudioRegion[]);
    expect(stretched).toHaveBeenCalledTimes(1);
    await change([{ ...r, duration: 10 }]);
    expect(stretched.mock.calls.slice(1).map(([, s]) => [s.from, s.to])).toEqual([[0, 16 * SR]]);
  });
});

test('a key sounds on a track that plays its original render, and the notes of its clips don\'t', async () => {
  const deps = standIns();
  const k = midiTrack('k', [{ start: 0, duration: 4, pitch: 1, velocity: 1 }], {}, { playback: 'exact', exact: { assetId: 'one' } });
  const graph = await createGraph(new OfflineAudioContext(2, SR, SR), song(k, audioTrack('t')), one(), { deps });
  const run = graph.schedule(0, 0, Infinity, 0.5);
  expect([graph.noteOn('k', 64, 0.5), graph.noteOn('t', 64, 0.5), graph.keysHeld]).toEqual([true, false, true]);
  run.advance(1);
  graph.noteOff('k', 64);
  expect([deps.played.map((n) => n.pitch), graph.keysHeld]).toEqual([[64], false]);
});

test('an instrument hears about a new setting, a changed one and one that is gone, not about the rest', async () => {
  const deps = standIns();
  const track = (params: Record<string, number>) => midiTrack('k', [], {}, { instrument: { id: 'dc', params } });
  const graph = await createGraph(new OfflineAudioContext(2, SR, SR), song(track({ same: 1, other: 1, gone: 1 })), one(), { deps });
  graph.update(song(track({ same: 1, other: 2, fresh: 3 })));
  expect(deps.sets.map(([key, value]) => [key, value])).toEqual([['other', 2], ['gone', undefined], ['fresh', 3]]);
});

describe('finished mix and mastering', () => {
  const LATE = 6 * 128;
  const DELAY = 44;
  // Rises steadily, so every sample tells its place.
  const ramp = new Float32Array(3 * SR).map((_, i) => 0.5 + i / (6 * SR));
  const sounds = () => new Map([...one(), ['mix', audio(ramp)]]);
  const late = { id: 'l', type: 'late', bypass: false, params: { frames: LATE } };
  const plain = song(audioTrack('t', [clip], { volume: 0.75, effects: [late] }));
  const original: Project = { ...plain, exactMix: { assetId: 'mix', delay: DELAY / SR, masterVolume: 1, signature: soundSignature(plain) } };
  const louder: Project = { ...original, tracks: original.tracks.map((t) => ({ ...t, volume: 0.8 })) };
  const mixAt = (d: Float32Array, from: number, to: number) => {
    for (let i = Math.round(from * SR); i < to * SR; i++) if (d[i] !== ramp[i - LATE + DELAY]) return false;
    return true;
  };

  test('play from zero includes the mix before beat one, with no duplicate at a loop join', async () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const g = await createGraph(ctx, original, sounds(), { deps: standIns() });
    const at = 0.05;
    g.schedule(0, at, 0.4);
    g.schedule(0, at + 0.4, 0.4);
    const left = (await ctx.startRendering()).getChannelData(0);
    const first = Math.round(at * SR) + LATE - DELAY;
    const join = Math.round((at + 0.4) * SR) + LATE;
    expect(left[first - 1]).toBe(0);
    expect(left.subarray(first, join).every((s, i) => s === ramp[i])).toBe(true);
    expect(left[join]).toBe(ramp[DELAY]);
    g.dispose();
  });

  test('an edit changes over to the tracks and undoing it changes back, without a gap', async () => {
    const away = await play(original, (g) => g.update(louder), sounds());
    expect(mixAt(away, 0.1, 0.499)).toBe(true);
    expect(after(away)).toBeCloseTo(0.8, 5);
    expect(range(away, 0.45, 0.9)[0]).toBeGreaterThan(0.57);
    const back = await play(louder, (g) => g.update(original), sounds());
    expect(before(back)).toBeCloseTo(0.8, 5);
    expect(mixAt(back, 0.52, LENGTH)).toBe(true);
    expect(range(back, 0.45, 0.9)[0]).toBeGreaterThan(0.57);
  });

  test('undoing an edit that changed the timing brings the mix back in the right place', async () => {
    const quick = { ...original, tracks: original.tracks.map((t) => ({ ...t, effects: [] })) };
    const d = await play(quick, (g) => g.update(original), sounds());
    expect(before(d)).toBe(0.75);
    expect(mixAt(d, 0.6, LENGTH)).toBe(true);
    expect(range(d, 0.45, 0.9)[0]).toBeGreaterThan(0.57);
  });

  test('the master volume scales the mix, and a mix that arrives late takes over', async () => {
    const d = await play(original, (g) => g.update({ ...original, masterVolume: 0.5 }), sounds());
    expect(d[SR]).toBeCloseTo(ramp[SR - LATE + DELAY]! / 2, 6);
    const some = one();
    const waited = await play(original, (g) => { some.set('mix', audio(ramp)); return g.prepare(); }, some);
    expect(before(waited)).toBeCloseTo(0.75, 5);
    expect(mixAt(waited, 0.6, LENGTH)).toBe(true);
  });

  test('mastering goes in and out without a gap', async () => {
    const p = song(audioTrack('t', [clip]));
    const mastered = { ...p, mastering: { ...newMastering('loud'), bypass: true } };
    for (const [from, to] of [[p, mastered], [mastered, p]] as const) {
      const d = await play(from, (g) => g.update(to));
      const [lo, hi] = range(d, 0.1, LENGTH) as [number, number];
      expect(lo).toBeGreaterThan(0.995);
      expect(hi).toBeLessThan(1.005);
    }
    const on = await play(mastered, (g) => g.update({ ...mastered, mastering: { ...mastered.mastering, bypass: false } }));
    expect(before(on)).toBe(1);
    expect(after(on)).not.toBeCloseTo(1, 2);
  });
});

describe('effects know the time', () => {
  const late = (frames: number) => ({ id: 'l', type: 'late', bypass: false, params: { frames } });
  const bus = (id: string) => ({ id, name: id, returnLevel: 1, effects: [effect(1, id)] });
  async function open(p: Project) {
    const deps = standIns();
    // Pitch correction that takes 100 samples.
    const createAutoPitch: typeof deps.createAutoPitch = (ctx, s) => Object.assign(deps.createAutoPitch(ctx, s), { latency: 100 / SR });
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), p, one(), { deps: { ...deps, createAutoPitch } });
    /** What was said since the last look, in samples. */
    const heard = () => deps.syncs.splice(0).map(([id, at, time]) => [id, Math.round(at * SR), Math.round(time * SR)]);
    return { graph, deps, heard };
  }

  test('each run tells tracks and buses when the song reaches them', async () => {
    const autoPitch = { bypass: false } as Track['autoPitch'];
    const p = { ...song(audioTrack('t', [clip], { effects: [effect(1)], autoPitch }), audioTrack('u', [clip], { effects: [late(768)] })), buses: [bus('b')] };
    const { graph, heard } = await open(p);
    const first = graph.schedule(1, 0.5, 2);
    const half = SR / 2;
    expect(heard()).toEqual([['g', half + 768, SR], ['l', half, SR], ['b', half + 768, SR]]);
    graph.schedule(0, first.end, 2);
    expect(heard()).toEqual([['g', half + SR + 768, 0], ['l', half + SR, 0], ['b', half + SR + 768, 0]]);
  });

  test('a restarted track, a new bus and a changed delay are told again; a fader is not', async () => {
    const p = { ...song(audioTrack('t', [clip], { effects: [effect(1)] })), buses: [bus('b')] };
    const { graph, heard } = await open(p);
    graph.schedule(1, 0);
    heard();
    const soon = Math.round(0.03 * SR);
    edit({ volume: 0.5 })(graph);
    expect(heard()).toEqual([]);
    edit({ regions: [] })(graph);
    expect(heard()).toEqual([['g', soon, SR + soon]]);
    graph.update({ ...graph.project, buses: [bus('b'), bus('c')] });
    expect(heard()).toEqual([['c', soon, SR + soon]]);
    edit({ effects: [late(768)] })(graph);
    expect(heard().sort()).toEqual([['b', soon + 768, SR + soon], ['c', soon + 768, SR + soon], ['l', soon, SR + soon]]);
  });

  test('automated settings arrive in the order of time, piece after piece', async () => {
    const ramp = [{ time: 0, value: 0 }, { time: 2, value: 1 }];
    const automation = { [lane.effect('g', 'gain')]: ramp, [lane.effect('g', 'other')]: ramp };
    const { graph, deps } = await open(song(audioTrack('t', [clip], { effects: [effect(1)], automation })));
    const run = graph.schedule(0, 0, Infinity, 0.3);
    run.advance(0.7);
    const times = deps.sets.map(([, , at]) => at!);
    expect(times.length).toBeGreaterThan(130);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('plans that no longer hold', () => {
  const key = lane.effect('g', 'gain');
  const flat = (value: number) => ({ [key]: [{ time: 0, value }] });
  const rising = { [key]: [{ time: 0, value: 0.2 }, { time: 1, value: 1 }] };
  const base = song(audioTrack('t', [clip], { effects: [effect(0.5)], automation: rising }));

  test('an effect follows its new automation, or its knob when there is none left', async () => {
    const other = await play(base, edit({ automation: flat(0.3) }));
    expect(before(other)).toBeCloseTo(0.592, 1);
    for (const v of range(other, 0.55, LENGTH)) expect(v).toBeCloseTo(0.3, 5);
    const none = await play(base, edit({ automation: {} }));
    for (const v of range(none, 0.51, LENGTH)) expect(v).toBeCloseTo(0.5, 5);
  });

  // Skipped for as long as the real chain can't take anything back.
  const chain: EffectChain = buildChain(new OfflineAudioContext(1, 1, SR), [], 1, { bpm: 120 });
  test.skipIf(!chain.cancel)('so does a real one', async () => {
    const low = lane.effect('q', 'lowGain');
    const effects = [{ id: 'q', type: 'three-band-eq', bypass: false, params: { lowGain: 0 } }];
    const p = song(audioTrack('t', [clip], { effects, automation: { [low]: [{ time: 0, value: 12 }, { time: 1.5, value: 18 }] } }));
    const none = await play(p, edit({ automation: {} }), one(), { buildChain });
    expect(before(none)).toBeGreaterThan(4);
    for (const v of range(none, 0.8, LENGTH)) expect(v).toBeCloseTo(1, 2);
    const other = await play(p, edit({ automation: { [low]: [{ time: 0, value: 6 }] } }), one(), { buildChain });
    for (const v of range(other, 0.8, LENGTH)) expect(v).toBeCloseTo(10 ** (6 / 20), 2);
  });

  test('another knob of an automated effect moves without holding the automation up', async () => {
    const effects = [{ ...effect(0.5), params: { gain: 0.5, other: 1 } }];
    const deps = standIns();
    const ctx = new OfflineAudioContext(2, SR, SR);
    const graph = await createGraph(ctx, base, one(), { deps });
    graph.schedule(0, 0);
    deps.sets.length = 0;
    edit({ volume: 0.5 })(graph);
    expect([deps.cancels, deps.sets]).toEqual([[], []]);
    edit({ effects })(graph);
    expect(deps.sets[0]).toEqual(['other', 1, undefined]);
    // Only from a moment ahead, where the new steps take over.
    expect(Math.min(...deps.cancels.map(([, at]) => at))).toBeCloseTo(0.03, 6);
    expect(deps.sets[1]).toEqual(['gain', expect.closeTo(0.224, 3), expect.closeTo(0.03, 4)]);
    expect(deps.sets.length).toBeGreaterThan(90);
  });

  test('stopping forgets what tracks and buses were told, each from when the sound would reach it', async () => {
    const late = { id: 'l', type: 'late', bypass: false, params: { frames: 35 * 128 } };
    const bus = { id: 'b', name: 'B', returnLevel: 1, effects: [effect(1, 'b')] };
    const deps = standIns();
    const p = { ...song(audioTrack('t', [clip], { effects: [effect(1)] }), audioTrack('u', [clip], { effects: [late] })), buses: [bus] };
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), p, one(), { deps });
    graph.schedule(0, 0).stop(0.5);
    const near = (at: number) => expect.closeTo(at, 6), after = 0.5 + (35 * 128) / SR;
    expect(deps.cancels).toEqual([['g', near(after)], ['l', near(0.5)], ['b', near(after)]]);
  });

  test('a lap already planned is announced again after an automation edit', async () => {
    const deps = standIns();
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), base, one(), { deps });
    graph.schedule(0.5, 0, 1);
    graph.schedule(0.5, 0.5, 1);
    deps.syncs.length = 0;
    edit({ automation: flat(0.3) })(graph);
    expect(deps.syncs).toEqual([['g', 0, 0.5], ['g', 0.5, 0.5]]);
  });
});

describe('content', () => {
  test('editing a clip elsewhere goes unheard', async () => {
    const t = audioTrack('t', [clip]);
    const d = await play(song(t), edit({ regions: [{ ...t.regions[0]!, name: 'renamed' }, { ...t.regions[0]!, id: 'x', start: 2 }] }));
    const [lo, hi] = range(d, 0, LENGTH) as [number, number];
    expect(lo).toBeGreaterThan(0.995);
    expect(hi).toBeLessThan(1.005);
  });

  test('a moved clip plays from its new place, a deleted track stops, a new one joins in', async () => {
    const t = audioTrack('t', [clip]);
    const moved = await play(song(t), edit({ regions: [{ ...t.regions[0]!, start: 1 }] }));
    expect([before(moved), after(moved), moved[Math.round(1.1 * SR)]]).toEqual([1, 0, 1]);
    expect(after(await play(song(t), (g) => g.update({ ...g.project, tracks: [] })))).toBe(0);
    expect(after(await play(song(t), (g) => g.update({ ...g.project, tracks: [t, audioTrack('n', [clip])] })))).toBe(2);
  });

  test('changing the effects of a playing track leaves no hole', async () => {
    const d = await play(song(audioTrack('t', [clip], { effects: [effect(1)] })), edit({ effects: [effect(1), effect(1, 'h')] }));
    expect(range(d, 0.1, LENGTH)[0]).toBeGreaterThan(0.7);
  });

  test('a held note is picked up again after an edit', async () => {
    const t = midiTrack('k', [{ start: 0, duration: 3, pitch: 60, velocity: 0.5 }]);
    const d = await play(song(t), edit({ regions: [{ ...t.regions[0]!, name: 'x' }] }));
    // The stand-in ignores stopAll, so the note is there twice.
    expect(after(d)).toBe(1);
  });

  test('audio that arrives late joins in place, stretched or not', async () => {
    const stretch: Partial<AudioRegion> = { playbackRate: 1.5, preservePitch: true };
    for (const [change, want] of [[{}, 1], [stretch, 1.5]] as const) {
      const sounds = new Map<string, AudioBuffer>();
      const d = await play(song(audioTrack('t', [{ ...clip, ...change }])), (g) => {
        sounds.set('one', one().get('one')!);
        return g.prepare();
      }, sounds);
      expect([before(d), after(d)]).toEqual([0, want]);
    }
  });

  test('switching between the original render and the editable version', async () => {
    const t = audioTrack('t', [clip], { effects: [effect(0.5)], exact: { assetId: 'one' }, playback: 'exact' });
    const d = await play(song(t), edit({ playback: 'editable' }));
    expect([before(d), after(d)]).toEqual([1, 0.5]);
  });

  test('an edited clip of an original render plays its new sound, and the render goes on around it without a hole', async () => {
    const [a, b] = [{ ...clip, id: 'a', duration: 1 }, { ...clip, id: 'b', start: 1, offset: 1, duration: 2 }];
    const { tracks: [t] } = withOriginals(song(audioTrack('t', [a, b], { effects: [effect(0.5)], exact: { assetId: 'one' }, playback: 'exact' })));
    const louder = (gain: number) => edit({ regions: [t!.regions[0]!, { ...t!.regions[1]!, gain } as AudioRegion] });
    // One edit, or a drag with one after another, each heard before the next.
    for (const gains of [[1.5], [1.2, 1.4, 1.5]]) {
      const d = await play(song(t!), (g) => { for (const gain of gains) louder(gain)(g); });
      expect(range(d, 0.1, 0.98).map((v) => +v.toFixed(2))).toEqual([expect.closeTo(1, 0), 1]);
      expect(range(d, 0.1, 0.98)[0]).toBeGreaterThan(0.7);
      expect(range(d, 1.01, LENGTH).map((v) => +v.toFixed(4))).toEqual([0.75, 0.75]);
    }
    // Taken back, all of it is the render again.
    const back = await play(song(t!), (g) => { louder(2)(g); g.update(song(t!)); });
    expect(range(back, 0.6, LENGTH)).toEqual([1, 1]);
  });

  test('an effect that delays its track keeps everything together', async () => {
    const late = { id: 'l', type: 'late', bypass: false, params: { frames: 2000 } };
    const d = await play(song(audioTrack('t', [clip]), audioTrack('u', [clip])), edit({ effects: [late] }));
    expect([before(d), after(d)]).toEqual([2, expect.closeTo(2, 4)]);
  });
});

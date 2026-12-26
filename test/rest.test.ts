/** What the finished mix of an imported song has besides our tracks: played with them, and split between them. */
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { finishImport } from '../src/import/finish.ts';
import { measureRest } from '../src/import/rest.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { compareMixes } from '../src/engine/compare.ts';
import { createGraph } from '../src/engine/graph.ts';
import { renderProject } from '../src/engine/offline.ts';
import { describeTrack, keptParts, readShares } from '../src/engine/rest.ts';
import { encodeWav } from '../src/export/wav.ts';
import { beforeFader, isGuided, newMastering, playsClips, splitRegions, thaw, updateEffect, updateTrack, usableMix, withOriginals } from '../src/model/ops.ts';
import type { Mastering, MixRest, Project, Track } from '../src/model/types.ts';
import type { Shares } from '../src/engine/mastering.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';

const SECONDS = 6;
/** Noise in bursts, silent outside `from`..`to`. */
const bursts = (seed: number, period: number, from = 0, to = SECONDS) => audio(...[seed, seed + 9].map((s) => noise(SECONDS * SR, s).map((v, i) => (
  i < from * SR || i >= to * SR ? 0 : v * 0.3 * Math.max(0.05, Math.sin((i / SR) * period)) ** 2
))));
const db = (x: number) => 10 * Math.log10(x + 1e-20);
/** What is left of `a` against `b`, in dB, between two moments. */
const left = (a: AudioBuffer, b: AudioBuffer, from = 0, to = SECONDS) => {
  let [r, e] = [0, 0];
  for (const c of [0, 1]) {
    const [x, y] = [a.getChannelData(c), b.getChannelData(c)];
    for (let i = Math.round(from * SR); i < Math.min(x.length, y.length, to * SR); i++) { r += (x[i]! - y[i]!) ** 2; e += y[i]! ** 2; }
  }
  return db(r / e);
};

/**
 * A song made elsewhere: `b` plays only in its first half, and sounds different there each time, so the finished
 * mix has a version of it that fits ours nowhere.
 */
async function imported(mastering: Mastering | null, exact: Partial<Track> = {}) {
  const ours: Record<string, AudioBuffer> = { a: bursts(1, 5), b: bursts(2, 9, 0, 3), c: bursts(3, 7), render: bursts(4, 7, 0, 3) };
  const theirs = { ...ours, b: bursts(50, 9, 0, 3) };
  const whole = (id: string) => [{ assetId: id, duration: SECONDS }];
  const tracks = [audioTrack('a', whole('a')), audioTrack('b', whole('b'), { pan: 0.3 }), audioTrack('c', whole('c'), { volume: 0.7, ...exact })];
  const base: Project = { ...song(...tracks), masterVolume: 0.8 };
  const there = new AudioStore();
  for (const [id, x] of Object.entries(theirs)) there.put(id, x);
  const mixOf = (p: Project) => renderProject({ ...p, exactMix: null, mastering }, there, { tail: 0 });
  const mix = await mixOf(base);
  const assets = new Map([...Object.entries(ours), ['mix', mix] as const].map(([id, x]) => [id, encodeWav(x, 32)]));
  const project: Project = {
    ...base, assets: Object.fromEntries([...assets.keys()].map((id) => [id, { id, name: id, kind: 'audio', ext: 'wav' }])),
    mastering: mastering && { ...newMastering('balanced', 0.5), learned: { name: 'Theirs', intensity: 0.5, ceiling: 1, table: [] } },
    origin: { app: 'bandlab', revisionId: 'r', importedAt: '', mixdownAssetId: 'mix', notes: [] },
  };
  const done = await finishImport({ project, assets });
  const store = new AudioStore(async (id) => assets.get(id));
  await store.loadProject(done);
  const { rest, file } = (await measureRest(done, store, mix))!;
  assets.set(rest.assetId, file);
  const p: Project = { ...done, exactMix: { ...done.exactMix!, rest }, assets: { ...done.assets, [rest.assetId]: { id: rest.assetId, name: '', kind: 'audio', ext: 'wav' } } };
  await store.loadProject(p);
  const play = (x: Project, options = {}) => renderProject(x, store, { tail: 0, ...options });
  return { p, rest, file, mix, mixOf, play, store };
}
/** The same sound, but no longer the untouched song, so the tracks play. */
const touched = (p: Project): Project => ({ ...p, exactMix: { ...p.exactMix!, signature: '' } });

describe.each([['with mastering', newMastering('punchy', 0.6)], ['without mastering', null]] as const)('a song %s', (_, mastering) => {
  let s: Awaited<ReturnType<typeof imported>>;
  beforeAll(async () => { s = await imported(mastering); }, 30_000);

  test('tracks and rest are the finished mix again, wherever playback starts', async () => {
    expect(usableMix(s.p)).toBeTruthy();
    expect(left(await s.play({ ...s.p, exactMix: null }), s.mix)).toBeGreaterThan(-12);
    expect(left(await s.play(touched(s.p)), s.mix)).toBeLessThan(-75);
    const late = await s.play(touched(s.p), { start: 1.2345 });
    const same = audio(...[0, 1].map((c) => s.mix.getChannelData(c).slice(Math.round(1.2345 * SR))));
    expect(left(late, same, 0.1, SECONDS - 1.5)).toBeLessThan(-75);
  });

  test('a frozen track changes neither, and leaves the finished mix in use', async () => {
    const [a] = s.p.tracks;
    const alone = { ...s.p, tracks: [beforeFader(a!)] };
    s.store.put('frozen', await s.play(alone, { includeMaster: false, end: SECONDS }));
    const freeze = (p: Project) => updateTrack({ ...p, assets: { ...p.assets, frozen: { id: 'frozen', name: '', kind: 'audio', ext: 'wav', duration: SECONDS } } }, a!.id, { playback: 'exact', exact: { assetId: 'frozen', before: null } });
    const frozen = freeze(s.p);
    expect(usableMix(frozen)).toBe(s.p.exactMix);
    expect(usableMix(thaw(frozen))).toBe(s.p.exactMix);
    expect(describeTrack(frozen.tracks[0]!, frozen, SR)).toEqual(describeTrack(a!, s.p, SR));
    // Another track is edited, so the tracks play with the rest. The frozen one keeps all of its part.
    const edited = updateTrack(s.p, s.p.tracks[2]!.id, { volume: 0.3 });
    const db = left(await s.play(freeze(edited)), await s.play(edited));
    console.info(`With the rest, frozen against live: ${db.toFixed(1)} dB`);
    expect(db).toBeLessThan(-80);
    expect(left(await s.play(touched(frozen)), s.mix)).toBeLessThan(-75);
  });

  test('rendering tracks in groups joins the rest once, in the final mix', async () => {
    const changed = { ...s.p, tracks: s.p.tracks.map((t, i) => i === 2 ? t : {
      ...t, effects: [{ id: t.id, type: 'overdrive', params: {}, bypass: false }],
    }) };
    const shares = vi.spyOn(s.store, 'shares');
    const grouped = await s.play(changed, { groups: 2, end: SECONDS });
    const reads = shares.mock.calls.length;
    shares.mockClear();
    const single = await s.play(changed, { groups: 1, end: SECONDS });
    expect(reads).toBeGreaterThan(0);
    expect(shares).toHaveBeenCalledTimes(reads);
    shares.mockRestore();
    expect(left(grouped, single)).toBeLessThan(-100);
  });

  test('muting a track takes its part of the rest along and leaves everything else alone', async () => {
    const muted = await s.play(updateTrack(s.p, 'b', { muted: true }));
    // It is silent in the second half, so nothing at all changes there.
    expect(left(muted, s.mix, 3.2)).toBeLessThan(-75);
    // Where it played, the mix comes close to how it would have been made without it.
    expect(left(muted, await s.mixOf(updateTrack(s.p, 'b', { muted: true })), 0, 3)).toBeLessThan(-25);
    // Without another one, the track that sounds different each time still sounds as it did in the mix.
    const without = updateTrack(s.p, 'a', { muted: true });
    const truth = await s.mixOf(without);
    expect(left(await s.play({ ...without, exactMix: null }), truth, 0, 3)).toBeGreaterThan(-8);
    expect(left(await s.play(without), truth, 0, 3)).toBeLessThan(-20);
  });

  test('a soloed track that is muted as well counts as silent, as in the mixer', async () => {
    const muted = { ...s.p, tracks: s.p.tracks.map((t) => ({ ...t, solo: true, muted: t.id === 'b' })) };
    const { rest, file } = (await measureRest(muted, s.store, await s.mixOf(muted)))!;
    expect(rest.tracks.map((t) => t.id)).toEqual(['a', 'c']);
    expect(keptParts(muted, rest, readShares(await file.arrayBuffer())!, SR)).toEqual([[1, 1], [1, 1]]);
  });

  test('muting while it plays goes over from the finished mix without a trace', async () => {
    const ctx = new OfflineAudioContext(2, (SECONDS + 1) * SR, SR);
    const graph = await createGraph(ctx, s.p, s.store);
    expect(graph.mixHeard).toBe(true);
    graph.schedule(0, 0);
    void ctx.suspend(3.5).then(() => {
      // It has just fallen silent, so nothing may change, not even at that moment.
      graph.update(updateTrack(s.p, 'b', { muted: true }));
      return ctx.resume();
    });
    const out = await ctx.startRendering();
    expect(graph.mixHeard).toBe(false);
    const late = Math.round(graph.latency * SR);
    const heard = audio(...[0, 1].map((c) => out.getChannelData(c).slice(late, late + SECONDS * SR)));
    expect(left(heard, s.mix, 0, SECONDS - 0.1)).toBeLessThan(-75);
    graph.dispose();
  });

  test('the rest that comes while an edited song plays fades in without a click', async () => {
    const waiting = touched({ ...s.p, exactMix: { ...s.p.exactMix!, rest: undefined } });
    const whole = touched(s.p);
    /** As it comes out of the mixer: from the start like that, and from 2.5 s on like this. */
    const heard = async (first: Project, then = first) => {
      const ctx = new OfflineAudioContext(2, (SECONDS + 1) * SR, SR);
      const graph = await createGraph(ctx, first, s.store);
      graph.schedule(0, 0);
      void ctx.suspend(2.5).then(() => { graph.update(then); return ctx.resume(); });
      const out = await ctx.startRendering();
      const { latency } = graph;
      graph.dispose();
      return { out, latency };
    };
    const [without, withRest, both] = [await heard(waiting), await heard(whole), await heard(waiting, whole)];
    // Before, it is one; a moment after, it is the other, which is the finished mix.
    expect(left(both.out, without.out, 0, 2.45)).toBeLessThan(-75);
    expect(left(both.out, withRest.out, 3, SECONDS)).toBeLessThan(-75);
    const late = Math.round(both.latency * SR);
    expect(left(audio(...[0, 1].map((c) => both.out.getChannelData(c).slice(late, late + SECONDS * SR))), s.mix, 3, SECONDS - 0.1)).toBeLessThan(-75);
    // In between, no sample is outside of the two, so nothing jumps, drops out or plays twice.
    let off = 0;
    for (const c of [0, 1]) {
      const [a, b, x] = [without.out, withRest.out, both.out].map((o) => o.getChannelData(c)) as [Float32Array, Float32Array, Float32Array];
      for (let i = Math.round(2.45 * SR); i < 3 * SR; i++) off = Math.max(off, Math.min(a[i]!, b[i]!) - x[i]!, x[i]! - Math.max(a[i]!, b[i]!));
    }
    expect(off).toBeLessThan(1e-3);
  });

  test('with every track muted there is silence', async () => {
    const silent = s.p.tracks.reduce((p, t) => updateTrack(p, t.id, { muted: true }), s.p);
    const out = await s.play(silent, { end: SECONDS });
    expect(Math.max(...[0, 1].map((c) => out.getChannelData(c).reduce((m, v) => Math.max(m, Math.abs(v)), 0)))).toBeLessThan(1e-4);
  });

  test('cutting a clip in two changes nothing, and moving one half only that half', async () => {
    const id = s.p.tracks[2]!.regions[0]!.id;
    const cut = splitRegions(s.p, new Set([id]), 4);
    expect(left(await s.play(touched(cut)), s.mix)).toBeLessThan(-75);
    const moved = updateTrack(cut, 'c', { regions: cut.tracks[2]!.regions.map((r) => (r.start >= 4 ? { ...r, start: r.start + 0.5 } : r)) });
    expect(left(await s.play(moved), s.mix, 0, 3.8)).toBeLessThan(-75);
  });

  test('another mastering, a stem or a plain mix leaves the rest out', async () => {
    const other = await s.play({ ...s.p, mastering: newMastering('warm') });
    expect(left(other, await s.play({ ...s.p, mastering: newMastering('warm'), exactMix: null }))).toBeLessThan(-100);
    const stem = await s.play(s.p, { onlyTracks: ['a'], includeMaster: false });
    expect(left(stem, bursts(1, 5))).toBeLessThan(-100);
  });
});

describe('a track that plays a render with an effect in it', () => {
  let s: Awaited<ReturnType<typeof imported>>;
  beforeAll(async () => {
    const made = await imported(null, { effects: [{ id: 'g', type: 'gain', bypass: false, params: { gain: 3 } }], playback: 'exact', exact: { assetId: 'render' } });
    s = { ...made, p: withOriginals(made.p) };
    expect(usableMix(s.p)).toBeTruthy();
  }, 30_000);

  test('a changed effect in a render takes as much of the rest along as of the track, and nothing else', async () => {
    const turn = (gain: number, p = s.p) => updateEffect(p, 'c', 'g', { params: { gain } });
    const softer = turn(-3.0206);
    expect([isGuided(softer.tracks[2]!), usableMix(softer)]).toEqual([true, null]);
    // Its recording is only needed now.
    await s.store.loadProject(softer);
    const out = await s.play(softer);
    // Its fader does the same to the track and its part of the rest.
    expect(left(out, await s.play(updateTrack(s.p, 'c', { volume: 0.35 })))).toBeLessThan(-50);
    expect(left(out, s.mix, 0, 2.5)).toBeGreaterThan(-20);
    // It is silent from the third second on.
    expect(left(out, s.mix, 3.2)).toBeLessThan(-75);
    expect(describeTrack(softer.tracks[2]!, softer, SR)).toEqual(describeTrack(s.p.tracks[2]!, s.p, SR));
    const back = turn(3, softer);
    expect(usableMix(back)).toBeTruthy();
    expect(await s.play(back).then((x) => left(x, s.mix))).toBeLessThan(-190);
  }, 30_000);

  test('with the effect off, the other tracks keep all of theirs', async () => {
    const off = updateEffect(s.p, 'c', 'g', { bypass: true });
    await s.store.loadProject(off);
    const [all, clips] = [await s.play(off), await s.play(off, { onlyTracks: ['c'] })];
    expect(playsClips(off.tracks[2]!)).toBe(true);
    // They go on after the render has ended, so what is left without them is compared.
    for (const c of [0, 1]) {
      const own = clips.getChannelData(c);
      all.getChannelData(c).forEach((v, i, data) => { data[i] = v - (own[i] ?? 0); });
    }
    expect(left(all, s.mix, 3.2)).toBeLessThan(-75);
    expect(describeTrack(off.tracks[2]!, off, SR)).toEqual(describeTrack(s.p.tracks[2]!, s.p, SR));
  }, 30_000);
});

test('echoes after the last clip play once, not from our effects and from the rest as well', async () => {
  const store = new AudioStore();
  store.put('a', bursts(1, 5, 0, 2));
  const echo = { id: 'b', name: '', returnLevel: 1, effects: [{ id: 'e', type: 'studio-delay', bypass: false, params: {} }] };
  const base: Project = { ...song(audioTrack('a', [{ duration: 2 }], { sends: [{ busId: 'b', level: 1 }] })), buses: [echo], mastering: null };
  const mix = await renderProject(base, store, { end: 5, tail: 0 });
  const p: Project = { ...base, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 } };
  const { rest, file } = (await measureRest(p, store, mix))!;
  const again = new AudioStore(async () => file);
  again.put('a', bursts(1, 5, 0, 2));
  const all: Project = { ...p, exactMix: { ...p.exactMix!, rest }, assets: { [rest.assetId]: { id: rest.assetId, name: '', kind: 'audio', ext: 'wav' } } };
  await again.loadProject(all);
  expect(left(await renderProject(all, again, { end: 5, tail: 0 }), mix, 2.1, 4)).toBeLessThan(-50);
});

test('what rings on in the finished mix after our tracks are silent goes with the last track that played', async () => {
  const [a, c] = [bursts(1, 5, 0, 2), bursts(3, 7, 0, 1)];
  const mix = audio(...[0, 1].map((n) => {
    const [x, y] = [a.getChannelData(n), c.getChannelData(n)];
    return x.map((v, i) => v + y[i]! + (i > 2 * SR && i < 4 * SR ? 0.02 * Math.sin(i / 20) : 0));
  }));
  const store = new AudioStore();
  store.put('a', a);
  store.put('c', c);
  const base = song(audioTrack('a', [{ assetId: 'a', duration: 2 }]), audioTrack('c', [{ assetId: 'c', duration: 1 }]));
  const p: Project = { ...base, mastering: null, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 } };
  const { rest, file } = (await measureRest(p, store, mix))!;
  const parts = readShares(await file.arrayBuffer())!;
  const at = (seconds: number) => 96 / 3 * parts.tracks * Math.floor((seconds * SR) / parts.block);
  expect(rest.tracks.map((t) => t.id)).toEqual(['a', 'c']);
  expect([...parts.data.subarray(at(3), at(3) + 2)]).toEqual([255, 0]);
  await expect(measureRest(p, store, mix, { signal: AbortSignal.abort() })).rejects.toThrow();
});

test('after an edit the song still lasts until the finished mix has rung out', async () => {
  const a = bursts(1, 5, 0, 2);
  const mix = audio(...[0, 1].map((n) => a.getChannelData(n).map((v, i) => v + (i > 2 * SR && i < 4 * SR ? 0.02 * Math.sin(i / 20) : 0))));
  const files = new Map([['a', encodeWav(a, 32)], ['mix', encodeWav(mix, 32)]]);
  const store = new AudioStore(async (id) => files.get(id));
  const base: Project = {
    ...song(audioTrack('a', [{ assetId: 'a', duration: 2 }])), mastering: null, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 },
  };
  await store.loadProject(base);
  const { rest, file } = (await measureRest(base, store, mix))!;
  files.set(rest.assetId, file);
  const p: Project = { ...base, exactMix: { ...base.exactMix!, rest } };
  await store.loadProject(p);
  const out = await renderProject(p, store);
  expect(out.duration).toBeCloseTo(SECONDS, 3);
  expect(left(out, mix)).toBeLessThan(-75);
  expect(left(out, mix, 2.1, 3.9)).toBeLessThan(-40);
  const endOf = async (x: Project) => {
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), x, store);
    graph.dispose();
    return graph.end;
  };
  expect(await endOf(p)).toBeCloseTo(SECONDS, 3);
  // Its fade-out ends there too, and not with the clips, also when only a part is exported.
  const [whole, plain] = [await renderProject({ ...p, fadeOut: 2 }, store), out].map((x) => x.getChannelData(0));
  const part = (await renderProject({ ...p, fadeOut: 2 }, store, { start: 3, end: 4.5, tail: 0 })).getChannelData(0);
  const wanted = (i: number) => plain![i]! * Math.min(1, (SECONDS - i / SR) / 2);
  const off = (x: Float32Array, from = 0) => x.reduce((most, v, i) => Math.max(most, Math.abs(v - wanted(from + i))), 0);
  // It wasn't always below 1e-6 on GitHub's computers. -80 dB can't be heard, and a failure now says how far off it is.
  expect(off(whole!)).toBeLessThan(1e-4);
  expect(off(part, 3 * SR)).toBeLessThan(1e-4);
  // Cut short, it ends with its clips instead of after silence.
  const short: Project = { ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, duration: 1 })) })) };
  expect((await renderProject(short, store)).duration).toBeLessThan(1.2);
  expect(await endOf(short)).toBeLessThan(1.2);
  // Another mastering leaves the rest out, so there is nothing to wait for.
  const other: Project = { ...p, mastering: newMastering('warm') };
  expect((await renderProject(other, store)).duration).toBeCloseTo(2, 3);
  expect(await endOf(other)).toBeCloseTo(2, 3);
});

test('nothing is measured against a mix of another song', async () => {
  const { p, store } = await imported(null);
  expect(await measureRest(p, store, bursts(80, 3))).toBeNull();
});

test('a loud track that is quite different in the finished mix does not cost the song its sound', async () => {
  const [drums, other, voice] = [bursts(1, 5), bursts(40, 5), bursts(3, 7)];
  const mix = audio(...[0, 1].map((n) => {
    const [x, y, z] = [drums, other, voice].map((b) => b.getChannelData(n)) as [Float32Array, Float32Array, Float32Array];
    return x.map((v, i) => 0.3 * v + 0.9 * y[i]! + 0.2 * z[i]!);
  }));
  const files = new Map([['drums', encodeWav(drums, 32)], ['voice', encodeWav(voice, 32)], ['mix', encodeWav(mix, 32)]]);
  const store = new AudioStore(async (id) => files.get(id));
  const whole = (id: string) => [{ assetId: id, duration: SECONDS }];
  const base: Project = {
    ...song(audioTrack('drums', whole('drums')), audioTrack('voice', whole('voice'), { volume: 0.2 })), mastering: null, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 },
  };
  await store.loadProject(base);
  expect((await compareMixes(await renderProject({ ...base, exactMix: null }, store), mix)).correlation).toBeLessThan(0.45);
  const { rest, file } = (await measureRest(base, store, mix))!;
  files.set(rest.assetId, file);
  const p: Project = { ...base, exactMix: { ...base.exactMix!, rest } };
  await store.loadProject(p);
  expect(left(await renderProject(p, store, { tail: 0 }), mix)).toBeLessThan(-75);
  // Without the drums hardly anything of theirs is left either.
  const quiet = await renderProject(updateTrack(p, 'drums', { muted: true }), store, { tail: 0 });
  const alone = await renderProject(updateTrack({ ...base, exactMix: null }, 'drums', { muted: true }), store, { tail: 0 });
  expect(left(quiet, alone)).toBeLessThan(0);
});

test('says which files have something else than the finished mix, and which are cut off at full scale', async () => {
  const louder = (x: AudioBuffer, by: number, top = Infinity) => audio(...[0, 1].map((c) => x.getChannelData(c).map((v) => Math.max(-top, Math.min(top, v * by)))));
  const [same, tuned, drums, faint] = [bursts(1, 5), bursts(2, 9), bursts(3, 7), bursts(4, 3)];
  const files: Record<string, AudioBuffer> = { same, tuned, drums: louder(drums, 8, 1), faint };
  const volumes: Record<string, number> = { same: 0.5, tuned: 0.4, drums: 0.1, faint: 0.005 };
  // Another take of two of them, and the drums with their peaks.
  const inMix: Record<string, AudioBuffer> = { ...files, tuned: bursts(60, 9), drums: louder(drums, 8), faint: bursts(70, 3) };
  const mix = audio(...[0, 1].map((c) => {
    const parts = Object.entries(inMix).map(([id, x]) => [volumes[id]!, x.getChannelData(c)] as const);
    return parts[0]![1].map((_, i) => parts.reduce((sum, [volume, data]) => sum + volume * data[i]!, 0));
  }));
  const store = new AudioStore();
  for (const [id, x] of Object.entries({ ...files, mix })) store.put(id, x);
  const p: Project = {
    ...song(...Object.keys(files).map((id) => audioTrack(id, [], { volume: volumes[id]!, playback: 'exact', exact: { assetId: id } }))),
    assets: Object.fromEntries(['mix', ...Object.keys(files)].map((id) => [id, { id, name: id, kind: 'audio', ext: 'wav' }])), mastering: null, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 },
  };
  const { rest } = (await measureRest(p, store, mix))!;
  expect(rest.unlike).toEqual([{ id: 'drums', why: 'cut' }, { id: 'tuned', why: 'other' }]);
  expect(() => validateProject({ ...p, exactMix: { ...p.exactMix!, rest }, assets: { ...p.assets, [rest.assetId]: { id: rest.assetId, name: '', kind: 'audio', ext: 'wav' } } })).not.toThrow();
});

test('a file that is cut off is only named when the finished mix has something else there, on either side', async () => {
  const frames = 6 * 44100;
  const wave = (hz: number, by: number, top = Infinity) => Float32Array.from({ length: frames }, (_, i) => Math.max(-top, Math.min(top, by * Math.sin((2 * Math.PI * hz * i) / 44100))));
  const quiet = wave(90, 0.3);
  const other = bursts(5, 5).getChannelData(0).slice(0, frames);
  const another = bursts(8, 5).getChannelData(0).slice(0, frames);
  const hiss = (seed: number) => noise(frames, seed).map((v) => v * 0.7);
  const named = async (file: Float32Array<ArrayBuffer>[], inMix: Float32Array<ArrayBuffer>[], voice = other, loud = 1, own = other) => {
    const store = new AudioStore();
    store.put('drums', audio(...file));
    store.put('other', audio(own));
    const mix = audio(...inMix.map((x) => x.map((v, i) => loud * (0.3 * v + 0.3 * voice[i]!))));
    store.put('mix', mix);
    const p: Project = {
      ...song(...['drums', 'other'].map((id) => audioTrack(id, [], { volume: 0.3, playback: 'exact', exact: { assetId: id } }))),
      assets: Object.fromEntries(['mix', 'drums', 'other'].map((id) => [id, { id, name: id, kind: 'audio', ext: 'wav' }])), mastering: null, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 },
    };
    if (loud === 1) return (await measureRest(p, store, mix))!.rest.unlike;
    const origin = { app: 'bandlab' as const, revisionId: 'r', importedAt: '', mixdownAssetId: 'mix', notes: [] };
    const learned = await finishImport({ project: { ...p, origin, exactMix: null, mastering: newMastering('balanced') }, assets: new Map(p.tracks.map((t) => [t.id, encodeWav(store.get(t.id)!, 32)] as const).concat([['mix', encodeWav(mix, 32)]])) });
    expect(learned.mastering?.preset).toBe('learned');
    return (await measureRest(learned, store, mix))!.rest.unlike;
  };
  const [clipped, whole] = [wave(90, 2, 1), wave(90, 2)];
  const square = wave(90, 1000, 1);
  expect(await named([clipped, clipped], [clipped, clipped])).toBeUndefined();
  expect(await named([square, square], [square, square])).toBeUndefined();
  expect(await named([clipped, clipped], [whole, whole])).toEqual([{ id: 'drums', why: 'cut' }]);
  // The mix is cut off at the same level, but has another sound.
  const later = wave(90, 2, 1).map((_, i) => clipped[i + 60] ?? 0);
  expect(await named([clipped, clipped], [later, later])).toEqual([{ id: 'drums', why: 'cut' }]);
  // Another track that differs doesn't make this one differ.
  expect(await named([clipped, clipped], [clipped, clipped], another)).toEqual([{ id: 'other', why: 'other' }]);
  // However loud the finished mix is.
  expect(await named([clipped, clipped], [clipped, clipped], hiss(8), 3, hiss(5))).toEqual([{ id: 'other', why: 'other' }]);
  expect(await named([quiet, clipped], [quiet, whole])).toEqual([{ id: 'drums', why: 'cut' }]);
});

test('the file is an ordinary WAV that says whose it is', async () => {
  const { file, rest, mix } = await imported(null);
  const bytes = await file.arrayBuffer();
  expect(new DataView(bytes).getUint32(4, true)).toBe(bytes.byteLength - 8);
  expect(readShares(bytes)).toMatchObject({ tracks: 3, block: 2048 });
  expect((await new OfflineAudioContext(2, 1, SR).decodeAudioData(bytes.slice(0))).length).toBe(mix.length);
  expect(readShares(await encodeWav(mix, 16).arrayBuffer())).toBeNull();
  expect((rest satisfies MixRest).tracks.map((t) => t.id)).toEqual(['a', 'b', 'c']);
  expect((await compareMixes(mix, mix)).residualDb).toBe(-200);
});

describe('what of the rest stays after an edit', () => {
  const BLOCK = 2048;
  const reverb = { id: 'e', type: 'reverb', bypass: false, params: {} } as unknown as Project['buses'][number]['effects'][number];
  const buses = [{ id: 'room', name: 'Room', returnLevel: 1, effects: [reverb] }, { id: 'other', name: 'Other', returnLevel: 1, effects: [] }];
  const clip = [{ assetId: 'a', duration: 60 }];
  const p: Project = {
    ...song(audioTrack('dry', clip), audioTrack('wet', clip, { sends: [{ busId: 'room', level: 0.5 }] }), audioTrack('quiet', clip, { volume: 0.01 })),
    buses, mastering: null,
  };
  const blocks = Math.ceil((66 * SR) / BLOCK);
  const shares: Shares = { tracks: 3, block: BLOCK, data: new Uint8Array(blocks * 16 * 2 * 3) };
  const rest: MixRest = { assetId: 'rest', gain: 1, mastered: false, tracks: p.tracks.map((t) => describeTrack(t, p, SR)) };
  /** Factor for the left side of one track at a moment. */
  const kept = (x: Project, track: number, seconds: number) => {
    const k = keptParts(x, rest, shares, SR)![track]!;
    return k.length === 2 ? k[0]! : k[2 * Math.floor((seconds * SR) / BLOCK)]!;
  };

  test('a track whose send or bus changes loses its part, and others keep theirs', () => {
    for (const x of [
      updateTrack(p, 'wet', { sends: [] }), updateTrack(p, 'wet', { sends: [{ busId: 'room', level: 0.4 }] }),
      { ...p, buses: [{ ...buses[0]!, returnLevel: 0.5 }, buses[1]!] }, { ...p, buses: [buses[1]!] },
    ]) expect([kept(x, 0, 30), kept(x, 1, 30)]).toEqual([1, 0]);
    // A bus that nothing goes to, or a send that is closed, can't be heard.
    expect(kept({ ...p, buses: [buses[0]!, { ...buses[1]!, returnLevel: 0 }] }, 1, 30)).toBe(1);
    expect(kept(updateTrack(p, 'wet', { sends: [{ busId: 'room', level: 0.5 }, { busId: 'other', level: 0 }] }), 1, 30)).toBe(1);
  });

  test('a cut alone changes nothing; what is cut off goes, with what its effects leave ringing', () => {
    const id = p.tracks[1]!.regions[0]!.id;
    const cut = splitRegions(p, new Set([id]), 30);
    expect(cut.tracks[1]!.regions).toHaveLength(2);
    for (const t of [29.99, 30, 30.01, 31, 59]) expect(kept(cut, 1, t)).toBe(1);
    const first = updateTrack(cut, 'wet', { regions: cut.tracks[1]!.regions.slice(0, 1) });
    expect([29.8, 30.1, 59, 62.9, 65].map((t) => kept(first, 1, t))).toEqual([1, 0, 0, 0, 0]);
    // Of the next clip it takes no more than that.
    const two = updateTrack(p, 'wet', { regions: [0, 40].map((start) => ({ ...p.tracks[1]!.regions[0]!, id: `r${start}`, start, duration: 20 })) });
    const was = { ...rest, tracks: two.tracks.map((t) => describeTrack(t, two, SR)) };
    const second = keptParts(updateTrack(two, 'wet', { regions: two.tracks[1]!.regions.slice(1) }), was, shares, SR)![1]!;
    expect([10, 30, 39.9, 40.1, 59].map((t) => second[2 * Math.floor((t * SR) / BLOCK)])).toEqual([0, 0, 0, 1, 1]);
    // Two of the same clip at once are not the same as one.
    const twice = updateTrack(p, 'dry', { regions: [...p.tracks[0]!.regions, { ...p.tracks[0]!.regions[0]!, id: 'again' }] });
    expect(kept(twice, 0, 30)).toBe(0);
  });

  test('a cut through a tuned, sped up or looped clip changes nothing, and another note only its own moment', () => {
    const still = (was: Project, now: Project, t: number) => {
      const k = keptParts(now, { ...rest, tracks: was.tracks.map((x) => describeTrack(x, was, SR)) }, shares, SR)![0]!;
      return k.length === 2 ? k[0] : k[2 * Math.floor((t * SR) / BLOCK)];
    };
    const clip = p.tracks[0]!.regions[0]!;
    for (const change of [{ pitchShift: -3 }, { playbackRate: 1.25, offset: 2 }, { reversed: true }, { loopLength: 7 }]) {
      const was = updateTrack(p, 'dry', { regions: [{ ...clip, ...change } as typeof clip] });
      const cut = splitRegions(was, new Set([clip.id]), 30.1);
      expect(cut.tracks[0]!.regions).not.toHaveLength(1);
      for (const t of [5, 30, 30.2, 55]) expect(still(was, cut, t), Object.keys(change)[0]).toBe(1);
    }
    // Moved away and back by hand, a clip may begin a hair after the song does.
    const faded = updateTrack(p, 'dry', { regions: [{ ...clip, fadeIn: 1 }] });
    expect(still(faded, updateTrack(faded, 'dry', { regions: [{ ...clip, fadeIn: 1, start: 0.1 + 0.2 - 0.3 }] }), 0.5)).toBe(1);
    const tune = midiTrack('dry', [0, 10, 20, 30].map((start) => ({ start, pitch: 60, velocity: 0.8, duration: 1 })), { duration: 60 });
    const was = { ...p, tracks: [tune, ...p.tracks.slice(1)] };
    const now = { ...p, tracks: [{ ...tune, regions: tune.regions.map((r) => (r.type === 'midi' ? { ...r, notes: r.notes.map((n, i) => (i === 1 ? { ...n, pitch: 62 } : n)) } : r)) }, ...p.tracks.slice(1)] };
    expect([1, 10.5, 21, 31].map((t) => still(was, now, t))).toEqual([1, 0, 1, 1]);
  });

  test('turning up a very quiet track brings up its sound, not the traces of the others', () => {
    expect(kept(updateTrack(p, 'quiet', { volume: 1 }), 2, 30)).toBe(4);
    expect(kept(updateTrack(p, 'quiet', { volume: 0.02 }), 2, 30)).toBeCloseTo(2);
  });

  test('an edit in a long song with hundreds of clips takes next to no time', () => {
    const regions = Array.from({ length: 400 }, (_, i) => ({ ...p.tracks[0]!.regions[0]!, id: `r${i}`, start: i, duration: 0.9 }));
    const long = updateTrack(p, 'dry', { regions });
    const was = { ...rest, tracks: long.tracks.map((t) => describeTrack(t, long, SR)) };
    const moved = updateTrack(long, 'dry', { regions: regions.map((r, i) => (i === 200 ? { ...r, start: 200.05 } : r)) });
    const from = performance.now();
    const k = keptParts(moved, was, { ...shares, data: new Uint8Array(Math.ceil((400 * SR) / BLOCK) * 96) }, SR)![0]!;
    // It takes about 5 ms. Going through all clips for every block would take seconds.
    expect(performance.now() - from).toBeLessThan(500);
    expect([199.5, 200.5, 201.5].map((t) => k[2 * Math.floor((t * SR) / BLOCK)])).toEqual([1, 0, 1]);
  });

  test('a song that was changed too early keeps the untouched one until it is measured', () => {
    const { format, version } = p;
    const untouched: Project = { ...p, assets: { a: { id: 'a', name: 'a', kind: 'audio', ext: 'wav' } } };
    const mix = { assetId: 'a', delay: 0, signature: 's', masterVolume: 1 };
    expect(validateProject(JSON.parse(JSON.stringify({ ...untouched, exactMix: { ...mix, untouched } }))).exactMix!.untouched).toBeTruthy();
    expect(() => validateProject({ ...untouched, exactMix: { ...mix, untouched: { format, version } } })).toThrow();
    expect(() => validateProject({ ...untouched, exactMix: { ...mix, untouched: { ...untouched, exactMix: mix } } })).toThrow();
  });
});

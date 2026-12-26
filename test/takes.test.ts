/** Putting the best parts of takes together, and what is then heard. */
import { beforeEach, expect, test } from 'vitest';
import type { AudioRegion, Project } from '../src/model/types.ts';
import { addRegion, addTrack, mapRegions, newAudioRegion, newProject, newTrack, regionEnd } from '../src/model/ops.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { takeAssetId } from '../src/ui/edits.ts';
import {
  chooseTake, type Comp, compsOn, deleteTake, flattenComp, joinsOf, moveJoin, onlyTake, putTake, setJoin, underneath,
} from '../src/ui/takes.ts';
import { audio, noise, SR } from './engine-kit.ts';

const FAMILY = '00000000-0000-4000-8000-000000000001';
const LATER = '00000000-0000-4000-8000-000000000002';
const [A, B] = [FAMILY, takeAssetId(FAMILY, 2, LATER)];
const TRACK = 'vox';

/** Take A is 4 seconds from the start of the clip, B 2 seconds from one second later. The clip sits at 10 s. */
let p: Project;
let store: AudioStore;
const soundA = noise(4 * SR, 1).map((v) => v * 0.5);
const soundB = noise(2 * SR, 2).map((v) => v * 0.5);
beforeEach(() => {
  store = new AudioStore();
  store.put(A, audio(soundA));
  store.put(B, audio(soundB));
  p = addTrack(newProject(), { ...newTrack('audio', 'Vox'), id: TRACK });
  const asset = (id: string, takeAt: number, duration: number) => ({ id, name: id, kind: 'audio' as const, ext: 'wav', duration, takeAt });
  p = { ...p, assets: { [A]: asset(A, 0, 4), [B]: asset(B, 1, 2) } };
  p = addRegion(p, TRACK, newAudioRegion(A, 10, 4, 'Vox'));
});
const comp = (q = p): Comp => compsOn(q, TRACK)[0]!;
const clips = (q: Project) => [...q.tracks[0]!.regions as AudioRegion[]].sort((x, y) => x.start - y.start);
const render = async (q: Project) => (await renderProject(q, store, { start: 10, end: 14, tail: 0, includeMaster: false })).getChannelData(0);
/** The largest difference between two sounds from one second to another. */
const apart = (x: Float32Array, y: Float32Array, from: number, to: number, late = 0) => {
  let most = 0;
  for (let i = Math.ceil(from * SR); i < Math.floor(to * SR); i++) most = Math.max(most, Math.abs(x[i]! - y[i - late * SR]!));
  return most;
};

test('a swipe over another take is heard there, and nothing changes around it', async () => {
  const q = chooseTake(p, comp(), B, 11.5, 12.5);
  expect(clips(q).map((r) => r.assetId)).toEqual([A, B, A]);
  const out = await render(q);
  expect(apart(out, soundA, 0, 1.494)).toBeLessThan(1e-4);
  expect(apart(out, soundB, 1.506, 2.494, 1)).toBeLessThan(1e-4);
  expect(apart(out, soundA, 2.506, 4)).toBeLessThan(1e-4);
  // Swiping back leaves the one clip there was.
  const back = clips(chooseTake(q, comp(q), A, 11.4, 12.6));
  expect(back).toHaveLength(1);
  expect(back[0]).toMatchObject({ start: 10, duration: 4, offset: 0, fadeIn: 0, fadeOut: 0 });
});

test('moved notes stay with the take they were moved in', () => {
  const tuned = (shift: number) => [{ start: 0.2, end: 0.6, shift }];
  const tune = (q: Project, i: number, shift: number): Project => {
    const { id } = clips(q)[i]!;
    return mapRegions(q, new Set([id]), (r) => ({ ...r, pitchEdits: tuned(shift) }) as AudioRegion);
  };
  const notes = (q: Project) => clips(q).map((r) => [r.assetId, r.pitchEdits?.[0]?.shift]);
  const start = tune(p, 0, 2);
  const q = chooseTake(start, comp(start), B, 11.5, 12.5);
  expect(notes(q)).toEqual([[A, 2], [B, undefined], [A, 2]]);
  expect(notes(chooseTake(q, comp(q), A))).toEqual([[A, 2]]);
  // Tuned differently, the two ends stay two clips, also when the whole take is chosen.
  const two = tune(q, 2, 5);
  const whole = chooseTake(two, comp(two), A);
  expect(notes(whole)).toEqual([[A, 2], [A, 5]]);
  expect(notes(chooseTake(whole, comp(whole), A))).toEqual([[A, 2], [A, 5]]);
});

test('joins are flat: the same sound under two names comes out as it was', async () => {
  // Take B is now an exact copy of what A has there.
  store.put(B, audio(soundA.slice(SR, 3 * SR)));
  for (const width of [0.01, 0.1]) {
    let q = chooseTake(p, comp(), B, 11.5, 12.5);
    q = setJoin(setJoin(q, comp(q), 0, width), comp(setJoin(q, comp(q), 0, width)), 1, width);
    expect(joinsOf(comp(q)).map((j) => +j.width.toFixed(4))).toEqual([width, width]);
    const out = await render(q);
    // Within 0.1 dB, sample by sample where there is anything to compare.
    const worst = out.reduce((most, v, i) => (Math.abs(soundA[i]!) > 0.05 ? Math.max(most, Math.abs(20 * Math.log10(Math.abs(v / soundA[i]!)))) : most), 0);
    expect(worst).toBeLessThan(0.1);
  }
});

test('a take is only used where it has sound, and a join moves only that far', () => {
  const q = chooseTake(p, comp(), B);
  // A little inside, so that there is sound to fade with.
  expect(joinsOf(comp(q)).map((j) => +j.at.toFixed(3))).toEqual([11.01, 12.99]);
  expect(joinsOf(comp(moveJoin(q, comp(q), 0, 10.2)))[0]!.at).toBeCloseTo(11.005, 5);
  expect(joinsOf(comp(moveJoin(q, comp(q), 0, 12)))[0]!.at).toBeCloseTo(12);
  const alone = clips(onlyTake(q, comp(q), B));
  expect(alone.map((r) => [r.assetId, +r.start.toFixed(3), +regionEnd(r).toFixed(3)])).toEqual([[B, 11, 13]]);
});

test('a take beyond the clips can be chosen, all of it or a part', () => {
  const later = { ...p, assets: { ...p.assets, [B]: { ...p.assets[B]!, takeAt: 6 } } };
  const spans = (q: Project) => clips(q).map((r) => [r.assetId, +r.start.toFixed(3), +regionEnd(r).toFixed(3), +r.offset.toFixed(3)]);
  expect(spans(chooseTake(later, comp(later), B))).toEqual([[A, 10, 14, 0], [B, 16.01, 17.99, 0.01]]);
  expect(spans(chooseTake(later, comp(later), B, 16.5, 17))).toEqual([[A, 10, 14, 0], [B, 16.5, 17, 0.5]]);
  expect(chooseTake(later, comp(later), B, 11, 12)).toBe(later);
  expect(spans(onlyTake(later, comp(later), B))).toEqual([[B, 16, 18, 0]]);
});

test('a deleted take leaves the song and gives its place to the others', () => {
  const q = chooseTake(p, comp(), B, 11.5, 12.5);
  const gone = deleteTake(q, comp(q), B);
  expect(Object.keys(gone.assets)).toEqual([A]);
  expect(clips(gone).map((r) => [r.assetId, r.start, r.duration])).toEqual([[A, 10, 4]]);
  // Another clip that plays it keeps it.
  const used = addRegion(q, TRACK, newAudioRegion(B, 30, 1, 'Again'));
  expect(Object.keys(deleteTake(used, comp(used), B).assets).sort()).toEqual([A, B].sort());
});

test.each([false, true])('a take without its noise is still that take (reversed %s)', (reversed) => {
  const C = 'clean';
  const noted = [{ start: 0.5, end: 0.7, shift: 2 }];
  // What A has from 0.5 to 2.5 seconds, playing at the moment A would.
  const start = mapRegions({ ...p, assets: { ...p.assets, [C]: { id: C, name: 'Vox', kind: 'audio', ext: 'wav', duration: 2, cleaned: { assetId: A, at: 0.5 } } } }, new Set([p.tracks[0]!.regions[0]!.id]), (r) => (
    { ...r, assetId: C, start: 11, duration: 1.5, offset: reversed ? 0.3 : 0.4, reversed, pitchEdits: noted }) as AudioRegion);
  const { takes, zero } = comp(start);
  expect(takes.map((t) => t.assetId)).toEqual([A, B]);
  // The sound of A that is heard first is at 0.9 s, or turned around at 2.2 s.
  expect(zero).toBeCloseTo(reversed ? 11 + 2.2 : 11 - 0.9);
  const q = chooseTake(start, comp(start), B, 11.5, 12);
  expect(comp(q).zero).toBeCloseTo(zero);
  expect(new Set(clips(q).map((r) => r.assetId))).toEqual(new Set([C, B]));
  const back = clips(chooseTake(q, comp(q), A, 11.4, 12.1));
  expect(back).toMatchObject([{ assetId: C, start: 11, duration: 1.5, offset: expect.closeTo(reversed ? 0.3 : 0.4), pitchEdits: noted }]);
  // Deleted, it takes both its sounds along.
  expect(Object.keys(deleteTake(q, comp(q), A).assets)).toEqual([B]);
  // Heard by itself further than the sound without noise reaches, its notes stay where they were sung.
  const longer = mapRegions(q, new Set(clips(q).filter((r) => r.assetId === B).map((r) => r.id)), (r) => ({ ...r, duration: 2.2 }) as AudioRegion);
  const [alone] = clips(onlyTake(longer, comp(longer), A));
  expect(alone!.assetId).toBe(A);
  expect(alone!.pitchEdits![0]).toMatchObject({ start: 1, end: 1.2 });
});

test('flattening keeps the sound and lets go of the takes', () => {
  const q = chooseTake(p, comp(), B, 11.5, 12.5);
  const flat = flattenComp(q, comp(q), newAudioRegion('flat', 10, 4, 'Vox'), { id: 'flat', name: 'Vox', kind: 'audio', ext: 'wav', duration: 4, takeAt: 0 });
  expect([Object.keys(flat.assets), clips(flat).map((r) => r.assetId), compsOn(flat, TRACK)]).toEqual([['flat'], ['flat'], []]);
});

test('a recording that reaches over two others is a take of each', () => {
  const second = '00000000-0000-4000-8000-000000000003';
  const q = addRegion({ ...p, assets: { ...p.assets, [second]: { ...p.assets[A]!, id: second } } }, TRACK, newAudioRegion(second, 16, 4, 'Later'));
  expect(underneath(q, TRACK, 12, 18).map((x) => [x.comp.family, x.from, x.to])).toEqual([[FAMILY, 12, 16], [second, 16, 18]]);
  expect(underneath(q, TRACK, 14.5, 15.5)).toEqual([]);
});

/** The largest step from one sample to the next, away from the ends. */
const step = (x: Float32Array) => x.reduce((most, v, i) => (i > 100 && i < x.length - 100 ? Math.max(most, Math.abs(v - x[i - 1]!)) : most), 0);

test('a take without sound to spare still joins without a jump, and never plays from before its start', async () => {
  const loud = (seconds: number) => audio(new Float32Array(seconds * SR).fill(0.8));
  store.put(A, loud(4));
  store.put(B, loud(2));
  const exact = putTake(p, comp(), B, 11, 13);
  const wide = setJoin(exact, comp(exact), 0, 0.1);
  for (const q of [exact, wide]) {
    expect(clips(q).map((r) => r.assetId)).toEqual([A, B, A]);
    expect(clips(q).every((r) => r.offset >= 0)).toBe(true);
    expect(step(await render(q))).toBeLessThan(1e-3);
  }
  // Without any moment that both have, the one fades out before the other fades in.
  store.put(A, loud(1));
  const apart = { ...p, assets: { ...p.assets, [A]: { ...p.assets[A]!, duration: 1 } } };
  const q = putTake(apart, comp(apart), B, 11, 13);
  const out = await render(q);
  expect([out[Math.round(0.9 * SR)], out[Math.round(1.1 * SR)]]).toEqual([expect.closeTo(0.8, 3), expect.closeTo(0.8, 3)]);
  expect(step(out.subarray(0, 2 * SR))).toBeLessThan(0.01);
});

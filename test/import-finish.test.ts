import { expect, test } from 'vitest';
import { finishImport } from '../src/import/finish.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { compareMixes } from '../src/engine/compare.ts';
import { renderProject } from '../src/engine/offline.ts';
import { encodeWav } from '../src/export/wav.ts';
import { newMastering, soundSignature, updateTrack, usableMix } from '../src/model/ops.ts';
import type { Mastering, Project } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR } from './engine-kit.ts';

const SECONDS = 4;
const LATE = 300;
/** Bursts, so timing can be found and loudness moves. */
const bursts = (seed: number, period: number) => audio(...[seed, seed + 9].map((s) => (
  noise(SECONDS * SR, s).map((v, i) => v * 0.5 * Math.max(0.05, Math.sin((i / SR) * period)) ** 2)
)));

/** A song as another app would export it: its tracks, and its finished mix with mastering, made `LATE` frames late. */
async function exported(mastering: Mastering | null, foreign?: AudioBuffer) {
  const sounds = { a: bursts(1, 5), b: bursts(2, 9) };
  const tracks = [audioTrack('a', [{ assetId: 'a', duration: SECONDS }], { volume: 0.8 }), audioTrack('b', [{ assetId: 'b', duration: SECONDS }], { pan: 0.4 })];
  const base: Project = { ...song(...tracks), masterVolume: 0.7 };
  const store = new AudioStore();
  for (const [id, buffer] of Object.entries(sounds)) store.put(id, buffer);
  const finished = foreign ?? await renderProject({ ...base, mastering }, store, { tail: 0 });
  const mix = audio(...[0, 1].map((c) => {
    const x = new Float32Array(finished.length);
    x.set(finished.getChannelData(c).subarray(0, -LATE), LATE);
    return x;
  }));
  const assets = new Map([...Object.entries(sounds), ['mix', mix] as const].map(([id, b]) => [id, encodeWav(b, 32)]));
  const project: Project = {
    ...base,
    assets: Object.fromEntries([...assets.keys()].map((id) => [id, { id, name: id, kind: 'audio', ext: 'wav' }])),
    mastering: mastering && { ...newMastering('balanced', 0.6), learned: { name: 'Theirs', intensity: 0.6, ceiling: 1, table: [] } },
    origin: { app: 'bandlab', revisionId: 'r', importedAt: '', mixdownAssetId: 'mix', notes: [] },
  };
  return { project, assets, finished, store };
}

test('lines the song up with the finished mix and learns its mastering', async () => {
  const { project, assets, finished, store } = await exported(newMastering('loud', 0.6));
  const p = await finishImport({ project, assets });
  expect(Math.round(p.exactMix!.delay * SR)).toBe(LATE);
  expect(usableMix(p)).toBe(p.exactMix);
  expect(p.mastering).toMatchObject({ preset: 'learned', intensity: 0.6, learned: { name: 'Theirs' } });
  expect(p.origin!.notes).toEqual([]);
  // What plays after an edit still sounds like their mix.
  const live = await renderProject({ ...p, exactMix: null }, store, { tail: 0 });
  const { residualDb, loudnessDifferenceDb } = await compareMixes(live, finished);
  expect(residualDb).toBeLessThan(-22);
  expect(Math.abs(loudnessDifferenceDb)).toBeLessThan(0.3);
});

test('a song without mastering gets none', async () => {
  const { project, assets, finished, store } = await exported(null);
  const p = await finishImport({ project, assets });
  expect(p.mastering).toBeNull();
  expect((await compareMixes(await renderProject({ ...p, exactMix: null }, store, { tail: 0 }), finished)).residualDb).toBeLessThan(-100);
});

test('a mix of something else plays, but teaches nothing', async () => {
  const { project, assets } = await exported(newMastering('loud'), bursts(50, 3));
  const p = await finishImport({ project, assets });
  expect(p.exactMix).toMatchObject({ assetId: 'mix', delay: 0, signature: soundSignature(p) });
  expect(p.mastering).toMatchObject({ preset: 'balanced', learned: null });
  expect(p.origin!.notes).toHaveLength(1);
  expect(usableMix(updateTrack(p, p.tracks[0]!.id, { volume: 0 }))).toBeNull();
});

test('without a readable mix the tracks play', async () => {
  const { project, assets } = await exported(null);
  expect((await finishImport({ project: { ...project, origin: { ...project.origin!, mixdownAssetId: null } }, assets })).exactMix).toBeUndefined();
  assets.set('mix', new Blob(['not sound']));
  const p = await finishImport({ project, assets });
  expect(p.exactMix).toBeUndefined();
  expect(p.origin!.notes[0]!.level).toBe('missing');
});

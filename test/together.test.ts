import { expect, it } from 'vitest';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack, soundSignature } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { applyBatch } from '../src/share/batch.ts';
import { joining } from '../src/share/together.ts';

function song(revisionId = 'first', day = 1): Project {
  const id = crypto.randomUUID();
  const track = newTrack('audio', 'Keys');
  const p = addRegion(addTrack(newProject('Song'), track), track.id, newAudioRegion(id, 0, 1, 'Keys'));
  const untouched: Project = {
    ...p, assets: { [id]: { id, kind: 'audio', name: 'Keys', ext: 'wav' } },
    origin: { app: 'bandlab', importedAt: new Date().toISOString(), revisionId, mixdownAssetId: id, notes: [], modifiedAt: `2026-01-0${day}` },
  };
  return { ...untouched, exactMix: { untouched, assetId: id, delay: 0, masterVolume: 1, signature: soundSignature(untouched) } };
}

it('matches the original ids by position and carries only changes, even on the same track', () => {
  const a = song(), b = song();
  const plan = joining(a, b);
  expect(plan.separate).toBe(false);
  expect(plan.changes).toEqual([]);
  expect(plan.files.get(a.exactMix!.assetId)).toBe(b.exactMix!.assetId);
  const mine = { ...a, tracks: a.tracks.map((t) => ({ ...t, pan: 0.5, regions: t.regions.map((r) => ({ ...r, start: 2 })) })) };
  const theirs = { ...b, notes: 'theirs', tracks: b.tracks.map((t) => ({ ...t, volume: 0.4 })) };
  const result = applyBatch(theirs, joining(mine, theirs).changes);
  expect(result).toMatchObject({ notes: 'theirs', tracks: [{ id: b.tracks[0]!.id, volume: 0.4, pan: 0.5, regions: [{ id: b.tracks[0]!.regions[0]!.id, start: 2, assetId: b.exactMix!.assetId }] }] });
});

it('does not guess without comparable originals, and sends a newer revision only over an untouched song', () => {
  const a = song(), b = song(), newer = song('next', 2);
  expect(joining({ ...a, exactMix: null }, b).separate).toBe(true);
  expect(joining({ ...a, exactMix: { ...a.exactMix!, untouched: addTrack(a.exactMix!.untouched!, newTrack('audio', 'Voice')) } }, { ...b, notes: 'changed' }).separate).toBe(true);
  expect(joining({ ...a, notes: 'mine' }, newer).separate).toBe(true);
  expect(joining(a, newer).changes).toEqual([]);
  expect(joining(newer, { ...a, notes: 'old' }).separate).toBe(true);
  expect(applyBatch(a, joining(newer, a).changes)?.origin?.revisionId).toBe('next');
});

it('keeps both when the track a change needs has gone, but accepts a change already there', () => {
  const a = song(), b = song();
  const pan = (p: Project) => ({ ...p, tracks: [{ ...p.tracks[0]!, pan: 0.7 }] });
  expect(joining(pan(a), { ...b, tracks: [] }).separate).toBe(true);
  expect(joining(pan(a), pan(b)).separate).toBe(false);
});

it('different importer shapes only need two copies if both were edited', () => {
  const a = song(), b = song();
  const extra = newTrack('audio', 'More');
  const other = { ...addTrack(b, extra), exactMix: { ...b.exactMix!, untouched: addTrack(b.exactMix!.untouched!, extra) } };
  expect(joining(a, { ...other, notes: 'theirs' })).toMatchObject({ changes: [], separate: false });
  expect(applyBatch(other, joining({ ...a, notes: 'mine' }, other).changes)?.notes).toBe('mine');
  expect(joining({ ...a, notes: 'mine' }, { ...other, notes: 'theirs' }).separate).toBe(true);
});

it('keeps take families together and rejects different empty automation lanes', () => {
  const a = song(), b = song();
  const from = a.exactMix!.assetId, to = b.exactMix!.assetId;
  const tail = '-2-' + crypto.randomUUID();
  const take = 'take-' + from + tail, expected = 'take-' + to + tail;
  const mine = { ...a, assets: { [from]: { ...a.assets[from]!, takeAt: 0 }, [take]: { ...a.assets[from]!, id: take, takeAt: 1 } } };
  const plan = joining(mine, b);
  expect(applyBatch(b, plan.changes)?.assets[expected]?.id).toBe(expected);
  expect(plan.files.get(take)).toBe(expected);
  a.exactMix!.untouched!.tracks[0]!.automation = { volume: [] };
  b.exactMix!.untouched!.tracks[0]!.automation = { pan: [] };
  expect(joining({ ...a, notes: 'a' }, { ...b, notes: 'b' }).separate).toBe(true);
});

it('drops only untouched tracks and clips, including everything inside', () => {
  const a = song(), b = song();
  const gone = { ...a, tracks: [] };
  expect(joining(gone, b).separate).toBe(false);
  expect(joining(gone, addRegion(b, b.tracks[0]!.id, newAudioRegion(b.exactMix!.assetId, 4, 1, 'New'))).separate).toBe(true);
  const trimmed = { ...b, tracks: [{ ...b.tracks[0]!, regions: [{ ...b.tracks[0]!.regions[0]!, duration: 0.5 }] }] };
  expect(joining({ ...a, tracks: [{ ...a.tracks[0]!, regions: [] }] }, trimmed).separate).toBe(true);
});

import { expect, test, vi } from 'vitest';
import { AudioStore, neededAssets } from '../src/engine/audio-store.ts';
import { finishImport } from '../src/import/finish.ts';
import { importStems } from '../src/import/stems.ts';
import type { MidiRegion } from '../src/model/types.ts';
import { midiFile, paddedFile, wavFile, zipOf } from './fixtures/make-song.ts';
import { deps } from './fixtures/stand-ins.ts';

const wav = (seconds = 1) => wavFile([new Float32Array(Math.round(seconds * 44100))]);
const file = (name: string, data: Uint8Array | Blob) => ({ name, blob: data instanceof Blob ? data : new Blob([data as Uint8Array<ArrayBuffer>]) });
const options = { bpm: 90, timeSignature: [4, 4] as [number, number], name: 'My Song' };
const notes = [{ beat: 3, beats: 1, pitch: 40, velocity: 1 }];

test('stems, notes and the finished mix, loose and in ZIPs', async () => {
  const inner = await zipOf({}, [['stems/My Song - 02 - Grand_Piano.wav', wav(2)], ['__MACOSX/._x.wav', wav()]]);
  const outer = await zipOf({}, [['inner.zip', new Uint8Array(await inner.arrayBuffer())], ['808 Bass.WAV', wav()]]);
  const { project, assets } = await importStems([
    file('readme.txt', new Uint8Array(3)), file('all.zip', outer), file('ボーカル.wav', wav()), file('My Song.wav', wav(3)), file('Drum mix.wav', wav()),
    file('grand piano.mid', midiFile(notes, 90)), file('Beat.mid', midiFile(notes, null, 9)), file('Broken.mp3', Uint8Array.of(1, 2, 3)),
  ], options, deps);
  expect(project).toMatchObject({ name: 'My Song', bpm: 90, timeSignature: [4, 4] });
  expect(project.tracks.map((t) => [t.name, t.kind, t.playback])).toEqual([
    ['Grand Piano', 'instrument', 'exact'], ['808 Bass', 'audio', 'exact'], ['ボーカル', 'audio', 'exact'], ['Drum mix', 'audio', 'exact'], ['Beat', 'drums', 'editable'],
  ]);
  expect(project.origin).toMatchObject({ app: 'bandlab', revisionId: '' });
  expect(project.exactMix ?? null).toBeNull();
  expect(project.assets[project.origin!.mixdownAssetId!]).toMatchObject({ name: 'My Song', duration: 3 });
  expect([...assets.keys()].sort()).toEqual(Object.keys(project.assets).sort());
  const [piano, bass, , , beat] = project.tracks;
  expect(bass!.regions).toMatchObject([{ type: 'audio', start: 0, duration: 1, assetId: bass!.exact!.assetId }]);
  // Three beats at 90 BPM, whether or not the file says so.
  for (const t of [piano, beat]) expect((t!.regions[0] as MidiRegion).notes[0]!.start).toBeCloseTo(2, 5);
  expect(piano!.regions[0]!.duration).toBeCloseTo(4 * 60 / 90, 5);
  const said = project.origin!.notes.map((n) => n.text).join('\n');
  for (const part of ['\'Broken.mp3\' could not be read', '\'readme.txt\' isn\'t sound', '\'My Song.wav\' looks like the finished mix']) expect(said).toContain(part);
});

test('the silence an M4A file begins with is not counted', async () => {
  const { project } = await importStems([file('Vox.m4a', paddedFile(new Float32Array(44100).fill(0.5), 2048))], options, deps);
  const [vox] = project.tracks;
  expect(vox!.regions[0]!.duration).toBeCloseTo(1, 6);
  expect(project.assets[vox!.exact!.assetId]!.duration).toBeCloseTo(1, 6);
});

test('one damaged file in a ZIP doesn\'t lose the others', async () => {
  const data = new Uint8Array(await (await zipOf({}, [['stems/Vox.wav', wav()], ['stems/Bass.wav', wav()], ['stems/Keys.wav', wav()]])).arrayBuffer());
  data[data.length >> 1]! ^= 1; // inside the second file, so its checksum is wrong
  const { project } = await importStems([file('all.zip', data)], options, deps);
  expect(project.tracks.map((t) => t.name)).toEqual(['Vox', 'Keys']);
  expect(project.origin!.notes).toContainEqual({ level: 'missing', trackId: null, text: '\'Bass.wav\' in \'all.zip\' is damaged and was left out. Download it again to get it.' });
});

test('one MIDI file for the whole song is spread over its tracks', async () => {
  const readMidi = () => ({ bpm: 90, timeSignature: [4, 4] as [number, number], tracks: ['Lead', 'Extra', ''].map((name, i) => (
    { name, channel: 0, notes: i < 2 ? [{ start: 0, duration: 1, pitch: 60, velocity: 1 }] : [] })) });
  const { project } = await importStems([file('Lead.wav', wav()), file('song.mid', new Uint8Array(9))], options, { ...deps, readMidi });
  expect(project.tracks.map((t) => [t.name, t.regions[0]!.type, t.playback])).toEqual([['Lead', 'midi', 'exact'], ['Extra', 'midi', 'editable']]);
});

test('a single file named like a mix is still a track, and no sound at all is an error', async () => {
  const { project } = await importStems([file('Master.wav', wav())], options, deps);
  expect(project.tracks).toHaveLength(1);
  expect(project.origin!.mixdownAssetId).toBeNull();
  await expect(importStems([file('notes.txt', new Uint8Array(3))], options, deps)).rejects.toThrow('There are no stems');
  await expect(importStems([file('bad.zip', new Uint8Array(30))], options, deps)).rejects.toThrow('There are no stems');
});

test('no sound is decoded twice on the way into the studio', async () => {
  const decode = vi.spyOn(OfflineAudioContext.prototype, 'decodeAudioData');
  const wave = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i / 9) * 0.3);
  const result = await importStems([file('Vox.m4a', paddedFile(wave, 2048)), file('Mixdown.m4a', paddedFile(wave, 2048))], options, deps);
  const project = await finishImport(result);
  expect(project.exactMix).toBeTruthy();
  const studio = new AudioStore(async (id) => result.assets.get(id));
  studio.adopt(result.audio!, [...result.assets.keys()].map((id) => [id, id]));
  await studio.loadProject(project);
  expect(neededAssets(project).every(studio.has)).toBe(true);
  expect(decode).toHaveBeenCalledTimes(2);
  decode.mockRestore();
});

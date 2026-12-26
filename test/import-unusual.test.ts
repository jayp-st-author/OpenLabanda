/** What unusual projects used to lose, one test for each. The mixture of everything is in test/import-odd.test.ts. */
import { expect, test, vi } from 'vitest';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { parseRevision } from '../src/import/bandlab/parse.ts';
import { finishImport } from '../src/import/finish.ts';
import { receiveBandlab } from '../src/import/receive.ts';
import { matchImported } from '../src/instruments/registry.ts';
import { usableMix } from '../src/model/ops.ts';
import type { AudioRegion, MidiRegion, Project } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { standIns } from './engine-kit.ts';
import { midiFile, wavFile } from './fixtures/make-song.ts';
import { deps as simple, readMidi } from './fixtures/stand-ins.ts';

const deps = { ...simple, effectForBandlab, resolveParams, matchImported };
const samples = { s: 'samples/s.wav', m: 'samples/m.mid', u: 'samples/u.wav' };
const notesAt = (bpm: number) => readMidi(midiFile([{ beat: 2, beats: 1, pitch: 60, velocity: 1 }], bpm));
const parse = (revision: object, { renders = {}, midi = notesAt(120) } = {}) => parseRevision(
  { metronome: { bpm: 120 }, ...revision }, { samples, renders, mixdown: 'mixdown.wav' }, { ...deps, midi: new Map([[samples.m, midi]]) },
).project;
const one = (track: object, more: object = {}, options = {}) => {
  const p = parse({ ...more, tracks: [{ id: 't', name: 'Vox', type: 'voice', ...track }] }, options);
  validateProject(p);
  return { p, t: p.tracks[0]!, said: p.origin!.notes.map((n) => n.text).join('\n') };
};
const clip = (more: object = {}) => ({ sampleId: 's', startPosition: 0, endPosition: 2, ...more });
const line = [{ position: 0, value: 0.2 }, { position: 1, value: 1 }];

test('a clip that begins before the song keeps its place', () => {
  const [r] = one({ regions: [clip({ startPosition: -0.5, sampleOffset: 0.2 })] }).t.regions;
  expect(r).toMatchObject({ start: 0, duration: 2, offset: expect.closeTo(0.7, 9) });
  // A repeat that was under way ends where it would have.
  expect(one({ regions: [clip({ startPosition: -0.5, loopLength: 0.8 })] }).t.regions).toMatchObject([{ start: 0, duration: expect.closeTo(0.3, 9), offset: 0.5, loopLength: 0 }, { start: expect.closeTo(0.3, 9), offset: 0, loopLength: 0.8 }]);
});

test('clips without a length are counted, and one without an end lasts as long as its sound', () => {
  expect(one({ regions: [clip(), clip({ endPosition: 0 }), clip({ startPosition: 3 }), clip({ startPosition: -3, endPosition: -1 })] }).said).toContain('3 clips on \'Vox\' had no length');
  expect(one({ regions: [clip({ startPosition: 1, endPosition: null, playbackRate: 2 })] }, { samples: [{ id: 's', duration: 3 }] }).t.regions).toMatchObject([{ start: 1, duration: 1.5 }]);
});

test('repeats too short or too many are left out and said to be', () => {
  for (const [loopLength, endPosition] of [[0.004, 2], [0.02, 4000]] as const) {
    const { t, said } = one({ regions: [clip({ loopLength, endPosition })] });
    expect(t.regions[0]!.loopLength).toBe(0);
    expect(said).toContain('Some repeats on \'Vox\' are too short');
  }
});

test('what goes further than our controls is said', () => {
  const { t, said } = one({ volume: 3, pan: -2, auxSends: [{ id: 'aux1', sendLevel: 5 }], regions: [clip({ gain: 400, playbackRate: 50, pitchShift: 90 })] });
  expect(t).toMatchObject({ volume: 2, pan: -1 });
  expect(said).toContain('BandLab goes further than OpenLabanda.Studio with the speed, pitch, clip gain, send level, volume and panning on \'Vox\'');
  expect(one({ automation: { volume: [{ position: 0, value: 3 }] } }).said).toContain('with the volume on');
  expect(one({}, { volume: 4 }).said).toContain('The master volume goes further');
  expect(one({ volume: 2, regions: [clip({ gain: 15.84 })] }).said).not.toContain('goes further');
});

test('the key in any spelling, or a word about it', () => {
  for (const [given, key] of [['C#_minor', 'C#m'], ['Bb-minor', 'A#m'], ['E MIN', 'Em'], ['A♭ major', 'G#'], ['D flat minor', 'C#m'], ['CM', 'C'], ['Cm', 'Cm']]) expect(parse({ key: given }).key, given).toBe(key);
  const { p, said } = one({}, { key: 'A dorian' });
  expect(p.key).toBeNull();
  expect(said).toContain('key \'A dorian\'');
});

test('another time signature than ours is said', () => {
  expect(one({}, { metronome: { bpm: 120, signature: { notesCount: 40, noteValue: 3 } } }).said).toContain('set to 32/4');
  expect(one({}, { metronome: { bpm: 120, signature: { notesCount: 7, noteValue: 8 } } }).said).not.toContain('time signature');
});

test('notes stay with the clips when the tempo is out of reach', () => {
  // Beat 2 at 600 BPM is at 0.2 s, whatever tempo the song gets here.
  const { p, t } = one({ type: 'piano', regions: [clip({ sampleId: 'm' })] }, { metronome: { bpm: 600 } }, { midi: notesAt(600) });
  expect(p.bpm).toBe(400);
  expect((t.regions[0] as MidiRegion).notes[0]!.start).toBeCloseTo(0.2, 6);
});

test('fields and lanes nobody knows are named, wherever they are', () => {
  const { said } = one({ loopPack: { id: 1 }, automation: { mood: line, id: 'x' }, effects: [{ slug: 'gain', params: {}, sidechain: 'drums' }] }, { trackGroups: [{ id: 'g', name: 'G', tilt: 2 }], auxChannels: [{ id: 'aux1', auxSends: [{ id: 'aux2' }] }] });
  expect(said).toContain('with \'Vox\' that OpenLabanda.Studio doesn\'t know: loopPack, mood and sidechain');
  expect(said).toContain('with this song that OpenLabanda.Studio doesn\'t know: tilt and auxSends');
});

test('a send to nowhere is said', () => {
  expect(one({ auxSends: [{ sendLevel: 0.5 }] }).said).toContain('sent to a shared effect that BandLab doesn\'t name');
  expect(one({ auxSends: [{ sendLevel: 0 }] }).said).not.toContain('shared effect');
});

test('a track with only the name of a preset, or something unknown, plays BandLab\'s recording', () => {
  const renders = { t: 'renders/t.wav' };
  const { t, said } = one({ preset: 'vocalMagic_v2', effects: [], regions: [clip()] }, {}, { renders });
  expect(t.playback).toBe('exact');
  expect(said).toContain('only saved the name of the effect preset \'vocalMagic_v2\'');
  expect(one({ regions: [clip({ warp: 2 })] }, {}, { renders }).t.playback).toBe('exact');
  for (const preset of ['none', 'custom', null]) expect(one({ preset, effects: [], regions: [clip()] }, {}, { renders })).toMatchObject({ t: { playback: 'editable' }, said: '' });
});

test('two tracks with one id don\'t both play the one recording', () => {
  const p = parse({ tracks: [1, 2].map((n) => ({ id: 't', name: `Vox ${n}`, type: 'voice', effects: [{ slug: 'chorus' }], regions: [clip()] })) }, { renders: { t: 'renders/t.wav' } });
  expect(p.tracks.map((t) => t.exact !== null)).toEqual([true, false]);
  expect(p.origin!.notes.map((n) => n.text)).toContain('BandLab\'s own recording of \'Vox 2\' is not in the export, so the track plays from its clips.');
});

test('vocal tuning without a readable root doesn\'t pull to C', () => {
  const { t, said } = one({ autoPitch: { scale: 'scale_major', tonic: null, bypass: false } });
  expect(t.autoPitch!.scale).toHaveLength(12);
  expect(said).toContain('tunes to the nearest note of any kind');
});

test('sampler sounds play on all of their keys and cut each other off', () => {
  const kit = (more: object = {}) => one({ type: 'sampler', regions: [clip({ sampleId: 'm' })], samplerKit: { kit: { layers: [
    { pitch: 60, sampleId: 's', pitchShift: -1, minKeyRange: 58, maxKeyRange: 62, mutexGroups: ['hat'] }, { pitch: 61, sampleId: 'u', mutexGroups: ['hat'] }, { pitch: 61, sampleId: 's' }, { pitch: 70, sampleId: 's', mutexGroups: [] },
  ], ...more } } });
  const { t, said } = kit();
  const pads = Object.fromEntries(t.instrument!.pads!.map((x) => [x.pitch, [x.tune, x.chokeGroup]]));
  expect(pads).toEqual({ 58: [-3, 1], 59: [-2, 1], 60: [-1, 1], 61: [0, 1], 62: [1, 1], 70: [0, 0] });
  expect(said).toContain('1 sampler sound on \'Vox\' shares a key with another');
  expect(said).not.toContain('Export again');
  expect(kit({ transposable: false }).t.instrument!.pads!.find((x) => x.pitch === 58)!.tune).toBe(-1);
});

test('a sampler pad keeps its own attack, release and loop, and a tone nobody can read is left out', () => {
  const pads = (layer: object) => one({ type: 'sampler', regions: [clip({ sampleId: 'm' })], samplerKit: { kit: { layers: [{ pitch: 60, sampleId: 's', ...layer }] } } }).t.instrument!.pads!;
  expect(pads({ launchMode: 1, attackTime: 0.2, releaseTime: 0.5, isLoop: false, tone: 720, isToneEnabled: true, color: 0 })).toEqual([
    { ...pads({})[0], oneShot: false, attack: 0.2, release: 0.5, assetId: expect.any(String) }]);
  expect(pads({ launchMode: 0, isLoop: true, attackTime: 0, releaseTime: 0 })[0]).toMatchObject({ loop: true, oneShot: false, attack: 0.001, release: 0.005 });
  // Nothing is made up for a pad that says nothing, or nonsense.
  for (const layer of [{}, { attackTime: 'x', releaseTime: null, isLoop: 'yes' }]) expect(pads(layer)[0]).not.toMatchObject({ attack: expect.anything() });
  expect(Object.keys(pads({ attackTime: 'x', releaseTime: null, isLoop: 'yes' })[0]!)).toEqual(Object.keys(pads({})[0]!));
});

test('a sampler without its sounds gets a drum kit', () => {
  expect(one({ type: 'sampler', regions: [clip({ sampleId: 'm' })], samplerKit: 'kit-1' }).t).toMatchObject({ kind: 'drums', instrument: { id: 'studio-kit' } });
});

test('another version of an effect gets the one we have, and that is said', () => {
  const { t, said } = one({ effects: ['gater', 'springReverb', 'ddelayPlus3', 'gain4', 'warp2'].map((slug) => ({ slug, params: {} })) });
  expect(t.effects.map((e) => e.type)).toEqual(['chopper', 'spring-reverb', 'wide-delay', 'gain', 'bandlab:warp2']);
  expect(said).toContain('Chopper, Spring Reverb, Wide Delay and Gain on \'Vox\' are our own versions');
  expect(said).toContain('doesn\'t have the effect \'warp2\'');
});

const wave = (seconds: number, step: number) => Float32Array.from({ length: seconds * 44100 }, (_, i) => Math.sin(i / step) * Math.sin(i / 4000) * 0.3);
/** A plain track and one with a sound that isn't one, and the finished mix of what both should be. */
async function damaged(more: { render?: Blob; clips?: object[]; mix?: boolean } = {}) {
  const [a, b] = [wave(2, 9), wave(2, 31)];
  const file = (x: Float32Array) => new Blob([wavFile([x]) as Uint8Array<ArrayBuffer>]);
  const mix = a.map((_, i) => (i < 44 ? 0 : a[i - 44]! + b[i - 44]!));
  const files = new Map([['samples/a.wav', file(a)], ['samples/bad.wav', new Blob(['no sound'])], ['mixdown.wav', file(mix)], ...(more.render ? [['renders/v.wav', more.render] as const] : [])]);
  const result = await importBandlab({
    manifest: { format: 'openlab-bandlab-export', version: 1, files: { samples: { a: 'samples/a.wav', bad: 'samples/bad.wav' }, renders: more.render ? { v: 'renders/v.wav' } : {}, mixdown: more.mix === false ? null : 'mixdown.wav' } },
    revision: { id: 'r', tracks: [{ id: 'g', name: 'Gtr', type: 'guitar', regions: [clip({ sampleId: 'a' })] }, { id: 'v', name: 'Vox', type: 'voice', regions: more.clips ?? [clip({ sampleId: 'bad' })] }] }, files,
  }, deps);
  const p = await finishImport(result, undefined, standIns());
  return { p, vox: p.tracks[1]!, said: p.origin!.notes.map((n) => n.text).join('\n'), result, sound: file(b) };
}

test('one damaged sound doesn\'t keep the song from being lined up with its mix', async () => {
  const { p, vox, said } = await damaged();
  expect(said).not.toContain('could not be compared');
  expect(Math.round(p.exactMix!.delay * 44100)).toBe(44);
  expect(usableMix(p)).toBeTruthy();
  expect(vox.regions).toEqual([]);
  expect(said).toContain('1 clip on \'Vox\' can\'t be read and will be silent.');
  expect((await damaged({ mix: false })).said).toContain('1 clip on \'Vox\' can\'t be read');
});

test('a plain track with a damaged sound plays BandLab\'s recording of it', async () => {
  const { sound } = await damaged();
  const { vox, said, p, result } = await damaged({ render: sound });
  expect(vox).toMatchObject({ playback: 'exact', regions: [] });
  expect(said).toContain('1 clip on \'Vox\' can\'t be read and will be missing when the track is set to Editable.');
  const store = new AudioStore(async (id) => result.assets.get(id));
  await store.loadProject(p);
  expect((await renderProject({ ...p, exactMix: null }, store)).duration).toBeCloseTo(2, 2);
});

test('one clip far behind the song doesn\'t make its import render all the silence before it', async () => {
  const Context = globalThis.OfflineAudioContext;
  const seconds: number[] = [];
  vi.stubGlobal('OfflineAudioContext', class extends Context {
    constructor(...args: [number, number, number]) { super(...args); seconds.push(args[1] / args[2]); }
  });
  const { p } = await damaged({ clips: [clip({ sampleId: 'a', startPosition: 300, endPosition: 302 })] }).finally(() => vi.unstubAllGlobals());
  expect(Math.max(...seconds)).toBeLessThan(10);
  expect(Math.round(p.exactMix!.delay * 44100)).toBe(44);
  expect((p.tracks[1]!.regions[0] as AudioRegion).start).toBe(300);
});

test('a file that is sent twice doesn\'t stop the song', async () => {
  const opener = { closed: false, postMessage: () => {}, get parent() { return this; } };
  const win = Object.assign(new EventTarget(), { opener, setInterval: () => 0, clearInterval: () => {} });
  const song = receiveBandlab(win as unknown as Window);
  const hear = (data: object) => win.dispatchEvent(Object.assign(new Event('message'), { source: win.opener, origin: 'https://www.bandlab.com', data: { openlab: 1, ...data } }));
  hear({ type: 'begin', manifest: {}, revision: {} });
  for (const text of ['one', 'two']) {
    hear({ type: 'file', path: 'renders/t.wav', blob: new Blob([text]) });
    await new Promise((done) => { setTimeout(done, 20); });
  }
  hear({ type: 'end', problems: [], files: {} });
  expect(await (await song).files.get('renders/t.wav')!.text()).toBe('two');
});

test('a song of an hour with thousands of clips and notes is read in a moment', async () => {
  const notes = Array.from({ length: 20_000 }, (_, i) => ({ beat: i / 4, beats: 0.2, pitch: 36 + (i % 40), velocity: 0.7 }));
  const track = (n: number) => ({
    id: `t${n}`, name: `T${n}`, type: n % 4 ? 'voice' : 'drum-machine', effects: [{ slug: 'compressor', params: { threshold: -20 }, automation: { threshold: Array.from({ length: 500 }, (_, i) => ({ position: i * 7, value: -20 - (i % 9) })) } }],
    regions: Array.from({ length: n % 4 ? 200 : 4 }, (_, i) => clip({ sampleId: n % 4 ? 's' : 'm', name: `c${i}`, startPosition: i * 17, endPosition: n % 4 ? i * 17 + 15 : 3600 })),
    automation: { volume: Array.from({ length: 1000 }, (_, i) => ({ position: i * 3.6, value: (i % 10) / 10 })) },
  });
  const revision = { tracks: Array.from({ length: 60 }, (_, n) => track(n)) };
  const midi = readMidi(midiFile(notes, 120));
  const from = performance.now();
  const p: Project = validateProject(parse(revision, { midi }));
  expect(performance.now() - from).toBeLessThan(5000);
  expect(p.tracks.reduce((sum, t) => sum + t.regions.length, 0)).toBe(45 * 200 + 15 * 4);
  expect(p.tracks[0]!.regions[3]).toMatchObject({ start: 51, duration: 3549 });
  expect((p.tracks[0]!.regions[0] as MidiRegion).notes).toHaveLength(20_000);
});

test('a song without tracks opens with its finished mix', async () => {
  const mix = new Blob([wavFile([wave(1, 9)]) as Uint8Array<ArrayBuffer>]);
  const p = await finishImport(await importBandlab({ manifest: { format: 'openlab-bandlab-export', version: 1, files: { mixdown: 'mixdown.wav' } }, revision: { id: 'r' }, files: new Map([['mixdown.wav', mix]]) }, deps));
  expect(p.tracks).toEqual([]);
  expect(usableMix(p)).toBeTruthy();
});

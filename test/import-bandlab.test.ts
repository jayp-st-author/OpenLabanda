import { beforeAll, expect, test } from 'vitest';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { matchImported } from '../src/instruments/registry.ts';
import { addRegionAudio, frameAt, needsStretch } from '../src/engine/regions.ts';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { finishImport } from '../src/import/finish.ts';
import { parseRevision } from '../src/import/bandlab/parse.ts';
import { songHash } from '../src/import/bandlab/song.ts';
import type { ManifestFiles } from '../src/import/bandlab/parse.ts';
import type { ImportResult } from '../src/import/types.ts';
import { automationAt, isAsImported, updateTrack, usableMix } from '../src/model/ops.ts';
import type { AudioRegion, MidiRegion } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { makeSong, MIX_DELAY, midiFile, wavFile, zipOf } from './fixtures/make-song.ts';
import type { Song } from './fixtures/make-song.ts';
import { deps, readMidi } from './fixtures/stand-ins.ts';

const files = (over: Partial<ManifestFiles> = {}): ManifestFiles => ({ samples: {}, renders: {}, mixdown: 'mixdown.m4a', ...over });
const parse = (revision: unknown, f = files(), more = {}) => parseRevision(revision, f, { ...deps, ...more }).project;
const texts = (p: { origin?: { notes: { text: string }[] } }) => p.origin!.notes.map((n) => n.text);

test('settings that mean something else in BandLab are translated, in automation too', () => {
  const parsed = (slug: string, params: object, automation = {}) => parseRevision(
    { metronome: { bpm: 60 }, tracks: [{ id: 't', effects: [{ slug, params, automation }] }] },
    files(), { ...deps, effectForBandlab, resolveParams },
  ).project;
  const effect = (slug: string, params: object, automation = {}) => parsed(slug, params, automation).tracks[0]!;
  const params = (slug: string, given: object) => effect(slug, given).effects[0]!.params;
  // No echo sounds sooner than 0.106 s, and the level slider goes further than it says.
  expect(params('ddelay', { time: 0.018 })).toMatchObject({ time: 0.1057 });
  expect(params('ddelay', { time: 0.4 })).toMatchObject({ time: 0.4 });
  expect(params('bossGE7', { level: 9, gainAt100Hz: 3 })).toMatchObject({ level: 15, gainAt100Hz: 3 });
  // What the threshold takes away comes back at the end, also when input was omitted.
  expect(params('cleanLimiter', { input: 6, threshold: -9 })).toMatchObject({ input: 15, threshold: 0 });
  expect(params('cleanLimiter', { threshold: -12 })).toMatchObject({ input: 12, threshold: 0 });
  // The size of this one is no length: 2 rings for half a second, 8.8 for two.
  expect(params('reverbHybrid', { roomSize: 2 }).roomSize).toBeCloseTo(0.5, 1);
  expect(params('reverbHybrid', { roomSize: 8.8 }).roomSize).toBeCloseTo(2, 0);
  const moved = effect('cleanLimiter', { input: 0, threshold: -9 }, { input: [{ position: 1, value: 3 }] });
  expect(Object.values(moved.automation)[0]).toMatchObject([{ value: 12 }]);
  // Moving the limiter's threshold moves its input instead; both lanes combine, and clipping past 24 dB is noted.
  const thrMoved = effect('cleanLimiter', { input: 0, threshold: -3 }, { threshold: [{ position: 0, value: -3 }, { position: 5, value: -20 }] });
  expect(Object.keys(thrMoved.automation)).toEqual([`fx:${thrMoved.effects[0]!.id}:input`]);
  expect(Object.values(thrMoved.automation)[0]).toEqual([{ time: 0, value: 3 }, { time: 5, value: 20 }]);
  const both = parsed('cleanLimiter', { input: 0, threshold: -3 }, {
    input: [{ position: 0, value: 0 }, { position: 4, value: 10 }],
    threshold: [{ position: 0, value: -3 }, { position: 2, value: -10 }, { position: 4, value: -20 }],
  });
  const bothPts = Object.values(both.tracks[0]!.automation)[0]!;
  expect(automationAt(bothPts, 0)).toBeCloseTo(3, 5);
  expect(automationAt(bothPts, 2)).toBeCloseTo(15, 5);
  expect(automationAt(bothPts, 4)).toBeCloseTo(24, 5);
  expect(texts(both).join(' ')).toContain('Some settings of Clean Limiter');
  // Curved translations add intermediate points so the middle matches instead of drifting along a straight line.
  const curved = Object.values(effect('reverbHybrid', { roomSize: 2 }, { roomSize: [{ position: 0, value: 2 }, { position: 4, value: 8.8 }] }).automation)[0]!;
  expect(curved.length).toBeGreaterThan(2);
  expect(automationAt(curved, 2)).toBeCloseTo(1 / (2.435 - 0.2205 * 5.4), 2);
  // A choice lane carries names rather than numbers and is noted as staying still.
  expect(texts(parsed('la2aCompr', {}, { mode: [{ position: 0, value: 'limit' }] })).join(' ')).toContain('stays still');
});

test('the song is known by a hash of its own id, the same for every version of it', async () => {
  const of = await songHash({ id: 'version-1', song: { id: 'song-1' } });
  expect(of).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  expect(await songHash({ id: 'version-2', songId: 'song-1', song: { name: 'Tune' } })).toBe(of);
  expect(await songHash({ id: 'version-2', song: { id: 'song-2' } })).not.toBe(of);
  expect([await songHash({ id: 'song-1', song: null }), await songHash({}), await songHash(null)]).toEqual([of, undefined, undefined]);
});

test('song settings', () => {
  const p = parse({
    id: 'r1', song: { name: 'Tune' }, description: 'About', lyrics: 'La', key: 'Bbm', volume: 0.5,
    metronome: { bpm: 87.5, signature: { notesCount: 6, noteValue: 8 } }, mastering: { preset: 'Club', intensity: 30, bypass: false },
    trackGroups: [{ id: 'g', name: 'Vocals', colorName: 'Violet' }], tracks: [{ id: 't', trackGroupId: 'g', color: '#AABBCC' }, { id: 'u', trackGroupId: 'gone' }],
  });
  expect(p).toMatchObject({
    name: 'Tune', notes: 'About\n\nLa', key: 'A#m', masterVolume: 0.5, bpm: 87.5, timeSignature: [6, 8],
    mastering: { preset: 'balanced', intensity: 0.3, bypass: false, learned: { name: 'Club', intensity: 0.3 } }, origin: { app: 'bandlab', revisionId: 'r1' },
  });
  expect(p.groups[0]!.name).toBe('Vocals');
  expect(p.tracks.map((t) => t.groupId)).toEqual([p.groups[0]!.id, null]);
  expect(p.tracks[0]!.color).toBe('#aabbcc');
  expect(p.assets[p.origin!.mixdownAssetId!]).toMatchObject({ kind: 'audio', ext: 'm4a' });
  expect(texts(p)).toEqual(['Lyrics and description are under Lyrics and notes.']);
});

test.each([['C', 'C'], ['F#m', 'F#m'], ['A minor', 'Am'], ['A major', 'A'], ['C# minor', 'C#m'], ['Db major', 'C#'], ['CM', 'C'], ['H', null], ['', null], [7, null]])('key %s', (given, key) => {
  expect(parse({ key: given }).key).toBe(key);
});

test('mastering: ours stands in, with BandLab\'s name kept for the finishing step', () => {
  const mix = (mastering: unknown, f = files()) => parse({ mastering }, f);
  const about = (p: ReturnType<typeof mix>) => p.origin!.notes.filter((n) => n.text.includes('mastering'));
  const p = mix({ preset: 'cdMaster' });
  expect(p.mastering).toEqual({ preset: 'balanced', learned: { name: 'Universal', intensity: 1, ceiling: 1, table: [] }, intensity: 1, bypass: false, input: 1, low: 0, mid: 0, high: 0 });
  expect(p.exactMix ?? null).toBeNull();
  expect(about(p)).toEqual([]);
  expect(mix(null).mastering).toBeNull();
  for (const [id, name] of [['tapeWarmth', 'Tape Warmth'], ['bass-boost', 'Bass boost']]) expect(mix({ preset: id }).mastering!.learned!.name).toBe(name);

  const without = mix({ preset: 'cdMaster' }, files({ mixdown: null }));
  expect(without.mastering).not.toHaveProperty('learned');
  expect(about(without)).toEqual([{ level: 'approximate', trackId: null, text: 'BandLab\'s mastering "Universal" was replaced by our Balanced mastering, so it may sound a little different.' }]);
  expect(about(mix({ preset: 'cdMaster', bypass: true }, files({ mixdown: null })))).toEqual([]);

  const set = { preset: 'cdMaster', intensity: 40, inputGain: 20, lowFreqGain: -3, midFreqGain: 1, highFreqGain: 2 };
  expect(mix(set).mastering).toMatchObject({ intensity: 0.4, input: 10, low: -3, mid: 1, high: 2 });
  expect(mix({ ...set, eqBypass: true }).mastering).toMatchObject({ input: 10, low: 0, mid: 0, high: 0 });
});

test('clips: seconds, gain, speed and pitch', () => {
  const region = {
    id: 'r', name: 'Hook', sampleId: 's', startPosition: 2, endPosition: 5, sampleOffset: -0.5, loopLength: 1.5, playbackRate: 1.25,
    pitchShift: -3, pitchTimeCorrection: null, gain: 3.6, fadeIn: 0.1, fadeOut: 9,
  };
  const { project, assetPaths } = parseRevision(
    { samples: [{ id: 's', name: 'Take', isMidi: false }], tracks: [{ id: 't', name: 'Vox', type: 'voice', regions: [region, { sampleId: 's', startPosition: 3, endPosition: 3 }] }] },
    files({ samples: { s: 'samples/s.m4a' }, renders: { t: 'renders/t.wav' } }), deps,
  );
  const [track] = project.tracks;
  expect(track!.regions).toEqual([{
    id: expect.any(String), type: 'audio', name: 'Hook', assetId: expect.any(String), start: 2, duration: 3, offset: -0.625, loopLength: 1.5, // BandLab's offset is timeline time, ours the sound's own
    playbackRate: 1.25, pitchShift: -3, preservePitch: true, gain: 3.6, fadeIn: 0.1, fadeOut: 3, muted: false, reversed: false,
    stretch: { start: 2, offset: -0.625, loopLength: 1.5, into: 0 },
  }]);
  expect(assetPaths.get((track!.regions[0] as AudioRegion).assetId)).toBe('samples/s.m4a');
  expect(assetPaths.get(track!.exact!.assetId)).toBe('renders/t.wav');
  expect(track).toMatchObject({ kind: 'audio', playback: 'exact' });
});

test.each([[true, true], [false, false], [null, true], [undefined, true]])('pitch correction %s keeps the pitch: %s', (pitchTimeCorrection, keeps) => {
  const p = parse({ tracks: [{ id: 't', regions: [{ sampleId: 's', startPosition: 0, endPosition: 1, playbackRate: 2, pitchTimeCorrection }] }] }, files({ samples: { s: 'samples/s.wav' } }));
  expect(p.tracks[0]!.regions[0]).toMatchObject({ preservePitch: keeps });
});

test('a negative speed plays the clip backwards, at that speed', () => {
  const of = (playbackRate: number) => parse({ tracks: [{ id: 't', regions: [{ sampleId: 's', startPosition: 0, endPosition: 2, sampleOffset: 0.5, playbackRate }] }] },
    files({ samples: { s: 'samples/s.wav' } })).tracks[0]!.regions[0];
  expect(of(-0.8)).toMatchObject({ playbackRate: 0.8, reversed: true, offset: 0.4 });
  expect(of(-1)).toMatchObject({ playbackRate: 1, reversed: true, offset: 0.5 });
  expect(of(0)).toMatchObject({ playbackRate: 1, reversed: false });
});

test('a backwards clip counts from the end of its file, with the silence that fills the last packet', () => {
  const of = (playbackRate: number, frames: number) => (parse({ tracks: [{ id: 't', regions: [{ sampleId: 's', startPosition: 0, endPosition: 2, sampleOffset: 0.5, playbackRate }] }] },
    files({ samples: { s: 'samples/s.m4a' } }), { durations: new Map([['samples/s.m4a', frames / 44100]]) }).tracks[0]!.regions[0] as AudioRegion).offset * 44100;
  // 283 packets hold 289,792 samples, of which 686 are silence.
  expect(of(-1, 289_106)).toBeCloseTo(22050 - 686, 6);
  expect(of(-0.6, 289_106) - of(-0.6, 289_792)).toBeCloseTo(-686, 6);
  // A browser that leaves the silence in, and a clip that plays forwards.
  expect(of(-1, 289_792)).toBeCloseTo(22050, 6);
  expect(of(1, 289_106)).toBeCloseTo(22050, 6);
});

test('the import measures a sound that is played backwards', async () => {
  const manifest = { format: 'openlab-bandlab-export', version: 1, files: { samples: { s: 'samples/s.wav' }, renders: {}, mixdown: null } };
  const region = { sampleId: 's', startPosition: 0, endPosition: 0.01, sampleOffset: 0, playbackRate: -1 };
  const { project } = await importBandlab(await zipOf({ 'manifest.json': manifest, 'revision.json': { samples: [{ id: 's' }], tracks: [{ id: 't', type: 'voice', regions: [region] }] } }, [['samples/s.wav', wavFile([new Float32Array(1500)])]]), deps);
  expect((project.tracks[0]!.regions[0] as AudioRegion).offset * 44100).toBeCloseTo(1500 - 2048, 6);
});

test('clips with another speed or pitch stretch as BandLab does, from where they begin', () => {
  const clip = (more: object) => parse({ tracks: [{ id: 't', regions: [{ sampleId: 's', startPosition: 1, endPosition: 3, sampleOffset: 1, ...more }] }] },
    files({ samples: { s: 'samples/s.wav' } })).tracks[0]!.regions[0] as AudioRegion;
  expect(clip({ playbackRate: 0.7 })).toMatchObject({ offset: 0.7, stretch: { start: 1, offset: 0.7, loopLength: 0, into: 0 } });
  expect(clip({ pitchShift: -2, loopLength: 1 })).toMatchObject({ offset: 1, stretch: { start: 1, offset: 1, loopLength: 1, into: 0 } });
  // A clip that began before the song goes on with the same sound.
  expect(clip({ playbackRate: 0.5, startPosition: -1 })).toMatchObject({ start: 0, offset: 1, stretch: { start: -1, offset: 0.5, into: 1 } });
  for (const plain of [{}, { playbackRate: 0.7, pitchTimeCorrection: false }]) expect(clip(plain).stretch).toBeUndefined();
});

test('a track of plain clips plays from them, any other from BandLab\'s render', () => {
  const clip = { sampleId: 's', startPosition: 0, endPosition: 1, gain: 3.6 };
  const track = (more: object, clips: object[] = [clip]) => {
    const p = parse({ metronome: { bpm: 90 }, tracks: [{ id: 't', name: 'Vox', type: 'voice', regions: clips, ...more }] },
      files({ samples: { s: 'samples/s.wav', m: 'samples/m.mid' }, renders: { t: 'renders/t.wav' } }), { midi: new Map([['samples/m.mid', { bpm: 120, tracks: [] }]]) });
    expect(p.tracks[0]!.exact).not.toBeNull();
    return { playback: p.tracks[0]!.playback, notes: texts(p) };
  };
  const off = { slug: 'limiter', bypass: true, params: {}, automation: { odd: [{ position: 0, value: 1 }] } };
  for (const more of [{}, { autoPitch: { scale: 'scale_major', bypass: true } }, { effects: [off, { slug: 'nobody-knows', bypass: true }] }]) {
    expect(track(more)).toEqual({ playback: 'editable', notes: [] });
  }
  for (const more of [{ autoPitch: { scale: 'scale_major', bypass: false } }, { effects: [{ slug: 'visualEq' }] }, { effects: [{ slug: 'nobody-knows' }] }]) {
    expect(track(more).playback).toBe('exact');
  }
  for (const odd of [{ pitchShift: 1 }, { playbackRate: 1.5 }, { playbackRate: -1 }, { sampleId: 'm' }, { sampleId: 'lost' }]) expect(track({}, [clip, { ...clip, ...odd }]).playback).toBe('exact');
  expect(track({}, []).playback).toBe('exact');
});

test('mixer, automation in timeline seconds, sends and effects', () => {
  const p = parse({
    metronome: { bpm: 90 }, auxChannels: [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 0.6, effects: null }],
    tracks: [{
      id: 't', name: 'Vox', type: 'voice', colorName: 'Red', volume: 1.4, pan: -0.25, fxMix: 0.8, isMuted: true, isSolo: true,
      automation: { volume: [{ position: 6, value: 0.5 }, { position: 3, value: 1 }, { position: null, value: 1 }], pan: [], fxMix: null },
      auxSends: [{ id: 'aux1', sendLevel: 0.3, automation: [{ position: 1.5, value: 0.2 }] }],
      effects: { effects: [
        { slug: 'limiter', bypass: false, params: { mix: 0.25, odd: { a: 1 } }, automation: { mix: [{ position: 3, value: 2 }], odd: [{ position: 0, value: 1 }] } },
        { slug: 'space-warp', bypass: true, params: { depth: 4, on: true }, automation: { depth: [{ position: 0, value: 5 }] } },
      ] },
    }],
  });
  const track = p.tracks[0]!;
  const [bus] = p.buses;
  const [known, unknown] = track.effects;
  expect(track).toMatchObject({ volume: 1.4, pan: -0.25, fxMix: 0.8, muted: true, solo: true, playback: 'editable', exact: null, color: '#e8734a' });
  // BandLab's own mix has nothing of this reverb, so ours waits until someone turns it up.
  expect(bus).toMatchObject({ returnLevel: 0, effects: [{ type: 'room', params: { dryWetMix: 1 } }] });
  expect(track.sends).toEqual([{ busId: bus!.id, level: 0.3 }]);
  expect(known).toMatchObject({ type: 'squash', bypass: false, params: { mix: 0.25, amount: 9 } });
  expect(unknown).toMatchObject({ type: 'bandlab:space-warp', bypass: true, params: { depth: 4, on: true } });
  expect(track.automation).toEqual({
    volume: [{ time: 3, value: 1 }, { time: 6, value: 0.5 }],
    [`send:${bus!.id}`]: [{ time: 1.5, value: 0.2 }],
    [`fx:${known!.id}:mix`]: [{ time: 3, value: 0.75 }], // kept inside the effect's range
    [`fx:${unknown!.id}:depth`]: [{ time: 0, value: 5 }],
  });
});

test('auto pitch reads tonic and scale, not the stale notes', () => {
  const tuned = (autoPitch: unknown) => parse({ tracks: [{ id: 't', autoPitch }] }).tracks[0]!.autoPitch;
  expect(tuned({ slug: 'classic', scale: 'scale_major', tonic: 'tonic_CSharp', targetNotes: [0, 5], responseTime: 0.25, mix: 0.9, bypass: false }))
    .toEqual({ importedName: 'classic', bypass: false, tonic: 1, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.75, mix: 0.9 });
  expect(tuned({ slug: 'classic', scale: 'scale_martian', tonic: null })!.scale).toHaveLength(12);
  expect(tuned({ tonic: 'tonic_Gs_Ab' })!.tonic).toBe(8);
  expect(tuned({ tonic: 'tonic_As_Bb' })!.tonic).toBe(10);
  expect(tuned({ tonic: 'tonic_B_Cb' })!.tonic).toBe(11);
  // A scale we have no name for still tunes to the notes that were chosen, here D, F# and A counted from D.
  expect(tuned({ slug: 'classic', scale: 'scale_custom', tonic: 'tonic_D', targetNotes: [9, 2, 6, 'x', 2] })).toMatchObject({ tonic: 2, scale: [0, 4, 7] });
  expect(tuned(null)).toBeNull();
});

test('nothing is lost silently: lyrics, kinds of tuning and fields BandLab adds later', () => {
  expect(parse({ description: 'About', lyrics: { content: 'La la\nla' } }).notes).toBe('About\n\nLa la\nla');
  expect(parse({ tracks: [{ name: 'Take ' }], lyrics: { content: '  Verse\n' } })).toMatchObject({ tracks: [{ name: 'Take ' }], notes: '  Verse\n' });
  const said = (track: object, song: object = {}, f = files()) => texts(parse({ ...song, tracks: [{ id: 't', name: 'Vox', ...track }] }, f)).join('\n');
  expect(said({ autoPitch: { slug: 'bigHarmony', scale: 'scale_minor', bypass: false } })).toMatch(/kind 'Big Harmony'\. OpenLabanda.Studio only tunes/);
  expect(said({ autoPitch: { slug: 'bigHarmony', scale: 'scale_minor', bypass: true } })).toContain('\'Big Harmony\', turned off');
  expect(said({ autoPitch: { slug: 'classic', scale: 'scale_minor', bypass: true } })).not.toContain('kind');
  const odd = said({ wobble: 3, quiet: null, off: false, none: [], regions: [{ warp: { on: true } }] }, { sparkle: 'yes', stamp: null });
  expect(odd).toContain('something with \'Vox\' that OpenLabanda.Studio doesn\'t know: wobble and warp.');
  expect(odd).toContain('something with this song that OpenLabanda.Studio doesn\'t know: sparkle.');
  for (const empty of ['quiet', 'off', 'none']) expect(odd).not.toContain(empty);
});

test('a sampler exported without pad sounds stays Exact and says what is missing', () => {
  const samplerKit = { kit: { layers: [{ pitch: 36, sampleId: 'lost' }] } };
  const p = parse({ tracks: [{ id: 's', type: 'sampler', samplerKit }] }, files({ renders: { s: 's.wav' } }));
  expect(p.tracks[0]).toMatchObject({ playback: 'exact', instrument: { id: 'sampler', pads: [] } });
  expect(texts(p).join(' ')).toContain('0 of 1 sampler sounds');
});

test('a damaged pad is reported on import instead of failing later when played', async () => {
  const result = await importBandlab({
    manifest: { format: 'openlab-bandlab-export', version: 1, files: { samples: { pad: 'pad.wav' } } },
    revision: { tracks: [{ type: 'sampler', samplerKit: { kit: { layers: [{ sampleId: 'pad', pitch: 36 }] } } }] },
    files: new Map([['pad.wav', new Blob(['invalid'])]]),
  }, deps);
  expect(texts(result.project).join(' ')).toContain('0 of 1 sampler sounds');
  expect(result.assets.size).toBe(0);
});

test('notes follow the beat, and a speed that says the same is applied once', () => {
  const notes = [{ beat: 2, beats: 1, pitch: 60, velocity: 1 }];
  const start = (fileBpm: number | null, playbackRate: number, type = 'piano', pitchShift = 0) => {
    const p = parse({
      metronome: { bpm: 60 }, samples: [{ id: 'm', isMidi: true }],
      tracks: [{ id: 't', type, regions: [{ sampleId: 'm', startPosition: 0, endPosition: 4, playbackRate, pitchShift }] }],
    }, files({ samples: { m: 'samples/m.mid' } }), { midi: new Map([['samples/m.mid', readMidi(midiFile(notes, fileBpm))]]) });
    const region = p.tracks[0]!.regions[0] as MidiRegion;
    return { kind: p.tracks[0]!.kind, at: +region.notes[0]!.start.toFixed(6), pitch: region.notes[0]!.pitch };
  };
  expect(start(60, 1)).toEqual({ kind: 'instrument', at: 2, pitch: 60 });
  expect(start(null, 1).at).toBe(2);
  expect(start(60, 2).at).toBe(1);
  expect(start(120, 0.5).at).toBe(2);
  expect(start(60, 1, 'piano', 5).pitch).toBe(65);
  expect(start(60, 1, 'drum-machine', 5)).toMatchObject({ kind: 'drums', pitch: 60 });
});

test('a clip lands on the sample where BandLab puts it, which rounds its start and its offset one by one', () => {
  const place = (start: number, offset: number) => {
    const r = parse({
      tracks: [{ id: 't', type: 'voice', regions: [{ sampleId: 's', startPosition: start / 44100, endPosition: 9, sampleOffset: offset / 44100 }] }],
    }, files({ samples: { s: 'samples/s.wav' } })).tracks[0]!.regions[0]!;
    return frameAt(r.start - r.offset, 44100);
  };
  expect(place(1000.4, 99.6)).toBe(900);
  expect(place(1000.6, 99.4)).toBe(902);
  expect(place(1000.2, 100.1)).toBe(900);
  // So close to halfway that our own rounding takes the next one.
  expect(place(1000.49995, 0)).toBe(1000);
});

test('the offset of notes is timeline time, whatever the clip\'s speed', () => {
  const p = parse({
    metronome: { bpm: 60 }, tracks: [{ id: 't', type: 'piano', regions: [{ sampleId: 'm', startPosition: 0, endPosition: 4, sampleOffset: 1, playbackRate: 2 }] }],
  }, files({ samples: { m: 'samples/m.mid' } }), { midi: new Map([['samples/m.mid', readMidi(midiFile([{ beat: 4, beats: 1, pitch: 60, velocity: 1 }], 60))]]) });
  expect(p.tracks[0]!.regions[0]).toMatchObject({ offset: 1, notes: [{ start: 2 }] });
});

test('a track that is one whole sample becomes one clip, except for BandLab\'s placeholders', () => {
  const regions = (sample: object) => parse(
    { duration: 9, samples: [{ id: 's', ...sample }], tracks: [{ id: 't', sampleId: 's', regions: [] }] }, files({ samples: { s: 'samples/s.wav' } }),
  ).tracks[0]!.regions;
  expect(regions({ name: 'Take' })).toMatchObject([{ start: 0, duration: 9 }]);
  expect(regions({ status: 'Empty' })).toEqual([]);
  expect(regions({ name: 'regions-mix' })).toEqual([]);
});

test.each<[string, unknown]>([
  ['nothing', null], ['a list', []], ['text', 'x'], ['an empty object', {}],
  ['nulls', { song: null, metronome: null, samples: null, tracks: [null, {}, { regions: [null, {}], effects: [null, {}], auxSends: [{}], automation: null }] }],
  ['wrong types', {
    song: 5, key: {}, volume: 'loud', metronome: { bpm: -3, signature: { notesCount: 'x', noteValue: 5 } }, mastering: 'x', samples: {}, trackGroups: 'g',
    auxChannels: [{ id: 'aux1', effects: 'x' }],
    tracks: [{ id: 7, order: 'z', name: {}, type: 9, volume: NaN, regions: { a: 1 }, effects: 3, automation: { volume: 4 }, patterns: 'x', samplerKit: 3, autoPitch: 'x' },
      { id: '__proto__', regions: [{ sampleId: 'constructor', startPosition: 0, endPosition: 1 }] }],
  }],
])('survives %s', (_, revision) => {
  const p = parse(revision);
  expect(p.bpm).toBe(120);
  expect(p.timeSignature).toEqual([4, 4]);
  expect(JSON.parse(JSON.stringify(p))).toEqual(p); // plain, finite data
  expect(() => validateProject(JSON.parse(JSON.stringify(p)))).not.toThrow();
});

test('names from the file never reach what every object inherits', () => {
  for (const word of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const p = parse({
      trackGroups: [{ id: word, colorName: word }],
      tracks: [{ id: word, type: word, colorName: word, trackGroupId: word, soundbank: word, autoPitch: { scale: `scale_${word}`, tonic: word, bypass: false }, auxSends: [{ id: word, sendLevel: 1 }],
        effects: [{ slug: word, params: { [word]: 1 }, automation: { [word]: [{ position: 0, value: 1 }] } }], regions: [{ sampleId: word, startPosition: 0, endPosition: 1 }] }],
    });
    expect(() => validateProject(p)).not.toThrow();
    expect(p.tracks[0]!.autoPitch!.scale, word).toHaveLength(12);
    expect(p.tracks[0]!.color, word).toMatch(/^#/);
  }
});

test('numbers out of all proportion are brought back to something playable', () => {
  const clip = { sampleId: 's', startPosition: 0, endPosition: 1 };
  const region = (more: object) => parse({ tracks: [{ id: 't', regions: [{ ...clip, ...more }] }] }, files({ samples: { s: 'samples/s.wav' } })).tracks[0]!.regions[0] as AudioRegion;
  expect(region({ sampleOffset: 1e308, playbackRate: 10 }).offset).toBeLessThan(1e7);
  expect(region({ sampleOffset: -1e308, playbackRate: 10 }).offset).toBeGreaterThan(-1e7);
  expect(region({ playbackRate: 1e-320 }).playbackRate).toBeGreaterThan(0.01);
  expect(region({ endPosition: 1e308 }).duration).toBeLessThan(1e6);
  const moving = { tracks: [{ id: 't', automation: { volume: [{ position: 4, value: 1 }, { position: 1e308, value: 1 }] } }] };
  for (const [bpm, set] of [[1e-320, 20], [1e300, 400]] as const) {
    const p = parse({ metronome: { bpm }, ...moving });
    expect(p.bpm).toBe(set);
    expect(() => validateProject(p)).not.toThrow();
    expect(texts(p)).toEqual([`OpenLabanda.Studio can't play at the song's own tempo, so it is set to ${set} BPM.`]);
  }
});

test('whatever a field holds, the result is a valid project', () => {
  const garbage = [
    null, true, false, 0, -0, -1, 0.5, 7, 1e-320, -1e-320, 1e308, -1e308, Infinity, NaN, '', ' ', 'x', '1e308', '-5', 'constructor', '__proto__', 'tonic_', '#12345', '\u0000', '夜', [], [null], [[]], ['x'], [{}], {},
    { a: 1 }, JSON.parse('{"__proto__": 1, "id": "s", "effects": [{}]}'),
  ];
  const line = [{ position: 1, value: 0.5 }, { position: 2, value: 1 }];
  const base = {
    id: 'r', name: 'n', song: { name: 'Song' }, description: 'd', lyrics: 'l', key: 'C# minor', volume: 0.9, duration: 8, metronome: { bpm: 90, signature: { notesCount: 6, noteValue: 8 } },
    mastering: { preset: 'cdMaster', intensity: 60, bypass: false, inputGain: 1, lowFreqGain: 1, midFreqGain: 1, highFreqGain: 1, eqBypass: false },
    samples: [{ id: 's', name: 'Take', status: 'Ready', isMidi: false }, { id: 'm', name: 'Notes', status: 'Ready', isMidi: true }],
    auxChannels: [{ id: 'aux1', name: 'Echo', preset: 'sharedReverb', returnLevel: 0.5, automation: { returnLevel: line }, effects: [{ slug: 'chorus', bypass: false, params: { rate: 1 }, automation: { rate: line } }] }],
    trackGroups: [{ id: 'g', name: 'G', colorName: 'Red' }],
    tracks: [
      {
        id: 't', order: 1, name: 'Vox', type: 'voice', soundbank: null, volume: 1, pan: 0, fxMix: 1, isMuted: false, isSolo: false, color: '#aabbcc', trackGroupId: 'g', sampleId: 's', patterns: [{ steps: 'x-' }],
        automation: { volume: line, pan: line, fxMix: line }, autoPitch: { bypass: false, mix: 1, responseTime: 0.2, scale: 'scale_major', slug: 'classic', tonic: 'tonic_C' },
        effects: { effects: [{ slug: 'compressor', bypass: false, params: { threshold: -20, ratio: 3 }, automation: { threshold: line } }, { slug: 'delay', params: { syncDelay: 'eighthNote' } }, { slug: 'new', params: { a: 1 }, automation: { a: line } }] },
        auxSends: [{ id: 'aux1', sendLevel: 0.3, automation: line }],
        regions: [{ id: 'x', name: 'Clip', sampleId: 's', startPosition: 1, endPosition: 3, sampleOffset: 0.5, loopLength: 1, playbackRate: 1.5, pitchShift: 2, pitchTimeCorrection: null, gain: 2, fadeIn: 0.1, fadeOut: 0.1 }],
      },
      { id: 'k', order: 2, name: 'Keys', type: 'piano', soundbank: { name: 'grand' }, samplerKit: { name: 'Kit' }, regions: [{ sampleId: 'm', startPosition: 0, endPosition: 4, sampleOffset: 1, loopLength: 2, playbackRate: 2, pitchShift: 1.5, gain: 1, fadeIn: 0, fadeOut: 0 }] },
    ],
  };
  const paths: (string | number)[][] = [];
  const walk = (v: unknown, path: (string | number)[]) => {
    if (path.length) paths.push(path);
    if (v && typeof v === 'object') for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k], [...path, k]);
  };
  walk(base, []);
  const put = (root: unknown, path: (string | number)[], value: unknown) => {
    let at = root as Record<string, unknown>;
    for (const k of path.slice(0, -1)) {
      if (!at[k] || typeof at[k] !== 'object') return; // an earlier change took this part away
      at = at[k] as Record<string, unknown>;
    }
    at[path.at(-1)!] = value;
  };
  const real = { effectForBandlab, resolveParams, matchImported, midi: new Map([['samples/m.mid', readMidi(midiFile([{ beat: 1, beats: 1, pitch: 60, velocity: 1 }], 90))]]) };
  const given = files({ samples: { s: 'samples/s.wav', m: 'samples/m.mid' }, renders: { t: 'renders/t.wav' } });
  const check = (changes: [(string | number)[], unknown][]) => {
    const revision = structuredClone(base);
    for (const [path, value] of changes) put(revision, path, structuredClone(value));
    try {
      validateProject(parse(revision, given, real));
    } catch (cause) {
      throw new Error(changes.map(([path, value]) => `${path.join('.')} = ${JSON.stringify(value) ?? value}`).join(', '), { cause });
    }
  };
  check([]);
  for (const path of paths) for (const value of garbage) check([[path, value]]);
  let seed = 7;
  const pick = <T>(from: T[]): T => from[(seed = (seed * 48271) % 2147483647) % from.length]!;
  for (let i = 0; i < 1500; i++) check(Array.from({ length: 2 + (i % 12) }, () => [pick(paths), pick(garbage)]));
});

const about = (p: ReturnType<typeof parse>, part: string) => p.origin!.notes.filter((n) => n.text.includes(part));

test('a whole-track sound that could not be saved is reported', () => {
  const track = (more: object, render = false) => parse({ metronome: { bpm: 90 }, ...more, tracks: [{ id: 't', name: 'Vox', type: 'voice', sampleId: 's', regions: [] }] }, files({ renders: render ? { t: 'renders/t.wav' } : {} }));
  // Without a length for the song too, and also when the sample isn't in the list.
  for (const more of [{ duration: 9, samples: [{ id: 's' }] }, { samples: [{ id: 's' }] }, {}]) {
    expect(texts(track(more))).toEqual(['1 clip on \'Vox\' could not be saved from BandLab and will be silent.']);
  }
  expect(texts(track({ samples: [{ id: 's' }] }, true))).toEqual(['1 clip on \'Vox\' could not be saved from BandLab and will be missing when the track is set to Editable.']);
  for (const sample of [{ status: 'Empty' }, { name: 'regions-mix' }]) expect(texts(track({ samples: [{ id: 's', ...sample }] }))).toEqual([]);
});

test('effect settings that can\'t be used as given are reported, others are not', () => {
  const said = (effect: object) => about(parse({ tracks: [{ id: 't', name: 'Vox', effects: [effect] }] }, files(), { effectForBandlab, resolveParams }), 'Some settings of');
  for (const params of [{ threshold: -20, ratio: '3' }, { ratio: null }, {}]) expect(said({ slug: 'compressor', params }), JSON.stringify(params)).toEqual([]);
  for (const syncDelay of ['eighthNote', 'EIGHTHNOTE', 'dottedEighthNote', 'quarterNote']) expect(said({ slug: 'delay', params: { syncDelay } }), syncDelay).toEqual([]);
  const odd = [{ params: { wobble: 1 } }, { params: { threshold: -9999 } }, { params: { ratio: 'loud' } }, { params: { ratio: [3] } }, { params: { ratio: 3 }, automation: { ratio: [{ position: 0, value: 1e6 }] } }];
  for (const e of odd) {
    expect(said({ slug: 'compressor', ...e }), JSON.stringify(e)).toMatchObject([{ level: 'approximate', text: 'Some settings of Compressor on \'Vox\' don\'t exist here or go further than ours, so it may sound different.' }]);
    expect(said({ slug: 'compressor', bypass: true, ...e })).toEqual([]);
  }
  expect(said({ slug: 'delay', params: { syncDelay: 'nonsense' } })).toHaveLength(1);
});

test('translated effect settings retain the original values and automation uses the same units as the controls', () => {
  const effects = [
    { slug: 'octaver', params: { dry: 4.2, oct1: 3.3, oct2: 1, tone: 10 }, automation: { dry: [{ position: 2, value: 6 }] } },
    { slug: 'la2aCompr', params: { threshold: -10 } },
    { slug: 'cleanLimiter', params: { type: 'none' } },
    { slug: 'tubeScreamer', params: { mode: 'overdrive' } },
    { slug: 'filter', params: { filterType: 'highpass', q: 0 } },
    { slug: 'delay', params: { syncDelay: 'dottedSixteenthNote', delayTime: 0, extra: 3 } },
  ];
  const p = parse({ tracks: [{ effects, autoPitch: { slug: 'modernRap' } }] }, files(), { effectForBandlab, resolveParams });
  validateProject(p);
  const t = p.tracks[0]!;
  expect(t.autoPitch?.importedName).toBe('modernRap');
  // The first two are what this kind of tuning adds.
  const own = t.effects.slice(2);
  expect(own).toMatchObject([
    { params: { dry: 4.2 / 10, oct1: 3.3 / 10, oct2: 0.1, tone: 1 }, importedParams: effects[0]!.params },
    { params: { threshold: 10 }, importedParams: { threshold: -10 } },
    { params: { type: 'neutral' }, importedParams: { type: 'none' } },
    { params: { mode: 'classic' }, importedParams: { mode: 'overdrive' } },
    { params: { q: 0 } },
    { params: { syncDelay: 'sixteenthNoteDotted', delayTime: 0 }, importedParams: { syncDelay: 'dottedSixteenthNote', extra: 3 } },
  ]);
  expect(t.automation[`fx:${own[0]!.id}:dry`]).toEqual([{ time: 2, value: 0.6 }]);
});

test('settings that were measured to mean something else are translated', () => {
  const read = (slug: string, params: object) => parse({ tracks: [{ effects: [{ slug, params }] }] }, files(), { effectForBandlab, resolveParams }).tracks[0]!.effects[0]!.params;
  expect(read('ddelay', { dry: 50, wet: 10, level: 5 })).toMatchObject({ dry: 100, wet: 1, level: 2 });
  expect(read('ddelay', { dry: 80 })).toMatchObject({ dry: 100 });
  expect(read('tapeSimulator', { level: -3 })).toMatchObject({ level: -6 });
});

test('kinds of tuning bring what they add as effects at the start of the chain', () => {
  const chain = (autoPitch: object) => {
    const p = parse({ tracks: [{ name: 'Vox', autoPitch, effects: [{ slug: 'gain', params: { gain: 3 } }] }] }, files(), { effectForBandlab, resolveParams });
    validateProject(p);
    expect(texts(p).join()).not.toContain('only tunes');
    return p.tracks[0]!.effects.map((e) => e.type);
  };
  expect(chain({ slug: 'classic', scale: 'scale_major' })).toEqual(['gain']);
  expect(chain({ slug: 'natural', scale: 'scale_major' })).toEqual(['smooth-compressor', 'gain']);
  expect(chain({ slug: 'modernRap', scale: 'scale_major' })).toEqual(['vocal-harmonizer', 'peak-compressor', 'gain']);
  expect(chain({ slug: 'modernRap', scale: 'scale_major', bypass: true })).toEqual(['gain']);
});

test('what moves on a shared effect stays still, and that is said', () => {
  const line = [{ position: 0, value: 0.2 }, { position: 4, value: 1 }];
  const shared = (more: object, sendLevel = 1) => parse({ auxChannels: [{ id: 'aux1', name: 'Echo', returnLevel: 0.5, ...more }], tracks: [{ id: 't', auxSends: [{ id: 'aux1', sendLevel }] }] });
  const effect = { slug: 'visualEq', params: {}, automation: { mix: line } };
  expect(about(shared({ effects: [effect] }), 'Equalizer on \'Echo\'')).toMatchObject([{ level: 'missing', text: expect.stringContaining('stays still') }]);
  expect(about(shared({ effects: [{ ...effect, bypass: true }] }), 'Equalizer')).toEqual([]);
  for (const automation of [line, { returnLevel: line }]) {
    const p = shared({ automation, effects: [{ ...effect, automation: {} }] });
    expect(p.buses[0]!.returnLevel).toBe(0.5);
    expect(about(p, 'The level of')).toEqual([{ level: 'missing', trackId: null, text: 'The level of the shared effect \'Echo\' moves in BandLab. Here it stays the same through the song.' }]);
  }
  expect(about(shared({ automation: { returnLevel: [] } }), 'The level of')).toEqual([]);
  expect(about(shared({ automation: line }, 0), 'The level of')).toEqual([]);
});

test('a pattern that can\'t be read is reported on any track, which then starts as Exact', () => {
  const track = (patterns: unknown, render = true) => {
    const p = parse({ tracks: [{ id: 't', name: 'Vox', type: 'voice', patterns, regions: [{ sampleId: 's', startPosition: 0, endPosition: 1 }] }] }, files({ samples: { s: 'samples/s.wav' }, renders: render ? { t: 'renders/t.wav' } : {} }));
    return { playback: p.tracks[0]!.playback, notes: about(p, 'pattern').map((n) => n.text) };
  };
  for (const patterns of [[{ steps: 'x--x' }], ['x--x'], { a: { steps: 'x' } }, 'x--x']) {
    expect(track(patterns), JSON.stringify(patterns)).toEqual({ playback: 'exact', notes: ['The drum pattern on \'Vox\' could not be read. The track sounds right in Exact, but plays without it when the track is set to Editable.'] });
  }
  expect(track(['x'], false)).toEqual({ playback: 'editable', notes: ['The drum pattern on \'Vox\' could not be read, and BandLab\'s recording of the track is not in the export, so the track plays without it.'] });
  for (const patterns of [null, [], {}, '', [{}], { version: 1, items: [] }]) expect(track(patterns), JSON.stringify(patterns)).toEqual({ playback: 'editable', notes: [] });
});

let song: Song;
let result: ImportResult & { paths: Map<string, string> };
beforeAll(async () => {
  song = await makeSong();
  // The app's own effects and instruments, so names and settings are known to fit.
  const imported = await importBandlab(song.zip, { ...deps, effectForBandlab, resolveParams, matchImported });
  // Which file each sound came from, by its size and first bytes being the same.
  const text = async (b: Blob) => Buffer.from(await b.arrayBuffer()).toString('latin1');
  const byContent = new Map([...song.files].map(([path, data]) => [Buffer.from(data).toString('latin1'), path]));
  const paths = new Map(await Promise.all([...imported.assets].map(async ([id, b]) => [id, byContent.get(await text(b))!] as const)));
  result = { ...imported, paths };
}, 30_000);

test('the big song arrives whole', () => {
  const { project, assets } = result;
  const regions = project.tracks.flatMap((t) => t.regions);
  expect(project.name).toBe('Ночь / 夜 (demo)');
  expect(project.tracks).toHaveLength(24);
  expect(project.tracks[0]!.name).toBe('Lead Vox');
  expect(regions.length).toBeGreaterThan(150);
  expect(project.tracks.flatMap((t) => t.effects).length).toBeGreaterThan(40);
  expect(project.tracks.filter((t) => t.playback === 'editable').map((t) => t.name)).toEqual(['Plain clips', 'No render', 'Empty']);
  expect(project.tracks.find((t) => t.name === 'Plain clips')!.exact).not.toBeNull();
  expect(project).toMatchObject({ key: 'C#m', mastering: { intensity: 0.6, learned: { name: 'Universal' } } });
  expect(regions.some((r) => r.offset < 0) && regions.some((r) => r.loopLength > 0)).toBe(true);

  expect([...assets.keys()].sort()).toEqual(Object.keys(project.assets).sort());
  const used = regions.flatMap((r) => (r.type === 'audio' ? [r.assetId] : []));
  for (const id of [...used, ...project.tracks.flatMap((t) => t.exact?.assetId ?? []), project.origin!.mixdownAssetId!]) expect(assets.has(id)).toBe(true);
  // Renders end with the last clip of their track. The last one on 'Crowd' is missing.
  for (const t of project.tracks.filter((x) => x.exact && x.regions.length && x.name !== 'Crowd')) {
    expect(project.assets[t.exact!.assetId]!.duration).toBeCloseTo(Math.max(...t.regions.map((r) => r.start + r.duration)), 3);
  }
  const ids = [...project.tracks, ...regions, ...project.tracks.flatMap((t) => t.effects)].map((x) => x.id);
  expect(new Set(ids).size).toBe(ids.length);

  expect(() => validateProject(project)).not.toThrow();
  const [vox] = project.tracks;
  expect(vox!.effects[0]).toMatchObject({ type: 'compressor', params: { threshold: -20, ratio: 3, knee: 10 } });
  expect(vox!.automation[`fx:${vox!.effects[0]!.id}:threshold`]!.map((p) => p.value)).toEqual([-30, -10, -30]);
  const unavailable = project.tracks.flatMap((t) => t.effects).filter((e) => e.type.startsWith('bandlab:'));
  expect(new Set(unavailable.map((e) => e.type))).toEqual(new Set(['bandlab:future-thing']));
});

test('the finishing step keeps the mastering\'s name and strength, and plays the finished mix until an edit', async () => {
  const wave = Float32Array.from({ length: 2 * 44100 }, (_, i) => Math.sin(i / 9) * Math.sin(i / 4000) * 0.3);
  const manifest = { format: 'openlab-bandlab-export', version: 1, files: { samples: { s: 'samples/s.wav' }, renders: {}, mixdown: 'mixdown.wav' } };
  const revision = { samples: [{ id: 's' }], mastering: { preset: 'cdMaster', intensity: 40 }, tracks: [{ id: 't', type: 'voice', regions: [{ sampleId: 's', startPosition: 0, endPosition: 2 }] }] };
  const imported = await importBandlab(await zipOf({ 'manifest.json': manifest, 'revision.json': revision }, [['samples/s.wav', wavFile([wave])], ['mixdown.wav', wavFile([wave.map((v) => v * 2)])]]), deps);
  const done = await finishImport(imported);
  expect(done.mastering).toMatchObject({ preset: 'learned', intensity: 0.4, learned: { name: 'Universal', intensity: 0.4 } });
  expect(done.mastering!.learned!.table.length).toBeGreaterThan(0);
  expect(usableMix(done)).not.toBeNull();
  const { id } = done.tracks[0]!;
  expect(usableMix(updateTrack(done, id, { name: 'Renamed' }))).toBe(done.exactMix);
  const louder = updateTrack(done, id, { volume: 0.5 });
  expect(usableMix(louder)).toBeNull();
  expect(usableMix(updateTrack(louder, id, { volume: 1 }))).toBe(done.exactMix);
  expect(() => validateProject(done)).not.toThrow();
});

test('imported clips sound like BandLab\'s renders of them', () => {
  const pcm = (assetId: string) => new Int16Array(song.files.get(result.paths.get(assetId)!)!.buffer, 44);
  let checked = 0;
  for (const t of result.project.tracks) {
    if (!t.exact) continue;
    const render = pcm(t.exact.assetId);
    for (const r of t.regions) {
      if (r.type !== 'audio' || needsStretch(r)) continue;
      const channels = [Float32Array.from(pcm(r.assetId), (v) => v / 32767)];
      const from = Math.round(r.start * 44100);
      const w = { channels: [new Float32Array(Math.round(r.duration * 44100))], from, sampleRate: 44100 };
      addRegionAudio(w, r, { channels, sampleRate: 44100, length: channels[0]!.length, segments: [{ at: 0, from: 0, frames: channels[0]!.length }] });
      // On average, because a clip or a repeat may begin one sample earlier or later.
      const sum = w.channels[0]!.reduce((all, v, i) => all + (Math.max(-1, Math.min(1, v)) - (render[(from + i) * 2] ?? 0) / 32767) ** 2, 0);
      expect(Math.sqrt(sum / w.channels[0]!.length), `${t.name}, ${r.name}`).toBeLessThan(0.01 * Math.max(1, r.gain));
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(50);
});

test('notes land where the render has them, with or without a tempo in the file', () => {
  const keys = result.project.tracks.find((t) => t.name === 'Keys')!;
  const [first, second] = keys.regions as MidiRegion[];
  expect(second!.notes.map((n) => n.start.toFixed(2))).toEqual(first!.notes.map((n) => n.start.toFixed(2)));
  expect(first!.notes[1]!.start).toBeCloseTo((20 / 8) * 1.5 / 6, 2);
});

test('its notes are in plain words, each said once', () => {
  const { notes } = result.project.origin!;
  const all = texts(result.project);
  expect(new Set(all).size).toBe(all.length);
  const beat = result.project.tracks.find((t) => t.name === 'Beat')!;
  expect(notes).toContainEqual({ level: 'missing', trackId: beat.id, text: 'The drum pattern on \'Beat\' could not be read. The track sounds right in Exact, but is empty when the track is set to Editable.' });
  expect(all).toContain('The drum sounds on \'Pad Kit\' are ours, not BandLab\'s, when the track is set to Editable.');
  expect(all).toContain('The instrument on \'Grand Piano\' is our closest match for \'studio-grand\', not BandLab\'s own sound, when the track is set to Editable.');
  expect(all).toContain('4 clips on \'Crowd\' could not be saved from BandLab and will be missing when the track is set to Editable.');
  expect(all).toContain('BandLab\'s own recording of \'No render\' is not in the export, so the track plays from its clips.');
  expect(all.filter((t) => t.includes('\'future-thing\'')).length).toBeGreaterThan(0);
  for (const text of all) expect(text).not.toMatch(/slug|undefined|null|NaN|\bparam|asset|revision/i);
});

test('the mixdown is the sum of the renders through the faders', () => {
  const at = Math.round(5.3 * 44100);
  const pcm = new Int16Array(song.files.get('mixdown.wav')!.buffer, 44);
  const peak = song.mix[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  expect(peak).toBeGreaterThan(0.2);
  expect(pcm[(at + MIX_DELAY) * 2]! / 32767).toBeCloseTo(Math.max(-1, Math.min(1, song.mix[0][at]!)), 3);
});

test('an export with files missing or broken still opens', async () => {
  const revision = { samples: [{ id: 'a' }, { id: 'm', isMidi: true }], tracks: [{ id: 't', name: 'Vox', type: 'voice', regions: ['a', 'm', 'b'].map((sampleId) => ({ sampleId, startPosition: 0, endPosition: 1 })) }] };
  const manifest = { format: 'openlab-bandlab-export', version: 1, revisionId: 'r9', title: 'From the manifest', files: { samples: { a: 'samples/a.wav', m: 'samples/m.mid' }, renders: { t: 'renders/t.wav' }, mixdown: 'mixdown.wav' }, problems: ['Oh no.'] };
  const { project, assets } = await importBandlab(await zipOf({ 'manifest.json': manifest, 'revision.json': revision }, [
    ['samples/a.wav', wavFile([new Float32Array(44100)])], ['samples/m.mid', Uint8Array.of(1, 2, 3)], ['renders/t.wav', Uint8Array.of(1, 2, 3)],
  ]), deps);
  expect(project).toMatchObject({ name: 'From the manifest', origin: { revisionId: 'r9', mixdownAssetId: null }, tracks: [{ playback: 'editable', regions: [{ type: 'audio' }] }] });
  expect(assets.size).toBe(1);
  expect(texts(project)).toContain('2 clips on \'Vox\' could not be saved from BandLab and will be silent.');
  expect(texts(project).at(-1)).toContain('Oh no.');
});

test('files that are not an export are refused in plain words', async () => {
  const open = (file: Blob) => importBandlab(file, deps);
  const manifest = { format: 'openlab-bandlab-export', version: 1, files: {} };
  await expect(open(new Blob(['RIFF....']))).rejects.toThrow('isn\'t a song exported');
  await expect(open(new Blob([]))).rejects.toThrow('isn\'t a song exported');
  await expect(open(await zipOf({ 'Vox.wav': 'x' }))).rejects.toThrow('import it as stems');
  await expect(open(await zipOf({ 'manifest.json': { format: 'other' } }))).rejects.toThrow('wasn\'t made by');
  await expect(open(await zipOf({ 'manifest.json': { ...manifest, version: 3 } }))).rejects.toThrow('newer exporter');
  await expect(open(await zipOf({ 'manifest.json': manifest }))).rejects.toThrow('damaged');
  await expect(open(await zipOf({ 'manifest.json': '{"form', 'revision.json': {} }))).rejects.toThrow('damaged');
  await expect(open(song.zip.slice(0, 100_000))).rejects.toThrow('damaged');
});

test('the picture, date and people of a song come along, and the untouched copy holds no second picture', async () => {
  const picture = new Blob(['a picture']);
  const cover = 'data:image/jpeg;base64,AAAA';
  const mixdown = new Blob([wavFile([Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 10) / 2)]) as BlobPart]);
  const open = (manifest: object, revision: object, coverFrom?: (b: Blob) => Promise<string>) => importBandlab({
    manifest: { format: 'openlab-bandlab-export', version: 2, files: { mixdown: 'mixdown.wav', cover: 'cover.png' }, ...manifest }, revision: { id: 'r1', ...revision },
    files: new Map([['cover.png', picture], ['mixdown.wav', mixdown]]),
  }, { ...deps, coverFrom });
  const song = { modifiedOn: '2026-11-02T10:00:00Z', author: { name: 'Ana' }, collaborators: [{ name: 'Bo' }, { name: 'Ana' }, { name: '' }] };
  const p = await finishImport(await open({ song }, { song: { name: 'Tune' }, creator: { name: 'Bo' }, modifiedOn: '2025-01-01T00:00:00Z' }, async (b) => { expect(b).toBe(picture); return cover; }));
  expect([p.name, p.cover, p.origin!.modifiedAt, p.origin!.people]).toEqual(['Tune', cover, '2026-11-02T10:00:00Z', ['Ana', 'Bo']]);
  expect(p.exactMix!.untouched).not.toHaveProperty('cover');
  expect(isAsImported(p), 'a picture is no edit').toBe(true);
  expect(() => validateProject(JSON.parse(JSON.stringify(p)))).not.toThrow();

  // An older file has only what is in the project itself, and an unreadable picture is none.
  const old = (await open({ version: 1 }, { creator: { username: 'ana' }, modifiedOn: '2025-01-01T00:00:00Z' }, async () => { throw new Error('unreadable'); })).project;
  expect(old.origin).toMatchObject({ modifiedAt: '2025-01-01T00:00:00Z', people: ['ana'] });
  const none = (await open({ version: 1 }, { modifiedOn: 'some day' })).project;
  for (const [x, key] of [[old, 'cover'], [none, 'cover'], [none.origin!, 'modifiedAt'], [none.origin!, 'people']] as const) expect(x).not.toHaveProperty(key);
});

/**
 * Made-up BandLab projects of the unusual kind: each mixes some of the oddities a real one has or could have. The same
 * seed always gives the same project. `lost` in test/import-odd.test.ts says what has to come out of them.
 */
import { effects as ourEffects } from '../src/effects/registry.ts';
import { writeMidi } from '../src/midi/file.ts';
import type { Note } from '../src/model/types.ts';
import { midiFile, wavFile } from './fixtures/make-song.ts';

export type Json = Record<string, any>;
export interface OddSong {
  manifest: Json;
  revision: Json;
  files: Map<string, Blob>;
  /** How many notes each readable MIDI file holds, by sample id. */
  notes: Map<string, number>;
}

const SR = 44100;
const wave = (seconds: number, rate = SR, pitch = 220) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.2 * Math.sin((2 * Math.PI * pitch * i) / rate));
/** The fixture writes 44.1 kHz; another rate only changes the header. */
function at(rate: number, channels: Float32Array[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(wavFile(channels));
  const view = new DataView(bytes.buffer);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels.length * 2, true);
  return bytes;
}
const hits = (count: number, span: number): Note[] => Array.from({ length: count }, (_, i) => ({ start: (i * span) / count, duration: 0.05, pitch: 36 + (i % 12), velocity: 0.7 }));
const blob = (b: Uint8Array) => new Blob([b as Uint8Array<ArrayBuffer>]);

/** Sounds and notes that all songs share, by file name. `count` is what a MIDI file holds. */
const SOUNDS: Record<string, { file: Blob; count?: number; broken?: boolean }> = {
  'mono.wav': { file: blob(wavFile([wave(1.5)])) },
  'stereo.wav': { file: blob(wavFile([wave(1.2), wave(1.2, SR, 330)])) },
  'studio.wav': { file: blob(at(48000, [wave(1, 48000), wave(1, 48000, 300)])) },
  'fine.wav': { file: blob(at(96000, [wave(0.5, 96000)])) },
  'blip.wav': { file: blob(wavFile([wave(0.004)])) },
  'broken.wav': { file: new Blob(['this is no sound at all, whatever it is called']), broken: true },
  'empty.wav': { file: new Blob([]), broken: true },
  'tune.mid': { file: blob(midiFile([0, 1, 2, 3].map((beat) => ({ beat, beats: 1, pitch: 60 + beat, velocity: 0.8 })), 90)), count: 4 },
  'free.mid': { file: blob(midiFile([0, 1.5].map((beat) => ({ beat, beats: 0.5, pitch: 72, velocity: 1 })), null)), count: 2 },
  'roll.mid': { file: blob(writeMidi({ bpm: 120, timeSignature: [4, 4], tracks: [{ name: 'Roll', drums: true, notes: hits(300, 4) }] })), count: 300 },
  'silent.mid': { file: blob(midiFile([], 120)), count: 0 },
  'broken.mid': { file: new Blob(['MThd, but no more']), broken: true },
};

const NAMES = [
  'Vox', 'Ночь', '夜の歌', 'صوت', '🎸 Gtr 🎸', 'a/b\\c:d*e?"f<g>|h', '..', 'CON', "it's \"quoted\"", '  spaces  ', 'tab\there', 'line\nbreak', 'zero\u0000byte', 'half \ud83d', '__proto__', 'x'.repeat(400), '<b>bold</b>', '%00', 'é vs é',
];
const TYPES = ['voice', 'guitar', 'guitars', 'bass', 'piano', 'synth-pads', 'synth-bass', 'strings', 'drum-machine', 'drum-kit', 'creators-kit', 'sampler', 'Voice', 'looper', 'something-new', '', null, undefined, 7];
export const KEYS = ['C', 'F#m', 'Bb minor', 'A♭ major', 'c# min', 'C#_minor', 'Bb-minor', 'tonic_As_Bb', 'Dmaj', 'E MIN', 'D flat minor', 'GSharp major', 'A dorian', '8A', 'none', '', null, 5];
const slugs = ourEffects.flatMap((e) => e.bandlab.map((slug) => ({ slug, params: e.params })));

export function oddSong(seed: number, { long = false } = {}): OddSong {
  let state = (seed * 48271 + 11) % 2147483647;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 3; i++) random();
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const chance = (p: number) => random() < p;
  /** Mostly an ordinary value, sometimes an odd one. */
  const some = (usual: () => unknown, odd: readonly unknown[], p = 0.15): any => (chance(p) ? pick(odd) : usual());
  const many = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));

  const length = long ? 3600 : between(1, 3);
  const files = new Map<string, Blob>();
  const notes = new Map<string, number>();
  const samples: Json[] = [];
  const paths: Record<string, string> = {};
  const add = (name: string): string => {
    const id = `s${samples.length}-${name.replace('.', '-')}`;
    const { file, count, broken } = SOUNDS[name]!;
    samples.push(some(() => ({ id, name: some(() => pick(NAMES), [null, '', undefined]), status: 'Ready', isMidi: count !== undefined, file: null, duration: 1 }), [{ id, isMidi: count !== undefined }, { id, status: 'Corrupted', isMidi: count !== undefined }], 0.1));
    if (chance(0.05)) samples.push({ ...samples.at(-1), name: 'its twin' });
    if (chance(0.05)) return id; // never saved
    paths[id] = `samples/${id}.${name.split('.')[1]}`;
    files.set(paths[id]!, file);
    if (count !== undefined && !broken) notes.set(id, count);
    return id;
  };
  const sounds = many(3 + Math.floor(random() * 4), () => add(some(() => pick(['mono.wav', 'stereo.wav', 'studio.wav', 'fine.wav']), ['broken.wav', 'empty.wav', 'blip.wav'], 0.12)));
  const tunes = many(3, () => add(some(() => pick(['tune.mid', 'free.mid', 'roll.mid']), ['silent.mid', 'broken.mid'], 0.15)));

  const lane = (lo: number, hi: number): Json[] => {
    const points = many(Math.floor(random() * 6), () => ({ position: between(0, length), value: between(lo, hi) })).sort((a, b) => a.position - b.position);
    if (points.length > 1 && chance(0.2)) points[1]!.position = points[0]!.position; // a jump
    if (chance(0.2)) points.reverse();
    if (chance(0.1)) points.push({ position: length + 30, value: lo });
    return points;
  };
  const automation = (lanes: Record<string, [number, number]>): unknown => some(
    () => Object.fromEntries(Object.entries(lanes).map(([key, [lo, hi]]) => [key, chance(0.3) ? lane(lo, hi) : []])),
    [null, undefined, {}, { id: 'x', volume: null }], 0.1,
  );
  const effect = (): Json => {
    if (chance(0.08)) return { slug: pick(['space-warp', 'aiVoice3', 'compressor_v9']), bypass: chance(0.3), params: { depth: 3, on: true, how: 'much' }, automation: chance(0.3) ? { depth: [{ position: 0.5, value: 1 }] } : {} };
    const { slug, params } = pick(slugs);
    const given: Json = {};
    const moving: Json = {};
    for (const p of params) {
      if (chance(0.3)) continue; // left out
      if (p.type === 'number') {
        given[p.key] = some(() => between(p.min, p.max), [String(p.default), p.max * 50 + 1, null, 'loud'], 0.08);
        if (chance(0.08)) moving[p.key] = lane(p.min, p.max);
      } else given[p.key] = p.type === 'switch' ? chance(0.5) : some(() => pick(p.options).value, ['nonsense'], 0.05);
    }
    if (chance(0.08)) given.wobble = pick([1, 'x', [1], { a: 1 }]);
    if (chance(0.05)) moving.wobble = [{ position: 0, value: 1 }, { position: 1, value: 0 }];
    return { slug, bypass: chance(0.2), params: some(() => given, [null, undefined, {}], 0.05), automation: some(() => moving, [null, undefined], 0.1) };
  };
  const chain = (): Json[] => many(Math.floor(random() * 4), effect);

  const groups = many(Math.floor(random() * 3), (i) => ({ id: `g${i}`, name: some(() => `Group ${pick(NAMES)}`, [null, '']), colorName: 'Red' }));
  const channels = some(() => [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 1, effects: null }], [
    null, [], [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 0.5, effects: { effects: [] } }],
    [{ id: 'aux1', name: 'Echo', preset: 'sharedDelay', returnLevel: 0.7, effects: [{ slug: 'delay', params: {} }] }, { id: 'aux2', preset: 'somethingElse', effects: null }],
    [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 1, auxSends: [{ id: 'aux2', sendLevel: 0.5 }] }, { id: 'aux1', preset: 'sharedReverb' }],
  ], 0.4);

  const region = (id: string, sampleId: unknown, isMidi: boolean): Json => {
    const start = some(() => between(0, length * 0.8), [0, -0.25, length], 0.1);
    const seconds = some(() => between(0.1, length * 0.5), [0, -0.5, 0.001, length], 0.08);
    return {
      id, key: null, name: id, sampleId, startPosition: start, endPosition: some(() => start + seconds, [null, undefined], 0.02),
      sampleOffset: some(() => between(0, 0.4), [0, -0.2, 30], 0.3), loopLength: some(() => 0, [0.3, 0.05, 0.004, 0.011, 9, null], 0.25),
      playbackRate: isMidi ? 1 : some(() => 1, [0.5, 2, -1, -0.8, 0.25, 4, 60, 0, null], 0.25), pitchShift: some(() => 0, [3, -12, 0.5, 90, null], 0.2),
      pitchTimeCorrection: pick([null, null, true, false, undefined]), gain: some(() => between(0.3, 1.2), [0, 15.8, 1000, null], 0.1),
      fadeIn: some(() => 0, [0.05, 5]), fadeOut: some(() => 0, [0.05, 5, null]), trackId: 't', ...(chance(0.03) && { warp: 2 }),
    };
  };
  const track = (n: number): Json => {
    const type = pick(TYPES);
    const isMidi = /drum|kit|sampler|piano|synth|strings/.test(String(type));
    const from = isMidi ? tunes : sounds;
    const regions = many(Math.floor(random() * 5), (i) => {
      const other = chance(0.06);
      return region(`clip ${n}.${i}`, some(() => pick(other ? sounds : from), ['nowhere', null, ''], 0.04), isMidi && !other);
    });
    const id = `t${n}`;
    const isDrums = /drum|kit|sampler/.test(String(type));
    return {
      id, order: some(() => n, [null, 0, undefined], 0.05), name: `${pick(NAMES)} #${n}`, type,
      volume: some(() => between(0, 1.5), [0, 2, 3, null], 0.1), pan: some(() => between(-1, 1), [null, -1, 1, 5], 0.1), fxMix: some(() => 1, [null, 0, 0.5]),
      isMuted: chance(0.12), isSolo: chance(0.08), isFrozen: chance(0.1), colorName: some(() => 'Blue', [null, 'Ultraviolet', '#12345678']),
      preset: some(() => 'none', ['custom', 'vocalMagic_v2', null], 0.1), soundbank: isMidi ? pick(['studio-grand', { name: 'Warm Pad' }, { name: null }, null, 'zither-9']) : null,
      trackGroupId: some(() => null, [...groups.map((g) => g.id), 'gone'], 0.5), sampleId: chance(0.1) ? pick(sounds) : `mix-${n}`, regions: some(() => regions, [null, undefined, []], 0.05),
      automation: chance(0.04) ? { volume: [], mood: [{ position: 0, value: 1 }] } : automation({ volume: [0, 1.5], pan: [-1, 1], fxMix: [0, 1] }),
      effects: some(chain, [null, undefined, { effects: chain() }], 0.2),
      auxSends: some(() => [], [[{ id: 'aux1', sendLevel: 0.4, automation: [] }], [{ id: 'aux1', sendLevel: 0, automation: lane(0, 1) }], [{ id: 'nowhere', sendLevel: 1 }], [{ sendLevel: 0.5 }], null], 0.5),
      autoPitch: some(() => null, [
        { slug: 'classic', scale: 'scale_minor', tonic: 'tonic_As_Bb', bypass: false, responseTime: 0.02, mix: 1, targetNotes: [] },
        { slug: 'bigHarmony', scale: 'scale_major', tonic: 'tonic_C', bypass: chance(0.5) }, { scale: 'scale_major', tonic: null, bypass: false }, { slug: 'modernRap', scale: 'scale_custom', tonic: 'tonic_D', targetNotes: [2, 9], bypass: false }, {},
      ], 0.3),
      patterns: isDrums ? pick([null, [], [{ notes: [36], sampleId: pick(tunes) }], [{ notes: [36, 38], sampleId: 'nowhere' }, { sampleId: pick(tunes) }]]) : null,
      samplerKit: type === 'sampler' ? pick([null, 'kit-1', { kit: { layers: [
        { pitch: 36, sampleId: sounds[0], minKeyRange: 36, maxKeyRange: 40, mutexGroups: [1] }, { pitch: 42, sampleId: sounds[1], startTime: 0.1, endTime: 0.05, volume: 9 },
        { pitch: 42, sampleId: sounds[0] }, { pitch: null, sampleId: sounds[0] }, { pitch: 50, sampleId: 'nowhere' },
      ] } }]) : null,
    };
  };
  const tracks = chance(0.03) ? [] : many(1 + Math.floor(random() * 6), track);
  if (tracks.length > 1 && chance(0.05)) tracks[1]!.id = tracks[0]!.id;
  const renders: Record<string, string> = {};
  for (const t of tracks) {
    if (chance(0.25)) continue; // without its render
    renders[t.id] = `renders/${t.id}.wav`;
    files.set(renders[t.id]!, SOUNDS[some(() => pick(['mono.wav', 'stereo.wav']), ['studio.wav', 'broken.wav', 'blip.wav'], 0.1)]!.file);
  }
  const mix = some(() => 'stereo.wav', ['studio.wav', 'broken.wav', 'empty.wav', null], 0.3) as string | null;
  if (mix) files.set('mixdown.wav', SOUNDS[mix]!.file);

  const revision: Json = {
    id: `r${seed}`, song: some(() => ({ name: pick(NAMES) }), [null, { name: null }]), key: pick(KEYS), volume: some(() => between(0.2, 1), [0, 1.8, 4, null], 0.2),
    metronome: some(() => ({ bpm: between(60, 180), signature: { notesCount: 4, noteValue: 4 } }), [
      { bpm: 87.5, signature: { notesCount: 7, noteValue: 8 } }, { bpm: 5, signature: null }, { bpm: 999 }, { bpm: '93.25', signature: { notesCount: 3, noteValue: 4 } }, { bpm: 120, signature: { notesCount: 40, noteValue: 3 } }, null,
    ], 0.4),
    mastering: some(() => null, [{ preset: 'cdMaster', intensity: 50, bypass: false, inputGain: -4.5, version: '0.4' }, { preset: 'tapeMaster', intensity: null, bypass: true }, { preset: null }], 0.4),
    description: some(() => null, ['About', '']), lyrics: some(() => null, [{ content: 'La' }]), mixdown: { id: 'm', status: 'Ready' }, saveType: null, spatialMixdown: null,
    samples, trackGroups: some(() => groups, [null, undefined], 0.05), auxChannels: channels, samplerKits: some(() => null, [{ samples: [] }]), tracks,
  };
  const manifest = {
    format: 'openlab-bandlab-export', version: 1, exportedAt: '2026-12-23T12:00:00.000Z', revisionId: `r${seed}`, title: 'Odd', files: { samples: paths, renders, mixdown: mix && 'mixdown.wav' }, problems: chance(0.1) ? ['Oh no.'] : [],
  };
  // As it arrives: written as JSON once.
  return { ...JSON.parse(JSON.stringify({ manifest, revision })), files, notes };
}

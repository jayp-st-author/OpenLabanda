/** Complex made-up projects with a sound: what "BandLab" plays is made by our own renderer, so the import has to give exactly that. */
import { beforeAll, describe, expect, test } from 'vitest';
import { effectForBandlab, resolveParams } from '../src/effects/registry.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { encodeWav } from '../src/export/wav.ts';
import { importBandlab } from '../src/import/bandlab/import.ts';
import { finishImport } from '../src/import/finish.ts';
import { measureRest } from '../src/import/rest.ts';
import type { ImportDeps } from '../src/import/types.ts';
import { matchImported } from '../src/instruments/registry.ts';
import { readMidi } from '../src/midi/file.ts';
import { alone, isAudible, updateTrack, usableMix } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { openZip } from '../src/storage/zip.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { midiFile } from './fixtures/make-song.ts';

const deps: ImportDeps = {
  openZip, effectForBandlab, resolveParams, matchImported,
  readMidi: (bytes) => { const m = readMidi(bytes); return { ...m, bpm: m.bpm ?? 120, timeSignature: m.timeSignature ?? [4, 4] }; },
};
const SECONDS = 5;
const LATE = 44;
const bursts = (seed: number, period: number, seconds = 3) => noise(seconds * SR, seed).map((v, i) => v * 0.25 * Math.max(0.05, Math.sin((i / SR) * period)) ** 2);
const wav = (...channels: Float32Array<ArrayBuffer>[]) => encodeWav(audio(...channels), 32);
const midi = (...beats: number[]) => new Blob([midiFile(beats.map((beat, i) => ({ beat, beats: 0.5, pitch: 48 + ((i * 5) % 12), velocity: 0.8 })), 100) as Uint8Array<ArrayBuffer>]);
const beat = new Blob([midiFile(Array.from({ length: 16 }, (_, i) => ({ beat: i / 2, beats: 0.1, pitch: [36, 42, 38, 42][i % 4]!, velocity: 0.7 })), 100) as Uint8Array<ArrayBuffer>]);
const clip = (sampleId: string, startPosition: number, endPosition: number, more = {}) => ({ name: sampleId, sampleId, startPosition, endPosition, sampleOffset: 0, loopLength: 0, playbackRate: 1, pitchShift: 0, gain: 1, fadeIn: 0, fadeOut: 0, ...more });
const line = (...points: [number, number][]) => points.map(([position, value]) => ({ position, value }));

const songs: Record<string, object[]> = {
  'moving faders, odd clips and a kit': [
    { id: 'v', type: 'voice', volume: 0.9, pan: -0.3, regions: [clip('a', 0, 2.2, { fadeIn: 0.1 }), clip('a', 1.9, 4.5, { sampleOffset: 0.31, gain: 1.4 })], automation: { volume: line([0, 1], [2, 0.3], [2, 0.8], [6, 0.1]) } },
    { id: 'g', type: 'guitar', volume: 0.7, regions: [clip('b', 0.4, 4.6, { loopLength: 0.7, sampleOffset: 0.2 })], effects: [{ slug: 'compressor', params: { threshold: -20, ratio: 3 } }, { slug: 'visualEq', params: {} }], automation: { pan: line([1, -1], [4, 1]) } },
    { id: 'r', type: 'voice', volume: 0.6, regions: [clip('a', 0.5, 2, { playbackRate: -1 }), clip('b', 2.5, 4, { playbackRate: 0.8, pitchShift: 2 })], effects: [{ slug: 'aNewOne', params: { x: 1 } }] },
    { id: 'k', type: 'drum-machine', volume: 0.8, regions: [clip('beat', 0, 4.8)] },
    { id: 'p', type: 'piano', soundbank: 'studio-grand', pan: 0.5, regions: [clip('tune', 0.6, 4)], effects: [{ slug: 'chorus', params: {} }], auxSends: [{ id: 'aux1', sendLevel: 0.5 }] },
  ],
  'mute, solo, no render and another rate': [
    { id: 'v', type: 'voice', isSolo: true, volume: 1.5, regions: [clip('fine', 0.25, 2.25), clip('a', 1, 4)] },
    { id: 'g', type: 'guitar', isSolo: true, pan: 1, regions: [clip('b', 0, 3)], effects: [{ slug: 'overdrive', params: {} }], fxMix: 0.4 },
    { id: 'x', type: 'voice', isSolo: true, isMuted: true, regions: [clip('b', 0, 5)] },
    { id: 'y', type: 'voice', regions: [clip('a', 0, 5)] },
    { id: 'n', type: 'voice', isSolo: true, volume: 0.5, regions: [clip('a', -0.5, 2.4), clip('lost', 1, 2)], hasNoRender: true },
  ],
};

async function made(tracks: object[]) {
  const sounds: Record<string, Blob> = {
    a: wav(bursts(1, 5)), b: wav(bursts(2, 9), bursts(3, 9)), tune: midi(0, 1, 2, 3, 4, 5), beat,
    fine: encodeWav((() => { const b = new AudioBuffer({ length: 96000, numberOfChannels: 1, sampleRate: 48000 }); b.copyToChannel(noise(96000, 7).map((v, i) => 0.2 * v * Math.sin(i / 9000)), 0); return b; })(), 32),
  };
  const files = new Map<string, Blob>();
  const samples: Record<string, string> = {};
  for (const [id, b] of Object.entries(sounds)) files.set(samples[id] = `samples/${id}.${id === 'tune' || id === 'beat' ? 'mid' : 'wav'}`, b);
  const renders: Record<string, string> = {};
  const revision = { id: 'r', metronome: { bpm: 100, signature: { notesCount: 4, noteValue: 4 } }, volume: 0.8, auxChannels: [{ id: 'aux1', preset: 'sharedReverb', returnLevel: 1, effects: null }], tracks: tracks.map((t, order) => ({ name: (t as { id: string }).id, order, ...t })) };
  const take = (mixdown: string | null) => importBandlab({ manifest: { format: 'openlab-bandlab-export', version: 1, files: { samples, renders, mixdown } }, revision, files }, deps);

  // First without anything of "BandLab's": our own sound of each track becomes its render, and of all of them its mix.
  const { project, audio: store } = await take(null);
  await store!.loadProject(project);
  for (const [i, t] of project.tracks.entries()) {
    if ('hasNoRender' in tracks[i]!) continue;
    files.set(renders[t.name] = `renders/${t.name}.wav`, encodeWav(await renderProject(alone(project, t), store!, { tail: 1 }), 32));
  }
  const { project: whole, audio: parts } = await take(null);
  await parts!.loadProject(whole);
  const mixOf = async (p: Project) => renderProject({ ...p, exactMix: null }, parts!, { tail: 0, end: SECONDS });
  const finished = await mixOf(whole);
  const late = audio(...[0, 1].map((c) => { const x = new Float32Array(finished.length + LATE); x.set(finished.getChannelData(c), LATE); return x; }));
  files.set('mixdown.wav', encodeWav(late, 32));

  const result = await take('mixdown.wav');
  const done = await finishImport(result);
  const heard = new AudioStore(async (id) => result.assets.get(id));
  await heard.loadProject(done);
  const { rest, file } = (await measureRest(done, heard, heard.get(done.exactMix!.assetId)!))!;
  result.assets.set(rest.assetId, file);
  const p: Project = { ...done, exactMix: { ...done.exactMix!, rest }, assets: { ...done.assets, [rest.assetId]: { id: rest.assetId, name: '', kind: 'audio', ext: 'wav' } } };
  await heard.loadProject(p);
  return { p, whole, late, mixOf, play: (x: Project, options = {}) => renderProject(x, heard, options) };
}

/** What is left of `a` against `b`, in dB. */
function left(a: AudioBuffer, b: AudioBuffer): number {
  let [r, e] = [0, 0];
  for (const c of [0, 1]) {
    const [x, y] = [a.getChannelData(c), b.getChannelData(c)];
    for (let i = 0; i < y.length; i++) { r += ((x[i] ?? 0) - y[i]!) ** 2; e += y[i]! ** 2; }
  }
  return 10 * Math.log10(r / e + 1e-20);
}

describe.each(Object.entries(songs))('a song with %s', (_, tracks) => {
  let s: Awaited<ReturnType<typeof made>>;
  beforeAll(async () => { s = await made(tracks); });

  test('untouched, it plays the finished mix sample for sample', async () => {
    expect(usableMix(s.p)).toBeTruthy();
    expect(Math.round(s.p.exactMix!.delay * SR)).toBe(LATE);
    const out = await s.play(s.p);
    for (const c of [0, 1]) expect(Buffer.compare(Buffer.from(out.getChannelData(c).slice().buffer), Buffer.from(s.late.getChannelData(c).slice().buffer))).toBe(0);
  });

  test('muting any track leaves the others as they are in it', async () => {
    const was = s.p.tracks.filter((t) => isAudible(s.p, t));
    expect(was.length).toBeGreaterThan(2);
    const levels = await Promise.all(was.map(async (t) => {
      const same = s.whole.tracks.find((x) => x.name === t.name)!;
      return left(await s.play(updateTrack(s.p, t.id, { muted: true }), { tail: 0, end: SECONDS }), await s.mixOf(updateTrack(s.whole, same.id, { muted: true })));
    }));
    console.info(`Without one track, the others differ by ${levels.map((x) => x.toFixed(0)).join(', ')} dB`);
    for (const level of levels) expect(level).toBeLessThan(-60);
  });
});

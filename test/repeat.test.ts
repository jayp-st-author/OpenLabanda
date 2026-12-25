/**
 * The same song has to sound the same each time: whenever playing starts, and whatever other tracks do. What a finished
 * mix has besides our tracks was measured against one render of ours, and only fits a sound that is the same again.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { createGraph } from '../src/engine/graph.ts';
import { renderProject } from '../src/engine/offline.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { instrumentById } from '../src/instruments/registry.ts';
import type { Project } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { apart, soft } from './soft-kit.ts';
import { NodeWorker } from './workers.ts';

afterEach(() => { vi.unstubAllGlobals(); });

const sounds = new Map([['a', audio(noise(2 * SR, 1).map((v) => v * 0.3))]]);
const sides = (b: AudioBuffer, from = 0, frames = b.length - from) => [0, 1].map((c) => b.getChannelData(c).slice(from, from + frames));
/** The mixer after `at` frames of silence. */
async function after(p: Project, at: number, frames = 2 * SR) {
  const ctx = new OfflineAudioContext(2, at + frames + SR, SR);
  const graph = await createGraph(ctx, p, sounds);
  graph.schedule(0, at / SR);
  const out = await ctx.startRendering();
  const late = at + Math.round(graph.latency * SR);
  graph.dispose();
  return sides(out, late, frames);
}
const fx = (type: string) => ({ id: type, type, bypass: false, params: {} });

test.each(['saw-pluck', 'warm-pad', 'synth-bass', 'choir', 'pizzicato'])('%s plays a note the same whenever the song starts, and whatever it played before', async (id) => {
  const play = async (at: number, before: boolean) => {
    const ctx = new OfflineAudioContext(2, at + 5 * SR, SR);
    await prepareWorklets(ctx);
    const node = instrumentById(id)!.create(ctx, { chorus: 0.5 }, { bpm: 120, pads: [], getAudio: () => undefined });
    node.output.connect(ctx.destination);
    node.sync(at / SR, 0);
    if (before) node.play(50, 0.5, at / SR, 0.1);
    for (const pitch of [60, 64]) node.play(pitch, 0.8, at / SR + 4, 0.4);
    return sides(await ctx.startRendering(), at + 4 * SR);
  };
  const plain = await play(0, false);
  expect(apart(await play(172 * 128, true), plain).off).toBeLessThan(-90);
  // Not on a whole block, as in a loop of any length, the filter gets there in other steps.
  expect(apart(await play(22050, false), plain).off).toBeLessThan(-45);
});

test('notes, hits and clips halfway between two samples begin on the same one each time', () => soft(async () => {
  const at = Array.from({ length: 12 }, (_, i) => ({ pitch: 38, velocity: 0.8, start: 0.125 + i * 0.13, duration: 0.05 }));
  const kinds = [midiTrack('t', at, {}, { instrument: { id: 'saw-pluck', params: {} } }), midiTrack('t', at, {}, { kind: 'drums', instrument: { id: 'studio-kit', params: {} } }), audioTrack('t', at.map(({ start }) => ({ start, duration: 0.05 })))];
  for (const t of kinds) {
    const p = { ...song(t), mastering: null };
    const whole = await renderProject(p, sounds, { end: 2, tail: 0 });
    for (let from = 1000; from < 5500; from += 503) expect(apart(sides(await renderProject(p, sounds, { start: from / SR, end: 2, tail: 0 })), sides(whole, from)).off).toBeLessThan(-90);
  }
}));

test.each(['chorus', 'ensemble-chorus', 'spatial-chorus', 'vibrato', 'phaser', 'phase-pedal', 'vocal-doubler', 'tape'])('%s swings in step with the song', async (type) => {
  const p = { ...song(audioTrack('t', [{ duration: 2 }], { effects: [fx(type)] })), mastering: null };
  const [a, b] = [await after(p, 0), await after(p, 172 * 128)].map((x) => x.map((data) => data.subarray(0.1 * SR)));
  expect(apart(a!, b!).off).toBeLessThan(-90);
});

test('an effect that takes a moment changes nothing in the other tracks', async () => {
  const keys = midiTrack('keys', [{ pitch: 40, velocity: 0.8, start: 0.1, duration: 0.5 }], {}, { instrument: { id: 'synth-bass', params: {} } });
  const alone = { ...song(keys), mastering: null };
  const late = { ...alone, tracks: [keys, audioTrack('silent', [], { effects: [fx('clean-limiter')] })] };
  expect(apart(await after(late, 0), await after(alone, 0)).off).toBeLessThan(-90);
});

test('a render begins like playing does, where the compressor has heard silence before', async () => {
  const p = { ...song(audioTrack('t', [{ duration: 2 }], { effects: [fx('compressor')] })), mastering: null };
  // Ours, because it does what the one of the browsers does.
  await soft(async () => expect(apart(sides(await renderProject(p, sounds, { tail: 0 })), await after(p, 690 * 128)).off).toBeLessThan(-90));
});

test('what is left of a tuned clip in an imported song keeps its phases, in workers too', () => soft(async () => {
  // Another one each time, as if the song had been opened again.
  const long = () => new Map([['a', audio(noise(8 * SR, 5).map((v) => v * 0.3))]]);
  const t = audioTrack('t', [{ id: 'x', duration: 3, pitchShift: 2 }, { id: 'y', start: 3, offset: 3, duration: 3, pitchShift: 2 }], { effects: [fx('gain')] });
  const untouched = { ...song(t), mastering: null };
  const p: Project = { ...untouched, exactMix: { assetId: 'none', delay: 0, signature: '', masterVolume: 1, untouched } };
  const play = async (q: Project, workers: boolean) => sides(await renderProject(q, long(), { start: 0, end: 6, tail: 0, includeMaster: false, workers }), 3.1 * SR);
  const whole = await play(p, false);
  vi.stubGlobal('Worker', NodeWorker);
  const left = { ...p, tracks: [{ ...t, regions: t.regions.slice(1) }] };
  for (const workers of [false, true]) expect(apart(await play(left, workers), whole).off, `${workers}`).toBeLessThan(-60);
}));

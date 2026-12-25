/** Hearing yourself through the effects of the track. */
import { expect, test } from 'vitest';
import { Monitor } from '../src/engine/monitor.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import type { Effect, Project } from '../src/model/types.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { SR } from './engine-kit.ts';

const ID = 'vox';
const song = (volume: number, effects: Effect[] = []): Project => (
  addRegion(addTrack(newProject(), { ...newTrack('audio', 'Vox'), id: ID, volume, effects, muted: true }), ID, newAudioRegion('gone', 0, 4, 'Vox'))
);
/** What comes out of the speakers for a tone of this level. */
async function heard(project: Project | null, level = 0.2, seconds = 1) {
  const ctx = new OfflineAudioContext(2, seconds * SR, SR);
  await prepareWorklets(ctx);
  const input = new OscillatorNode(ctx, { frequency: 441 });
  const gain = new GainNode(ctx, { gain: level });
  input.connect(gain);
  input.start();
  const monitor = new Monitor(ctx as unknown as AudioContext, gain, ID, project);
  let howled = false;
  monitor.onHowl = () => { howled = true; };
  const out = (await ctx.startRendering()).getChannelData(0);
  await new Promise((r) => setTimeout(r, 50));
  return { monitor, howled, peak: (from: number, to: number) => Math.max(...out.subarray(from * SR, to * SR).map(Math.abs)) };
}

test('comes up slowly and goes through the volume and the effects, also when the track is muted', async () => {
  const direct = await heard(null);
  expect(direct.peak(0, 0.02)).toBeLessThan(0.03);
  expect(direct.peak(0.5, 1)).toBeCloseTo(0.2, 2);
  const quiet = await heard(song(0.5));
  expect(quiet.peak(0.5, 1)).toBeCloseTo(0.1, 2);
  const driven = await heard(song(1, [{ id: 'fx', type: 'overdrive', bypass: false, params: {} }]));
  expect(Math.abs(driven.peak(0.5, 1) - 0.2)).toBeGreaterThan(0.02);
});

test('says how much delay the effects add, and names them', async () => {
  expect((await heard(null)).monitor.latency).toBe(0);
  const { monitor } = await heard(song(1, [
    { id: 'a', type: 'overdrive', bypass: false, params: {} }, { id: 'b', type: 'clean-limiter', bypass: false, params: {} },
  ]));
  expect(monitor.causes.map((c) => c.name).sort()).toEqual(['Clean Limiter', 'Overdrive']);
  // The mixer waits for whole blocks.
  const frames = monitor.causes.reduce((sum, c) => sum + c.seconds, 0) * SR;
  expect(monitor.latency * SR).toBeCloseTo(Math.ceil(frames / 128) * 128, 3);
  expect(monitor.causes[0]!.seconds).toBeGreaterThanOrEqual(monitor.causes[1]!.seconds);
});

test('is cut off when the level runs away', async () => {
  const loud = await heard(null, 1);
  expect(loud.howled).toBe(true);
  expect(loud.peak(0.6, 1)).toBe(0);
  expect((await heard(null, 0.5)).howled).toBe(false);
});

import { expect, test } from 'vitest';
import { defineWorklet, prepareWorklets } from '../src/engine/worklet.ts';

test('a worklet defined as a string runs on an offline context', async () => {
  defineWorklet('half', `registerProcessor('half', class extends AudioWorkletProcessor {
    process([i], [o]) { i.forEach((c, n) => c.forEach((v, k) => { o[n][k] = v / 2; })); return true; }
  });`);
  const ctx = new OfflineAudioContext(1, 4410, 44100);
  await prepareWorklets(ctx);
  const src = ctx.createConstantSource();
  src.connect(new AudioWorkletNode(ctx, 'half')).connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  expect(out.getChannelData(0)[2000]).toBeCloseTo(0.5, 5);
});

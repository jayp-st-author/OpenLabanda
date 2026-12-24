/** Effects save work where a sound is silent or the same on both sides. Nobody may hear that. */
import { expect, test } from 'vitest';
import { createAutoPitch } from '../src/effects/autopitch.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { fx, rand, render, samples, SR } from './effects-helpers.ts';

const voice = (t: number) => 0.4 * Math.sin(2 * Math.PI * 233 * t) + 0.1 * Math.sin(2 * Math.PI * 932 * t + 1);
const between = (t: number, a: number, b: number) => t >= a && t < b;
// A gap, the same on both sides, two different sides, a gap, and different again.
const left = samples(2.4, (t) => (between(t, 0.2, 1.1) || t > 1.7 ? voice(t) : 0));
const right = samples(2.4, (t) => (between(t, 0.2, 0.7) ? voice(t) : between(t, 0.7, 1.1) || t > 1.7 ? 0.7 * voice(t * 1.5) : 0));
/** Far too quiet to hear, but never silent and never the same on both sides, so nothing is saved. */
const busy = (x: Float32Array) => x.map((v) => v + 3e-9 * (2 + rand()));

test('at 192 kHz the last sample clears the tuning delay before silence skips work', async () => {
  const ctx = new OfflineAudioContext(1, 8192, 192000);
  await prepareWorklets(ctx);
  const tune = createAutoPitch(ctx, { tonic: 0, scale: [], strength: 0, mix: 0, bypass: true });
  const buffer = ctx.createBuffer(1, 128, ctx.sampleRate);
  buffer.getChannelData(0)[127] = 0.5;
  const source = new AudioBufferSourceNode(ctx, { buffer });
  source.connect(tune.input);
  tune.output.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  expect(out.getChannelData(0)[127 + Math.round(tune.latency * ctx.sampleRate)]).toBe(0.5);
});

test('sound with gaps and equal sides comes out as if every sample had been worked out', async () => {
  const effects = {
    'warm-overdrive': fx('warm-overdrive'), 'round-fuzz': fx('round-fuzz'), gate: fx('gate'), leveler: fx('leveler'), 'clean-limiter': fx('clean-limiter'),
    'vocal tuning': (ctx: BaseAudioContext) => createAutoPitch(ctx, { tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.8, mix: 1, bypass: false }),
  };
  const saved = await render([left, right], ...Object.values(effects));
  const whole = await render([busy(left), busy(right)], ...Object.values(effects));
  Object.keys(effects).forEach((name, n) => {
    for (const c of [0, 1]) {
      let worst = 0;
      for (let i = 0; i < 2.4 * SR; i++) worst = Math.max(worst, Math.abs(saved[n]![c]![i]! - whole[n]![c]![i]!));
      // Even that little noise moves the pitch that is found by a hair. A shortcut gone wrong is a thousand times louder.
      expect(worst, `${name}, side ${c}`).toBeLessThan(1e-4);
    }
  });
});

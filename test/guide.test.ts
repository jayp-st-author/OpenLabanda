/** Changed effects that are in the original app's render: the difference they make, played on the render. */
import { describe, expect, test } from 'vitest';
import { createGuide } from '../src/engine/guide.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { both } from './soft-kit.ts';

type Sides = Float32Array[];
const LATE = 2048;
/** How loud the difference between two sounds is against the second, in dB. */
function apart(a: Sides, b: Sides, from = 0, to = b[0]!.length): number {
  let [off, all] = [0, 1e-30];
  b.forEach((data, c) => { for (let i = from; i < to; i++) { off += (a[c]![i]! - data[i]!) ** 2; all += data[i]! ** 2; } });
  return 10 * Math.log10(off / all + 1e-30);
}
/** Noise that comes and goes, different on both sides. */
const sound = (frames: number, seed = 1): Sides => [seed, seed + 50].map((s) => noise(frames, s).map((v, i) => v * 0.3 * (0.5 + 0.5 * Math.sin(i / 9000)) ** 2));
const louder = (x: Sides, by: number): Sides => x.map((data) => data.map((v) => v * by));

describe('the difference that a change makes', () => {
  /** What comes out for a render and our sound then, now and by itself, each `waits` frames early. */
  const guided = async (inputs: (Sides | null)[], waits: [number, number, number, number] = [0, 0, 0, 0]): Promise<Sides> => {
    const frames = Math.max(...inputs.map((x) => x?.[0]!.length ?? 0));
    const ctx = new OfflineAudioContext(2, frames + 8192, SR);
    await prepareWorklets(ctx);
    const guide = createGuide(ctx, waits.map((w) => w / SR) as typeof waits);
    expect(Math.round(guide.latency * SR)).toBe(LATE);
    inputs.forEach((x, i) => {
      if (!x) return;
      const early = x.map((data) => { const out = new Float32Array(frames + 8192); out.set(data, 4096 - waits[i]!); return out; });
      const source = new AudioBufferSourceNode(ctx, { buffer: audio(...early) });
      source.connect(guide.node, 0, i);
      source.start();
    });
    guide.node.connect(ctx.destination);
    const out = await ctx.startRendering();
    return [0, 1].map((c) => out.getChannelData(c).slice(4096 + LATE, 4096 + LATE + frames));
  };
  const one = (by = 1) => louder(sound(SR), by);
  const render = sound(SR, 7);

  test('nothing changes without one, to the last bits', async () => {
    expect(apart(await guided([render, one(), one(), null]), render)).toBeLessThan(-120);
    // Nor where neither of ours has any sound.
    expect(apart(await guided([render, null, null, null]), render)).toBeLessThan(-120);
    expect(apart(await guided([render, one(), one(), null], [0, 300, 1777, 1777]), render)).toBeLessThan(-120);
  });

  test('the render gets as much louder or softer as ours, on each side', async () => {
    for (const by of [0.5, 2, 3.9]) expect(apart(await guided([render, one(), one(by), null]), louder(render, by))).toBeLessThan(-60);
    const [left] = one(), [, right] = one(0.25);
    expect(apart(await guided([render, one(), [left!, right!], null]), [render[0]!, render[1]!.map((v) => v / 4)])).toBeLessThan(-60);
    expect(Math.max(...(await guided([render, one(), null, null])).flatMap((x) => [...x]).map(Math.abs))).toBeLessThan(1e-3);
  });

  test('what the render has nothing of comes from our own sound', async () => {
    const quiet = louder(render, 0);
    expect(apart(await guided([quiet, null, one(), null], [0, 40, 700, 700]), one())).toBeLessThan(-60);
    // But only once where it plays by itself.
    expect(apart(await guided([quiet, null, one(), one()], [0, 40, 700, 700]), one())).toBeLessThan(-60);
    expect(apart(await guided([quiet, one(), one(), one()], [0, 40, 700, 700]), one())).toBeLessThan(-120);
  });

  test('a moment that sounds the same stays as it is', async () => {
    const now = one();
    // The second half is five times as loud, on one side.
    now[0]!.forEach((_, i, x) => { if (i > SR / 2) x[i]! *= 5; });
    const out = await guided([render, one(), now, null]);
    expect(apart(out, render, 0, SR / 2 - 2048)).toBeLessThan(-120);
    const step = (x: Float32Array) => x.reduce((most, v, i) => Math.max(most, i ? Math.abs(v - x[i - 1]!) : 0), 0);
    expect(step(out[1]!)).toBeLessThanOrEqual(step(render[1]!) * 1.001);
  });

  test('workers play the same', async () => {
    const [ours, theirs] = await both(() => guided([render, one(), louder(sound(SR, 3), 2), one(0.5)], [0, 128, 555, 555]));
    expect(apart(ours, theirs)).toBeLessThan(-140);
  });

  test('a broken sample is gone right away', async () => {
    const now = one();
    now[0]![5000] = NaN; now[1]![6000] = Infinity;
    const out = await guided([render, one(), now, null]);
    expect(out.every((x) => x.every(Number.isFinite))).toBe(true);
    expect(apart(out, render, 30_000)).toBeLessThan(-100);
  });

  test('silence costs next to nothing, and sounds the same as never having stopped', async () => {
    const gap = (x: Sides) => x.map((data) => { const out = new Float32Array(SR * 6); out.set(data); out.set(data, SR * 5); return out; });
    const out = await guided([gap(render), gap(one()), gap(one(0.5)), null]);
    expect(apart(out, gap(louder(render, 0.5)))).toBeLessThan(-60);
    expect(out.every((x) => x.subarray(SR * 2, SR * 4.9).every((v) => v === 0))).toBe(true);
  });
});

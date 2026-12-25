/** Our own Web Audio has to sound like the real one: every effect, standing still and moving. For instruments see soft-instruments.test.ts. */
import { describe, expect, test } from 'vitest';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { defaultParams, effects } from '../src/effects/registry.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { apart, both, soft } from './soft-kit.ts';

const SECONDS = 1.6;
const on = (i: number) => (i < 0.6 * SR || (i > 0.8 * SR && i < 1.3 * SR) ? 1 : 0);
const tone = (seed: number, hz: number) => noise(SECONDS * SR, seed).map((v, i) => on(i) * (0.3 * Math.sin((2 * Math.PI * hz * i) / SR) + 0.1 * Math.sin(i / 4) + 0.08 * v));
// The library forgets the right channel's reverb when its input goes silent, so there is always a trace of sound.
const trace = noise(SECONDS * SR, 9).map((v) => v * 1e-6);
const sound = [tone(1, 220).map((v, i) => v + trace[i]!), tone(2, 330).map((v, i) => v - trace[i]!)];

/**
 * Settings stay as they are for half a second and then keep moving. All times here fall on whole frames, because the
 * library puts what is planned between two frames on the nearest one, and browsers on the next.
 */
async function play(def: (typeof effects)[number]): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(2, SECONDS * SR, SR);
  await prepareWorklets(ctx);
  const source = new AudioBufferSourceNode(ctx, { buffer: audio(...sound) });
  const fx = def.create(ctx, defaultParams(def), { bpm: 120 });
  fx.sync?.(0, 0);
  for (const p of def.params) {
    if (p.type !== 'number') continue;
    for (let t = 0.5; t < 1.4; t += 0.25) {
      const x = 0.5 + 0.3 * Math.sin(t * 5);
      fx.set(p.key, p.curve === 'log' && p.min > 0 ? p.min * (p.max / p.min) ** x : p.min + (p.max - p.min) * x, t);
    }
  }
  source.connect(fx.input);
  fx.output.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  return [0, 1].map((c) => out.getChannelData(c).slice());
}

test('a loop is a block longer than its delay, as in Chromium', async () => {
  const [ours] = await both(async () => {
    const ctx = new OfflineAudioContext(1, 2048, SR);
    const source = new AudioBufferSourceNode(ctx, { buffer: audio(Float32Array.of(1)) });
    // Shorter than a block, which the specification would make a whole one.
    const line = new DelayNode(ctx, { delayTime: 100 / SR }), out = new GainNode(ctx), back = new GainNode(ctx, { gain: 0.5 });
    source.connect(line).connect(out).connect(ctx.destination);
    // The way out passes sound on as it is.
    out.connect(back).connect(line);
    source.start();
    return (await ctx.startRendering()).getChannelData(0).slice();
  });
  for (let n = 0; n < 5; n++) expect(ours[100 + n * 228]).toBeCloseTo(0.5 ** n, 4);
  expect(ours.reduce((sum, v) => sum + v, 0)).toBeCloseTo(2, 1);
});

test('a filter rounds what it feeds back to 32 bits, as in Chromium', async () => {
  const out = await soft(async () => {
    const ctx = new OfflineAudioContext(1, SR, SR);
    const source = new ConstantSourceNode(ctx, { offset: 1 });
    source.connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5, Q: 0 })).connect(ctx.destination);
    source.start();
    return (await ctx.startRendering()).getChannelData(0).slice();
  });
  // Measured in Chromium. Without the rounding the last two would be 0.97366 and 1.
  for (const [frame, level] of [[128, 0.0040621], [1000, 0.19501], [10000, 0.98918], [40000, 0.94134]] as const) expect(out[frame]).toBeCloseTo(level, 5);
});

// The library's compressor is another one than the browsers', which ours is made after. It is compared with samples from Chromium below.
const others = effects.filter((e) => e.id !== 'compressor');
describe('effects sound the same', () => {
  test.each(others)('$id', async (def) => {
    const [ours, theirs] = await both(() => play(def));
    const { level, off } = apart(ours, theirs);
    expect(level).toBeGreaterThan(-60);
    expect(off).toBeLessThan(-90);
    const still = apart(ours.map((c) => c.subarray(0, SR / 2)), theirs.map((c) => c.subarray(0, SR / 2)));
    expect(still.level).toBeGreaterThan(-60);
    expect(still.off).toBeLessThan(['modulation', 'delay', 'reverb'].includes(def.category) ? -90 : -100);
  });
});

test('the compressor does what the specification says about its curve and its make-up gain', async () => {
  const at = async (dB: number) => {
    const [ours] = await both(async () => {
      const ctx = new OfflineAudioContext(1, SR, SR);
      const node = ctx.createDynamicsCompressor();
      node.threshold.value = -24; node.knee.value = 0; node.ratio.value = 4; node.attack.value = 0.003; node.release.value = 0.1;
      const source = new ConstantSourceNode(ctx, { offset: 10 ** (dB / 20) });
      source.connect(node).connect(ctx.destination);
      source.start();
      return (await ctx.startRendering()).getChannelData(0).slice();
    });
    // 6 ms late.
    expect(ours[263]).toBe(0);
    expect(ours[266]).not.toBe(0);
    return 20 * Math.log10(ours.at(-1)!);
  };
  // Full scale would come out 18 dB lower. 60 % of that is given back.
  const makeUp = 18 * 0.6;
  expect(await at(-40)).toBeCloseTo(-40 + makeUp, 1);
  expect(await at(-4)).toBeCloseTo(-24 + 20 / 4 + makeUp, 0);
});

/** Settings, and what Chromium gives with them: frame, left, right. They fall where the sound sets in loudly, while it stays loud, and after it got quieter. */
const FROM_CHROMIUM: [DynamicsCompressorOptions, [number, number, number][]][] = [
  [{ threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }, [
    [5985, 0.0003269004, -0.04411979], [22165, 0.04578962, 0.04906661], [22418, 0.5092468, 0.2043958], [22671, -0.4593397, -0.09675024],
    [27919, -0.6606324, 0.443479], [49853, 0.03681289, -0.1387878], [66610, -0.02190026, 0.3525629], [82754, -0.2572612, 0.3217666],
  ]],
  [{ threshold: -30, knee: 0, ratio: 4, attack: 0.003, release: 0.1 }, [
    [5985, 0.0006576183, -0.08875482], [22165, 0.02912304, 0.03120727], [22418, 0.2759252, 0.1107478], [22671, -0.2393142, -0.0504065],
    [27919, -0.3429952, 0.2302508], [49853, 0.04271132, -0.1610254], [66610, -0.01221648, 0.1966679], [82754, -0.1431334, 0.1790225],
  ]],
  [{ threshold: -50, knee: 40, ratio: 20, attack: 0.05, release: 1 }, [
    [5985, 0.0007680397, -0.1036577], [22165, 0.1174764, 0.1258837], [22418, 1.096575, 0.4401311], [22671, -0.7295948, -0.1536738],
    [27919, -0.3910412, 0.2625039], [49853, 0.02611482, -0.09845516], [66610, -0.02548077, 0.4102041], [82754, -0.1647159, 0.2060167],
  ]],
  [{ threshold: -12, knee: 6, ratio: 2, attack: 0, release: 0.02 }, [
    [5985, 0.0003343725, -0.04512826], [22165, 0.04137804, 0.04433931], [22418, 0.5322238, 0.2136181], [22671, -0.480225, -0.1011493],
    [27919, -0.6934118, 0.4654836], [49853, 0.03607762, -0.1360158], [66610, -0.02295984, 0.3696207], [82754, -0.2721311, 0.340365],
  ]],
];
test.each(FROM_CHROMIUM)('the compressor gives the samples of Chromium: %o', async (options, samples) => {
  const level = (i: number) => (i < 400 ? 0 : i < 0.5 * SR ? 0.1 : i < SR ? 1 : i < 1.5 * SR ? 0.2 : 0.8);
  const wave = (peak: number, step: number) => Float32Array.from({ length: 2 * SR }, (_, i) => peak * level(i) * Math.sin(i * step));
  const out = await soft(async () => {
    const ctx = new OfflineAudioContext(2, 2 * SR, SR);
    const buffer = new AudioBuffer({ length: 2 * SR, numberOfChannels: 2, sampleRate: SR });
    buffer.copyToChannel(wave(0.7, 0.0313), 0);
    buffer.copyToChannel(wave(0.5, 0.0471), 1);
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(new DynamicsCompressorNode(ctx, options)).connect(ctx.destination);
    source.start();
    return ctx.startRendering();
  });
  const theirs = [1, 2].map((c) => Float32Array.from(samples, (s) => s[c]!));
  const ours = [0, 1].map((c) => Float32Array.from(samples, ([frame]) => out.getChannelData(c)[frame]!));
  expect(apart(ours, theirs).off).toBeLessThan(-76);
});

test('what stays turned down is left out without a difference, and turning it up after all is an error', async () => {
  const run = async (settled: boolean, later: boolean) => (await both(async () => {
    const ctx = new OfflineAudioContext(2, SR, SR) as OfflineAudioContext & { settled?: boolean; render?(out: Float32Array[]): boolean };
    if (!ctx.render) return [];
    await prepareWorklets(ctx);
    ctx.settled = settled;
    const def = effects.find((e) => e.id === 'harmonizer')!;
    const fx = def.create(ctx, defaultParams(def), { bpm: 120 });
    const source = new AudioBufferSourceNode(ctx, { buffer: audio(...sound) });
    source.connect(fx.input);
    fx.output.connect(ctx.destination);
    source.start();
    const out = [0, 1].map(() => new Float32Array(SR / 2));
    ctx.render(out);
    if (later) fx.set('octaveUp', 1, 0.6);
    return out;
  }))[0];
  const [all, less] = [await run(false, false), await run(true, false)];
  expect(apart(less, all).level).toBeGreaterThan(-30);
  expect(less).toEqual(all);
  await run(false, true);
  await expect(run(true, true)).rejects.toThrow('left out');
});

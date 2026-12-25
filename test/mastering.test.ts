import { describe, expect, test } from 'vitest';
import { createMastering, learnMastering, MASTERING_PRESETS } from '../src/engine/mastering.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { newMastering } from '../src/model/ops.ts';
import type { Mastering } from '../src/model/types.ts';
import { audio, noise, SR } from './engine-kit.ts';

async function master(sound: AudioBuffer, m: Mastering, during?: (update: (m: Mastering) => void, ctx: OfflineAudioContext) => void): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, sound.length + 2176, SR);
  await prepareWorklets(ctx);
  const node = createMastering(ctx, m);
  const source = new AudioBufferSourceNode(ctx, { buffer: sound });
  source.connect(node.input);
  node.output.connect(ctx.destination);
  source.start();
  during?.(node.update, ctx);
  const out = await ctx.startRendering();
  const late = Math.round(node.latency * SR);
  return audio(out.getChannelData(0).slice(late, late + sound.length), out.getChannelData(1).slice(late, late + sound.length));
}

/** Pulsing noise with a quiet and a loud half, different on both sides. */
const pulses = (seconds: number, level = 0.5) => audio(...[1, 2].map((seed) => noise(seconds * SR, seed).map((v, i) => (
  v * level * (i < (seconds * SR) / 2 ? 0.1 : 1) * (0.2 + 0.8 * Math.abs(Math.sin(i / 9000)))
))));
const rms = (x: Float32Array, a = 0, b = x.length) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
const peak = (b: AudioBuffer) => Math.max(...[0, 1].map((c) => b.getChannelData(c).reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const dB = (x: number) => 20 * Math.log10(x);

describe('mastering', () => {
  test('bypassed, and at zero intensity, the mix comes through unchanged', async () => {
    const sound = pulses(1);
    const off = await master(sound, { ...newMastering('loud'), bypass: true });
    const zero = await master(sound, newMastering('loud', 0));
    for (const c of [0, 1]) {
      const [x, a, b] = [sound, off, zero].map((s) => s.getChannelData(c)) as [Float32Array, Float32Array, Float32Array];
      expect(a).toEqual(x);
      expect(rms(b.map((v, i) => v - x[i]!))).toBeLessThan(1e-6);
    }
  });

  test.each(MASTERING_PRESETS.map((p) => p.id))('%s lifts quiet parts more than loud ones and never passes its ceiling', async (id) => {
    const sound = pulses(2, 0.9);
    const out = await master(sound, newMastering(id, 1));
    const gain = (a: number, b: number) => dB(rms(out.getChannelData(0), a * SR, b * SR) / rms(sound.getChannelData(0), a * SR, b * SR));
    expect(gain(0.1, 0.9)).toBeGreaterThan(gain(1.1, 1.9) + 1);
    expect(gain(0.1, 0.9)).toBeGreaterThan(1);
    expect(peak(out)).toBeLessThanOrEqual(0.9801);
    expect(peak(await master(sound, { ...newMastering(id, 1), input: 16 }))).toBeLessThanOrEqual(0.9801);
  });

  test('learns what another mastering did, and applies it to sound it hasn\'t heard', async () => {
    const theirs: Mastering = { ...newMastering('clear', 0.7), low: 2 };
    const sound = pulses(6);
    // Their mix sits 100 samples later and went through a fader at 0.8.
    const mix = await master(sound, theirs);
    const late = audio(...[0, 1].map((c) => {
      const x = new Float32Array(mix.length);
      x.set(mix.getChannelData(c).subarray(0, -100).map((v) => v * 0.8), 100);
      return x;
    }));
    const learned = (await learnMastering(sound, late, { delay: 100 / SR, level: 0.8, name: 'Theirs', intensity: 0.5 }))!;
    expect(learned.table.length).toBe(320);
    const other = audio(noise(3 * SR, 7).map((v, i) => v * 0.3 * Math.abs(Math.sin(i / 20000))), noise(3 * SR, 8).map((v) => v * 0.1));
    const want = await master(other, theirs);
    const got = await master(other, { ...newMastering('learned'), learned });
    const [x, y] = [want.getChannelData(0), got.getChannelData(0)];
    expect(dB(rms(y.map((v, i) => v - x[i]!)) / rms(x))).toBeLessThan(-25);
  });

  test('a learned table is exact at the intensity it was measured at, and scales in dB from there', async () => {
    const sound = pulses(1, 0.05);
    const gain = async (measured: number, intensity: number) => {
      const learned = { name: '', intensity: measured, ceiling: 1, table: Array.from({ length: 320 }, () => 0.35) };
      const out = await master(sound, { ...newMastering('learned', intensity), learned });
      return rms(out.getChannelData(0)) / rms(sound.getChannelData(0));
    };
    // Both halves of the table add up to 0.7.
    expect(await gain(0.5, 0.5)).toBeCloseTo(0.7, 3);
    expect(await gain(0, 0)).toBeCloseTo(0.7, 3);
    expect(await gain(0.5, 0)).toBeCloseTo(1, 3);
    expect(await gain(0.5, 1)).toBeCloseTo(0.49, 3);
    expect(await gain(0.25, 1)).toBeCloseTo(0.7 ** 4, 3);
  });

  test('is as loud from the first sample on as later, also with every band turned', async () => {
    const [table, delays] = [Array.from({ length: 320 }, (_, i) => (i % 40 < 20 ? 0.3 : 0.7)), Array.from({ length: 16 }, (_, b) => (b % 2 ? 1 : -1) * 2e-5 * (16 - b))];
    const m: Mastering = { ...newMastering('learned'), learned: { name: '', intensity: 0.5, ceiling: 1, table, delays } };
    const sound = audio(noise(SR, 1).map((v) => v * 0.5), noise(SR, 2).map((v) => v * 0.5));
    const silence = new Float32Array(SR / 2);
    const later = audio(...[0, 1].map((c) => Float32Array.from([...silence, ...sound.getChannelData(c)])));
    const [first, second] = [await master(sound, m), await master(later, m)].map((x) => x.getChannelData(0));
    expect(rms(first!, 0, 2048) / rms(second!, SR / 2, SR / 2 + 2048)).toBeCloseTo(1, 1);
  });

  test('plays the rest from the first sample on without waiting for a message', async () => {
    const ctx = new OfflineAudioContext(2, 8192, SR);
    await prepareWorklets(ctx);
    const node = createMastering(ctx, { ...newMastering('balanced'), bypass: true }, { tracks: 1, block: 2048, data: new Uint8Array(4 * 32).fill(255) }, [[1, 1]]);
    const rest = new AudioBuffer({ length: 4096, numberOfChannels: 3, sampleRate: SR });
    for (const c of [0, 1]) rest.copyToChannel(new Float32Array(4096).fill(0.5), c);
    rest.copyToChannel(new Float32Array(4096).map((_, i) => i), 2);
    const source = new AudioBufferSourceNode(ctx, { buffer: rest });
    source.connect(node.input, 0, 1);
    node.output.connect(ctx.destination);
    source.start();
    const out = (await ctx.startRendering()).getChannelData(0), late = Math.round(node.latency * SR);
    for (const i of [0, 100, 2000]) expect(out[late + i]).toBeCloseTo(0.5, 5);
  });

  test('recovers from a broken sample', async () => {
    const sound = pulses(1);
    sound.getChannelData(0)[5000] = NaN;
    sound.getChannelData(1)[6000] = Infinity;
    const out = await master(sound, newMastering('loud'));
    expect([0, 1].every((c) => out.getChannelData(c).every(Number.isFinite))).toBe(true);
    expect(rms(out.getChannelData(0), 30000)).toBeGreaterThan(0.05);
  });

  test('silence teaches nothing', async () => {
    const silent = audio(new Float32Array(SR), new Float32Array(SR));
    expect(await learnMastering(silent, silent)).toBeNull();
  });
});

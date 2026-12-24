import { afterEach, expect, test, vi } from 'vitest';
import { renderProject } from '../src/engine/offline.ts';
import { joinSpans, spanOf, stretched } from '../src/engine/stretch.ts';
import { sliceRegion } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR, standIns } from './engine-kit.ts';

afterEach(() => vi.unstubAllGlobals());

/** A 440 Hz tone from 0.5 s to 1 s in two seconds of silence. */
const tone = audio(new Float32Array(2 * SR).map((_, i) => (i >= SR / 2 && i < SR ? 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR) : 0)));

function pitch(d: Float32Array, from: number, to: number): number {
  const ups: number[] = [];
  for (let i = from; i < to; i++) if (d[i]! <= 0 && d[i + 1]! > 0) ups.push(i - d[i]! / (d[i + 1]! - d[i]!));
  return ((ups.length - 1) * SR) / (ups.at(-1)! - ups[0]!);
}
const whole = (rate: number, semitones: number) => ({ rate, semitones, from: 0, to: tone.length });
const energy = (d: Float32Array, from: number, to: number) => d.subarray(Math.round(from), Math.round(to)).reduce((s, v) => s + v * v, 0);

test.each([[2, 0], [0.5, 0], [1, 12], [1.25, -5]])('speed %d with %i semitones', async (rate, semitones) => {
  const out = await stretched(tone, whole(rate, semitones));
  const d = out.channels[0]!;
  expect(out.length).toBe(Math.round(tone.length / rate));
  const k = SR / rate;
  expect(pitch(d, Math.round(0.65 * k), Math.round(0.85 * k)) / (440 * 2 ** (semitones / 12))).toBeCloseTo(1, 2);
  // The tone is where it belongs, give or take 30 ms of smearing.
  const all = energy(d, 0, d.length);
  expect(energy(d, 0.5 * k - 0.03 * SR, k + 0.03 * SR) / all).toBeGreaterThan(0.97);
  expect(energy(d, 0.5 * k, 0.75 * k) / all).toBeCloseTo(0.5, 1);
});

test('copies are shared until forgotten', async () => {
  expect(await stretched(tone, whole(2, 0))).toBe(await stretched(tone, whole(2, 0)));
});

const clip = (change: Partial<AudioRegion>) => audioTrack('t', [{ duration: 1, preservePitch: true, ...change }]);
const only = (t: ReturnType<typeof clip>) => t.regions[0] as AudioRegion;
async function render(track: ReturnType<typeof clip>, source: AudioBuffer): Promise<Float32Array> {
  const out = await renderProject(song(track), new Map([['a', source]]), { deps: { ...standIns(), stretched } });
  const data = new Float32Array(out.length);
  out.copyFromChannel(data, 0);
  return data;
}

test('only what a clip plays is stretched, and it plays in its place', async () => {
  // The tone lasts from 30.5 s to 31 s of a minute.
  const minute = () => audio(new Float32Array(60 * SR).map((_, i) => (i >= 30.5 * SR && i < 31 * SR ? 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR) : 0)));
  for (const change of [{ offset: 30 }, { offset: 60 - 31.5, reversed: true }]) {
    const source = minute();
    const track = clip({ playbackRate: 1.5, ...change });
    const copy = await stretched(source, spanOf(only(track), source)!);
    expect(copy.channels[0]!.length).toBeLessThan(4 * SR);
    expect(copy.length).toBe(40 * SR);
    const d = await render(track, source);
    const all = energy(d, 0, d.length);
    expect(energy(d, (0.5 / 1.5 - 0.03) * SR, (1 / 1.5 + 0.03) * SR) / all).toBeGreaterThan(0.97);
  }
  expect(spanOf(only(clip({ offset: 70, playbackRate: 2 })), minute())).toBeNull();
});

test('clips that share or adjoin sound share a copy; others don\'t', () => {
  const s = (from: number, to: number, rate = 2) => ({ rate, semitones: 0, from, to });
  expect(joinSpans([s(50, 60), s(0, 10), s(10, 20), s(5, 8), s(5, 8, 3)])).toEqual([s(0, 20), s(5, 8, 3), s(50, 60)]);
});

test.each([{}, { reversed: true }, { pitchShift: 3 }, { preservePitch: false, pitchShift: -2 }])('a split leaves no seam in a stretched clip: %o', async (change) => {
  const source = () => audio(noise(12 * SR, 7));
  const one = clip({ start: 0.1234567, duration: 3, offset: 4.05, playbackRate: 1.31, ...change });
  const pieces = [[0, 0.91], [0.91, 1.98765], [1.98765, 9]].flatMap(([a, b]) => sliceRegion(only(one), a!, b!));
  const x = await render(one, source());
  const y = await render({ ...one, regions: pieces }, source());
  expect(x.length).toBe(y.length);
  expect(x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i]!)), 0)).toBeLessThan(1e-5);
  expect(energy(x, 0, x.length)).toBeGreaterThan(100);
});

test('an error in the background is reported, not waited for', async () => {
  const page: { onmessage?(e: { data: unknown }): void } = {};
  vi.stubGlobal('self', { postMessage: (data: unknown) => page.onmessage!({ data }) });
  await import('../src/engine/stretch-worker.ts');
  vi.stubGlobal('Worker', class {
    constructor() { return Object.assign(page, this); }
    postMessage = () => void (self.onmessage as unknown as (e: object) => void)({ data: { input: [], sampleRate: SR, rate: 1, semitones: 0 } });
    terminate = () => {};
  });
  await expect(stretched(audio(noise(SR)), { rate: 3, semitones: 0, from: 0, to: SR })).rejects.toThrow('Changing the speed or pitch');
});

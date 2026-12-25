import { afterEach, expect, test, vi } from 'vitest';
import { renderProject } from '../src/engine/offline.ts';
import { joinSpans, spanOf, stretched } from '../src/engine/stretch.ts';
import { isRecorded, sliceRegion } from '../src/model/ops.ts';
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
  const d = out.channels[0] as Float32Array;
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

/** What every clip below plays: clicks at these seconds of a recording that lasts six. */
const CLICKS = [0.4, 1.13, 1.71, 2.45, 3.02, 3.9, 4.61, 5.37];
const clicks = () => {
  const d = new Float32Array(6 * SR);
  for (const s of CLICKS) d[Math.round(s * SR)] = 1;
  return audio(d);
};

test.each([0.5, 0.7, 0.8, 1.25, 2].flatMap((playbackRate) => [0, 3].flatMap((pitchShift) => [false, true].map((reversed) => ({ playbackRate, pitchShift, reversed })))))('every click is in its place: %o', async (how) => {
  const { playbackRate: rate, reversed } = how;
  for (const cut of [{ offset: 0, duration: 3 }, { offset: 0.9, duration: 2 }, { offset: 0.9, duration: 3, loopLength: 1.3 }]) {
    const { offset, duration, loopLength = duration } = cut;
    const start = 0.31;
    const d = await render(clip({ start, ...how, ...cut }), clicks());
    // Worked out from the recording alone: turn it round, cut it, then play it at its speed. Each repeat begins again.
    const heard = CLICKS.map((s) => ((reversed ? 6 - s : s) - offset) / rate).filter((s) => s > 0.03 && s < loopLength - 0.03);
    const places = [0, 1, 2].flatMap((k) => heard.map((s) => s + k * loopLength)).filter((s) => s < duration - 0.03).map((s) => (start + s) * SR);
    expect(places.length).toBeGreaterThan(0);
    for (const place of places) {
      const near = d.subarray(Math.round(place - 0.03 * SR), Math.round(place + 0.03 * SR));
      const all = energy(near, 0, near.length);
      expect(all).toBeGreaterThan(0.2);
      const middle = near.reduce((sum, v, i) => sum + v * v * i, 0) / all + Math.round(place - 0.03 * SR);
      expect(Math.abs(middle - place) / SR).toBeLessThan(0.001);
      // Hardly smeared: nearly all of it lies within 3 ms.
      expect(energy(d, place - 0.003 * SR, place + 0.003 * SR) / all).toBeGreaterThan(0.95);
    }
  }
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

/** A clip of an imported song, which stretches as BandLab does. */
const theirs = (change: Partial<AudioRegion>) => {
  const { start = 0, offset = 0, loopLength = 0 } = change;
  return clip({ ...change, stretch: { start, offset, loopLength, into: 0 } });
};

test.each([
  [{ start: 1500 / SR, playbackRate: 0.8, pitchShift: 2, loopLength: 20000 / SR, duration: 36000 / SR }, [[-0.4973, -0.3835], [-0.3455, -0.0312], [-0.2604, -0.0544], [0.0439, -0.0621], [0.2094, -0.2268]]],
  [{ start: 3000 / SR, playbackRate: 1.5, duration: 18000 / SR }, [[-0.3085, -0.3768], [-0.3063, 0.1277], [0.2636, 0.1835], [-0.065, 0.1948], [-0.295, 0.1703]]],
])('a clip from BandLab has the waves BandLab gives it: %o', async (how, expected) => {
  const bang = (i: number) => 0.5 * Math.exp((i % 7000) / -400) * Math.sin((i % 7000) ** 2 * 0.0004);
  const source = audio(
    new Float32Array(30000).map((_, i) => 0.3 * Math.sin(i * 0.031) + 0.1 * Math.sin(i * 0.5) + bang(i)),
    new Float32Array(30000).map((_, i) => 0.2 * Math.sin(i * 0.047) + 0.6 * bang(i)),
  );
  const { channels } = await stretched(source, spanOf(only(theirs(how)), source)!);
  // From another program with the same rules, whose sound of real clips is within -40 dB of BandLab's own.
  [100, 5000, 9000, 15000, 17000].forEach((frame, i) => channels.forEach((c, side) => expect(c[frame]).toBeCloseTo(expected[i]![side]!, 3)));
});

test.each([{}, { reversed: true }, { pitchShift: 3 }, { loopLength: 0.8 }])('a split leaves no seam in a clip from BandLab, and moving it changes nothing: %o', async (change) => {
  const source = () => audio(noise(12 * SR, 7));
  const one = theirs({ start: 1, duration: 3, offset: 4.05, playbackRate: 1.31, ...change });
  const pieces = [[1, 1.91], [1.91, 2.98765], [2.98765, 9]].flatMap(([a, b]) => sliceRegion(only(one), a!, b!));
  const x = await render(one, source());
  const y = await render({ ...one, regions: pieces }, source());
  const z = await render({ ...one, regions: pieces.map((r) => ({ ...r, start: r.start + 0.5 })) }, source());
  const off = (d: Float32Array, late: number) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - (d[i + late] ?? 0))), 0);
  expect(off(y, 0)).toBeLessThan(1e-5);
  expect(off(z, SR / 2)).toBeLessThan(1e-5);
  expect(energy(x, 0, x.length)).toBeGreaterThan(100);
});

test('a clip from BandLab that was changed since begins its stretching anew, and still plays the right part', async () => {
  const source = clicks();
  // Its loop, its speed or its content was changed after the import.
  for (const change of [{ loopLength: 1.3 }, { playbackRate: 0.8 }, { offset: 0.9 }]) {
    const r = { ...only(theirs({ start: 0.31, duration: 2.6, playbackRate: 1.25 })), ...change };
    const d = await render(audioTrack('t', [r]), source);
    const { offset, playbackRate, loopLength } = r;
    const place = 0.31 + (1.13 - offset) / playbackRate + loopLength;
    // BandLab's own way puts it up to 0.02 s beside the beat.
    const around = energy(d, (place - 0.15) * SR, (place + 0.15) * SR);
    expect(around).toBeGreaterThan(0.1);
    expect(energy(d, (place - 0.03) * SR, (place + 0.03) * SR) / around).toBeGreaterThan(0.9);
  }
});

test('hours of repeats or silence don\'t become one huge sound', () => {
  for (const change of [{ loopLength: 1 }, { offset: -86000 }]) {
    const span = spanOf(only(theirs({ ...change, playbackRate: 0.5, duration: 86400 * 2 })), clicks())!;
    expect(span.to - span.from).toBeLessThanOrEqual(6 * SR);
  }
});

test('only clips that stretch as BandLab does are what BandLab plays', () => {
  const how = { playbackRate: 1.5, pitchShift: 2 };
  expect([clip({}), clip(how), theirs(how), theirs({ ...how, preservePitch: false }), theirs({ ...how, pitchEdits: [{ start: 0, end: 1, shift: 1 }] })].map(isRecorded))
    .toEqual([true, false, true, false, false]);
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

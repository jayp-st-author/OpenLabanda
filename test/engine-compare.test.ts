import { stretch } from '../src/engine/pacer.ts';
import { describe, expect, test } from 'vitest';
import { compareMixes } from '../src/engine/compare.ts';
import { audio, noise, SR } from './engine-kit.ts';

const l = noise(12 * SR, 3);
const r = noise(12 * SR, 4);
const mix = audio(l, r);
const shifted = (d: Float32Array, by: number, f = (v: number, _i: number) => v) => d.map((_, i) => f(d[i - by] ?? 0, i));

test('identical mixes', async () => {
  const c = await compareMixes(mix, mix);
  expect(c).toMatchObject({ offsetSeconds: 0, gainDb: expect.closeTo(0, 9), residualDb: -200, loudnessDifferenceDb: 0 });
  expect(c.correlation).toBeCloseTo(1, 9);
});

test.each([[4000, 0.5], [-8000, 2]])('finds an offset of %i samples and a gain of %d', async (by, gain) => {
  const c = await compareMixes(audio(shifted(l, by, (v) => v * gain), shifted(r, by, (v) => v * gain)), mix);
  const db = 20 * Math.log10(gain);
  expect(Math.round(c.offsetSeconds * SR)).toBe(by);
  // A shifted copy lacks the last bit of the song.
  expect(c.gainDb).toBeCloseTo(db, 0);
  expect(c.loudnessDifferenceDb).toBeCloseTo(db, 0);
  expect(c.residualDb).toBeCloseTo(20 * Math.log10(Math.abs(gain - 1)), 0);
});

test('a loud bass that comes a little later in one mix does not pull everything else out of line', async () => {
  const bass = (late: number) => l.map((v, i) => 0.1 * v + 0.8 * Math.sin((2 * Math.PI * 47 * (i - late)) / SR));
  expect((await compareMixes(audio(bass(0)), audio(bass(100)))).offsetSeconds).toBe(0);
});

describe('sounds with nothing but lows line up', () => {
  const tone = (hz: number) => (i: number) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR);
  const kick = (i: number) => { const t = (i % (SR / 2)) / SR; return Math.exp(-9 * t) * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-30 * t)))); };
  const sounds: [string, (i: number) => number][] = [
    ...[30, 50, 100, 200].map((hz) => [`${hz} Hz`, tone(hz)] as [string, (i: number) => number]),
    ['two bass notes', (i) => (tone(41.2)(i) + tone(61.7)(i)) / 2], ['a kick', kick],
  ];
  test.each(sounds.flatMap(([name, sound]) => [0, 44, -300].map((by) => [name, by, sound] as const)))('%s, %i samples later', async (name, by, sound) => {
    const b = Float32Array.from({ length: 12 * SR }, (_, i) => sound(i));
    const found = Math.round((await compareMixes(audio(shifted(b, by)), audio(b), undefined, { loudness: false })).offsetSeconds * SR);
    // The earlier copy stops in the middle of a wave. That click alone may pull two notes one frame aside.
    if (name === 'two bass notes') expect(Math.abs(found - by)).toBeLessThanOrEqual(1);
    else expect(found).toBe(by);
  });
  test('of equally good places the nearest', async () => {
    const [a, b] = [13, 12].map((seconds) => Float32Array.from({ length: seconds * SR }, (_, i) => tone(100)(i + (seconds > 12 ? 100 : 0))));
    expect(Math.round((await compareMixes(audio(a!), audio(b!), undefined, { loudness: false })).offsetSeconds * SR)).toBe(341);
  });
});

test('measures added noise and says where it is', async () => {
  const dirt = noise(12 * SR, 9);
  const c = await compareMixes(audio(l.map((v, i) => v + 0.01 * dirt[i]!), r), mix);
  expect(c.residualDb).toBeCloseTo(-43, 0);
  const spot = await compareMixes(audio(l.map((v, i) => (i >= 7 * SR && i < 8 * SR ? v + 0.1 * dirt[i]! : v)), r), mix);
  expect(spot.worst[0]).toEqual({ time: 7, residualDb: expect.closeTo(-23, 0) });
});

test('silence and unrelated sound give finite answers', async () => {
  const none = await compareMixes(audio(new Float32Array(SR)), audio(new Float32Array(SR)));
  expect(Object.values(none).slice(0, 5).every((v) => Number.isFinite(v))).toBe(true);
  expect(Math.abs((await compareMixes(audio(r, l), mix)).correlation)).toBeLessThan(0.02);
});

test('a five-minute song takes a few seconds', async () => {
  const long = audio(noise(300 * SR, 5), noise(300 * SR, 6));
  const t = performance.now();
  expect((await compareMixes(long, long)).offsetSeconds).toBe(0);
  expect(performance.now() - t).toBeLessThan(15_000);
});

test('a stretch from after the end of a sound is silence', () => {
  const three = [new Float32Array([1, 2, 3])];
  expect(stretch(three, 5, 7)).toEqual([new Float32Array(2)]);
  expect(stretch(three, -1, 5)).toEqual([new Float32Array([0, 1, 2, 3, 0, 0])]);
});

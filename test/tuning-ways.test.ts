/** The ways of tuning, the voices in it, and that songs from before all this sound as they did. */
import { expect, test } from 'vitest';
import { createAutoPitch, tuningShape } from '../src/effects/autopitch.ts';
import type { AutoPitch } from '../src/model/types.ts';
import { SR, bin, fx, render, samples } from './effects-helpers.ts';
import { hz, line, middle, peak, pitchOf, plain, range, rms, sing } from './tuning-kit.ts';

const tune = (more: Partial<AutoPitch> = {}) => (ctx: BaseAudioContext) => createAutoPitch(ctx, { ...plain, ...more });
const ways = (['natural', 'tight', 'gentle'] as const).map((way) => tune({ way }));
const pitches = async (x: Float32Array<ArrayBuffer>, ...graphs: ReturnType<typeof tune>[]) => (await render([x], ...graphs)).map(([y]) => pitchOf(y!));

test('a slightly flat note: natural and tight correct it, gentle leaves it', async () => {
  const [natural, tight, gentle] = (await pitches(sing(1.2, () => 59.8), ...ways)).map((p) => middle(p, 0.6, 1));
  expect(natural).toBeCloseTo(60, 1);
  expect(tight).toBeCloseTo(60, 1);
  expect(Math.abs(gentle! - 59.8)).toBeLessThan(0.03);
});

test('a clearly wrong note: every way brings it into the scale, tight much sooner than natural', async () => {
  // C sharp, nearer to D, in C major.
  const all = await pitches(sing(1.4, (t) => (t < 0.05 ? NaN : 61.6)), ...ways);
  for (const p of all) expect(Math.abs(middle(p, 0.9, 1.2) - 62)).toBeLessThan(0.08);
  const low = await pitches(sing(1.4, (t) => (t < 0.05 ? NaN : 61.6)), ...(['natural', 'tight'] as const).map((way) => tune({ way, strength: 0.3 })));
  const off = low.map((p) => Math.abs(middle(p, 0.12, 0.18) - 62));
  expect(off[1]!).toBeLessThan(0.06);
  expect(off[0]!).toBeGreaterThan(0.15);
});

test('a slide: gentle leaves it as it is, tight makes steps of it', async () => {
  const slide = (t: number) => 60 + Math.min(7, Math.max(0, (t - 0.4) * 7));
  const x = sing(1.8, slide), dry = pitchOf(x);
  const [, tight, gentle] = await pitches(x, ...ways);
  const worst = (p: Float32Array) => Math.max(...[...p.slice(55, 125)].map((v, i) => Math.abs(v - dry[55 + i]!)).filter((v) => !Number.isNaN(v)));
  expect(worst(gentle!)).toBeLessThan(0.12);
  expect(worst(tight!)).toBeGreaterThan(0.35);
  // Most of the time the tight one is on a note of the scale.
  const onNotes = [...tight!.slice(55, 125)].filter((v) => plain.scale.some((s) => Math.abs((v % 12) - s) < 0.12)).length;
  expect(onNotes).toBeGreaterThan(50);
});

test('vibrato stays as much as it is asked to, around the right note', async () => {
  const x = sing(1.8, (t) => 59.75 + 0.35 * Math.sin(2 * Math.PI * 5.5 * t));
  const [none, half, all] = await pitches(x, tune({ strength: 1 }), tune({ strength: 1, vibrato: 0.5 }), tune({ strength: 1, vibrato: 1 }));
  expect(range(none!, 0.6, 1.5)).toBeLessThan(0.15);
  expect(range(half!, 0.6, 1.5)).toBeGreaterThan(0.25);
  expect(range(all!, 0.6, 1.5)).toBeGreaterThan(0.55);
  for (const p of [half!, all!]) {
    const part = [...p.slice(60, 150)];
    expect(Math.abs(part.reduce((a, b) => a + b, 0) / part.length - 60)).toBeLessThan(0.08);
  }
});

test('voices sing steps of the scale on their own side, and the octave is where it should be', async () => {
  const x = sing(1, () => 64.1);
  const [out] = await render([x], tune({ strength: 1, voices: [{ interval: 2, level: 0.8, pan: -1 }, { interval: -2, level: 0.8, pan: 1 }], octave: { up: false, level: 0.8 } }));
  const at = (c: number, midi: number) => bin(out![c]!, hz(midi), SR / 2);
  // E in C major: G above and C below.
  expect(at(0, 67)).toBeGreaterThan(8 * at(1, 67));
  expect(at(1, 60)).toBeGreaterThan(8 * at(0, 60));
  for (const c of [0, 1]) expect(at(c, 52)).toBeGreaterThan(0.2 * at(c, 64));
});

test('a third and a fifth are what they say, in every scale and without a key', async () => {
  const NOTES = [60, 62, 57], x = sing(1.8, (t) => (t % 0.6 > 0.5 ? NaN : NOTES[Math.floor(t / 0.6)]!));
  const every = Array.from({ length: 12 }, (_, i) => i), major = plain.scale, minor = [0, 2, 3, 5, 7, 8, 10], five = [0, 2, 4, 7, 9];
  // Semitones from C, D and A.
  const cases: [scale: number[], steps: number, sung: number[]][] = [
    [every, 2, [4, 4, 4]], [every, -2, [-4, -4, -4]], [every, 4, [7, 7, 7]], [every, 7, [12, 12, 12]],
    [five, 2, [4, 5, 3]], [five, 4, [7, 7, 7]], [five, -2, [-3, -5, -5]],
    [major, 2, [4, 3, 3]], [major, -2, [-3, -3, -4]], [minor, 2, [3, 3]], [minor, 4, [7, 6]],
  ];
  const [alone, ...outs] = await render([x], tune({ voices: [{ interval: 2, level: 0, pan: 0 }] }), ...cases.map(([scale, interval]) => tune({ scale, voices: [{ interval, level: 1, pan: 0 }] })));
  outs.forEach((out, i) => {
    const [scale, steps, sung] = cases[i]!, voice = out[0]!.map((v, k) => v - alone![0]![k]!);
    sung.forEach((shift, n) => {
      const want = NOTES[n]! + shift;
      expect.soft(Math.abs(middle(pitchOf(voice, want), n * 0.6 + 0.15, n * 0.6 + 0.4) - want), `${steps} steps from ${NOTES[n]} in ${scale}`).toBeLessThan(0.15);
    });
  });
});

test('another size of voice keeps the note, moves the vowel and lets breath through', async () => {
  const hiss = samples(0.5, () => 0.05 * Math.random() - 0.025);
  const note = sing(1.5, (t) => (t < 0.5 ? NaN : 57)), x = note.map((v, i) => v + (hiss[i] ?? 0));
  const [normal, big, small] = await render([x], tune(), tune({ formant: -4 }), tune({ formant: 4 }));
  const centre = (y: Float32Array) => {
    let sum = 0, all = 0;
    for (let k = 1; k < 30; k++) { const v = bin(y, k * hz(57), SR) ** 2; sum += v * k; all += v; }
    return sum / all;
  };
  const [a, b, c] = [normal, big, small].map((o) => centre(o![0]!));
  expect(b!).toBeLessThan(a! * 0.9);
  expect(c!).toBeGreaterThan(a! * 1.1);
  for (const o of [big, small]) {
    expect(Math.abs(middle(pitchOf(o![0]!, 57), 0.8, 1.2) - 57)).toBeLessThan(0.05);
    expect(20 * Math.abs(Math.log10(rms(o![0]!, 0.1, 0.4) / rms(normal![0]!, 0.1, 0.4)))).toBeLessThan(1);
  }
});

test('without the new settings it sounds exactly as before, and neutral ones change nothing', async () => {
  const x = line();
  const [old, neutral, harmony] = await render([x], tune(), tune({ way: 'natural', vibrato: 0, voices: [], colour: [], formant: 0, character: 'gone' }), fx('vocal-harmonizer', { level2: 0.4 }));
  for (const c of [0, 1]) expect(old![c]!.every((v, i) => v === neutral![c]![i])).toBe(true);
  // Measured before there were ways, voices and characters.
  const print = (y: Float32Array) => [0.3, 0.9, 1.5, 2.1].flatMap((at) => [0, 7, 13].map((k) => +y[Math.round(at * SR) + k * 11]!.toFixed(4)));
  expect([print(old![0]!), print(harmony![0]!)]).toMatchInlineSnapshot(`
    [
      [
        0.0261,
        -0.0739,
        0.0858,
        -0.0155,
        0.2811,
        0.0413,
        -0.0305,
        0.0228,
        -0.2363,
        -0.2411,
        0.0169,
        0.2676,
      ],
      [
        0.0431,
        0.1992,
        0.1532,
        -0.1188,
        0.0058,
        0.0385,
        -0.006,
        0.144,
        -0.3754,
        -0.3727,
        -0.068,
        0.3044,
      ],
    ]
  `);
  // Only what adds voices or effects needs new nodes while it plays.
  expect([tuningShape(plain), tuningShape({ ...plain, way: 'tight', vibrato: 1 })]).toEqual(['', '']);
  expect(new Set([{ formant: 2 }, { colour: [{ type: 'chorus', params: {} }] }, {}].map((s) => tuningShape({ ...plain, ...s }))).size).toBe(3);
  const latencies: number[] = [];
  await render([x.slice(0, 256)], (ctx) => { const n = tune()(ctx); latencies.push(n.latency * SR); return n; });
  expect(latencies[0]).toBeCloseTo(24);
});

test('mix at nothing, or turned off, is the dry sound in step with the rest', async () => {
  const x = line(), more = { voices: [{ interval: 2, level: 0.5, pan: 0 }], formant: 3 };
  let latency = 0;
  const outs = await render([x], ...[{ ...more, mix: 0 }, { ...more, bypass: true }].map((s) => (ctx: BaseAudioContext) => { const n = tune(s)(ctx); latency = Math.round(n.latency * SR); return n; }));
  for (const [y] of outs) expect(peak(y!.slice(latency).map((v, i) => v - x[i]!))).toBeLessThan(1e-5);
});

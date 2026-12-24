/** Moving single sung notes: how they sound. */
import { expect, test } from 'vitest';
import { middlePitch, soundToSung } from '../src/analysis/notes.ts';
import { withEdits } from '../src/engine/stretch-notes.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { A, at, B, clicks, colour, edited, log, mean, phrase, pitchAt, pitches, rms, sing, toHz } from './pitch-kit.ts';

test.each([[45, 4], [57, -3], [57, 1.37], [62, 4], [69, -12], [69, 2]])('a note at %d moved by %d lands there and leaves its neighbours alone', async (low, shift) => {
  const x = phrase(low);
  const y = await edited(x, [{ start: A, end: B, shift }]);
  expect(y.length).toBe(x.length);
  const landed = 100 * (mean(y, 0.6) - mean(x, 0.6) - shift);
  // Outside 20 ms around the edges every sample is the same.
  expect(y.subarray(0, at(A - 0.02))).toEqual(x.subarray(0, at(A - 0.02)));
  expect(y.subarray(at(B + 0.02))).toEqual(x.subarray(at(B + 0.02)));
  // No clicks where a plain cut has them, and no holes or bumps in the level.
  const cut = x.map((v, i) => (i >= at(A) && i < at(B) ? y[i + 40]! : v));
  const joins = [A, B].map((t) => clicks(y, t));
  // The singer isn't silent up there either, and the engine makes a jump in pitch 5 dB louder up there by itself.
  const usual = Math.max(...[0.3, A, 0.8, B, 1.3].flatMap((t) => [clicks(x, t), clicks(y, t === A || t === B ? 0.8 : t)]));
  const cuts = [A, B].map((t) => clicks(cut, t));
  const levels = [A, B].flatMap((t) => [-0.02, -0.01, 0, 0.01, 0.02].map((d) => 20 * Math.log10(rms(y, t + d - 0.01, t + d + 0.01) / Math.sqrt((rms(x, t - 0.05, t + 0.05) ** 2 + rms(y, t - 0.05, t + 0.05) ** 2) / 2))));
  log(low, shift, 'cents', landed.toFixed(1), 'joins', joins.map(Math.round), 'usual', Math.round(usual), 'plain cuts', cuts.map(Math.round), 'dB', levels.map((l) => l.toFixed(1)).join(' '));
  expect(Math.abs(landed)).toBeLessThan(5);
  expect(Math.max(...joins)).toBeLessThan(usual + 6);
  expect(Math.max(...cuts)).toBeGreaterThan(usual + 7);
  expect(Math.max(...levels.map(Math.abs))).toBeLessThan(3);
});

test.each([45, 52, 57, 62, 66, 69, 74])('the voice at %d keeps its colour when it moves up four semitones', async (pitch) => {
  const x = sing([{ for: 1, pitch }], { vibrato: 0 });
  const y = await edited(x, [{ start: 0.1, end: 0.9, shift: 4 }]);
  const c = colour(y, 0.5, toHz(pitch + 4));
  log('colour', pitch, c.toFixed(1), 'of itself', colour(x, 0.5, toHz(pitch)).toFixed(1));
  expect(Math.abs(c)).toBeLessThan(1);
});

test.each([[45, 0], [57, 2], [69, 0]])('steadying the note at %d takes out its vibrato', async (pitch, shift) => {
  const x = sing([{ for: 1.2, pitch }], { vibrato: 0.5 });
  const middle = middlePitch(soundToSung([x], SR), 0.2, 1)!;
  const spread = async (drift: number) => {
    const y = await edited(x, [{ start: 0.2, end: 1, shift, drift }]);
    const p = pitches(y, 0.27, 0.93);
    return { off: Math.max(...p.map((v) => 100 * Math.abs(v - middle - shift))), mean: 100 * (p.reduce((a, b) => a + b, 0) / p.length - middle - shift) };
  };
  const [all, some] = [await spread(1), await spread(0.5)];
  log('steady', pitch, all, some);
  expect(all.off).toBeLessThan(10);
  expect(Math.abs(all.mean)).toBeLessThan(5);
  expect(some.off).toBeGreaterThan(15);
  expect(some.off).toBeLessThan(35);
});

test('a moved note stays in time', async () => {
  // Taps on a held voice: their places can be read to a fraction of a millisecond.
  const x = sing([{ for: 1.4, pitch: 57 }], { vibrato: 0.5 });
  const y0 = x.map((v, i) => v * (0.15 + 0.85 * Math.exp(-((((i / SR) % 0.2) - 0.1) ** 2) / (2 * 0.012 ** 2))));
  const loudness = (d: Float32Array) => {
    let y = d.map((v) => v * v);
    for (let round = 0; round < 2; round++) {
      let sum = 0;
      y = y.map((v, i, all) => (sum += v - (all[i - at(0.005)] ?? 0)));
    }
    return y.map((v) => Math.sqrt(Math.max(0, v)));
  };
  const was = loudness(y0);
  for (const edit of [{ shift: 3 }, { shift: 0, drift: 1 }, { shift: -5, drift: 0.7 }]) {
    const is = loudness(await edited(y0, [{ start: 0.2, end: 1.2, ...edit }]));
    let best = [-1, 0];
    for (let late = -at(0.004); late <= at(0.004); late += 4) {
      let [xy, yy] = [0, 0];
      for (let i = at(0.25); i < at(1.15); i += 8) { xy += was[i]! * is[i + late]!; yy += is[i + late]! ** 2; }
      if (xy / Math.sqrt(yy) > best[0]!) best = [xy / Math.sqrt(yy), late];
    }
    log('late ms', edit, ((1000 * best[1]!) / SR).toFixed(2));
    expect(Math.abs((1000 * best[1]!) / SR)).toBeLessThan(1);
  }
});

test('notes that touch join directly, and a slice that changes nothing is not heard', async () => {
  const x = phrase(57);
  const same = await edited(x, [{ start: A, end: 0.8, shift: 0 }, { start: 0.8, end: B, shift: 0 }]);
  expect(same).toEqual(x);
  const whole = await edited(x, [{ start: A, end: B, shift: 3 }]);
  const halves = await edited(x, [{ start: A, end: 0.8, shift: 3 }, { start: 0.8, end: B, shift: 3 }]);
  const steps = await edited(x, [{ start: A, end: 0.8, shift: 3 }, { start: 0.8, end: B, shift: 1 }]);
  const level = (d: Float32Array) => 20 * Math.log10(rms(d, 0.785, 0.815) / rms(whole, 0.785, 0.815));
  log('touch dB', level(halves), level(steps));
  expect(Math.abs(level(halves))).toBeLessThan(1.5);
  expect(Math.abs(level(steps))).toBeLessThan(3);
  expect(pitchAt(halves, 0.8) - pitchAt(whole, 0.8)).toBeCloseTo(0, 0);
});

test('odd edits do no harm: at the ends, very short, on noise, in stereo', async () => {
  const x = noise(SR);
  const source = audio(x, noise(SR, 2));
  const out = await withEdits(source, [{ start: 0, end: 0.05, shift: 12, drift: 1 }, { start: 0.05, end: 0.055, shift: -12 }, { start: 0.5, end: 3, shift: 2, drift: 1 }], 0, SR);
  expect(out).toHaveLength(2);
  for (const c of out) expect(c.every((v) => Number.isFinite(v) && Math.abs(v) < 4)).toBe(true);
  expect(out[1]!.subarray(at(0.08), at(0.47))).toEqual(source.getChannelData(1).subarray(at(0.08), at(0.47)));
});

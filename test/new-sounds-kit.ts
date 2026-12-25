/** Measures the sounds that came after the first seventy, on the app's own Web Audio. Split in parts that can run side by side. */
import { beforeAll, expect, test } from 'vitest';
import { morePresets } from '../src/instruments/more-presets.ts';
import type { Preset } from '../src/instruments/presets.ts';
import { defaultInstrumentParams, instrumentById } from '../src/instruments/registry.ts';
import { RATE, brightness, cents, cut, db, jump, peak, probe, render, rms } from './instruments-render.ts';
import { soft } from './soft-kit.ts';

export const PARTS = 4;
/** How loud the first seventy play a chord at velocity 0.8, on average, in dB. */
const USUAL = -22.2;
/** SOUND_TABLE=<id pattern> measures and prints only matching sounds, for tuning them. */
const table = process.env.SOUND_TABLE;

/** What a peak would be without the ceiling at the end of the synth, which keeps everything below 0.98 and so hides how hard a sound runs into it. */
const unbent = (p: number) => (p > 0.8 ? 0.8 + 0.18 * Math.atanh(Math.min(1 - 1e-9, (p - 0.8) / 0.18)) : p);

async function measure({ id, arp }: Preset) {
  const def = instrumentById(id)!, low = def.category === 'bass', release = Number(defaultInstrumentParams(def).release);
  // Each note starts once the one before has rung out. Basses play in their own octave.
  const score: [pitches: number[], velocity: number, duration: number][] = [
    [low ? [36, 40, 43] : [60, 64, 67], 0.8, 1], [low ? [33, 36, 40, 43, 48] : [48, 55, 60, 64, 67], 0.8, 0.8], [[57], 0.63, 1], [[69], 0.63, 1],
    [[57], 0.25, 0.5], [[57], 1, 0.5], [[95], 0.8, 0.35],
  ];
  let t = 0.05;
  const at = score.map(([, , d]) => { const s = t; t += d + release + 0.13; return s; });
  const sound = await render(def, t, (node) => score.forEach(([ps, v, d], i) => ps.forEach((p) => node.play(p, v, at[i]!, d))));
  const part = (i: number) => cut(sound, at[i]!, at[i]! + score[i]![2]);
  const tails = score.map(([, , d], i) => db(peak(cut(sound, at[i]! + d + release + 0.05, at[i]! + d + release + 0.12)) / peak(part(i))));
  // The largest step around a note's start and end, against the largest inside the note.
  const clicks = [2, 3, 4, 5].map((i) => {
    const s = at[i]!, d = score[i]![2], inside = jump(cut(sound, s + 0.002, s + d - 0.01));
    return Math.max(jump(cut(sound, s - 0.005, s + 0.002)), jump(cut(sound, s + d - 0.005, s + d + release + 0.1))) / inside;
  });
  // At B6, anything between the harmonics is aliasing, or a sound's own noise.
  const b6 = 440 * 2 ** (26 / 12), high = part(6);
  const between = Math.max(...[0.27, 0.41, 0.62, 0.78].map((r) => probe(high[0], b6 * r, 4410, Math.floor(0.2 * RATE)).level));
  return {
    id, pattern: !!arp, noisy: def.params.some((p) => p.key === 'noise') || /string/.test(id), loud: db(rms(part(0))), five: unbent(peak(part(1))), a3: cents(part(2), 220), a4: cents(part(3), 440),
    louder: db(rms(part(5)) / rms(part(4))), brighter: brightness(part(5)) / brightness(part(4)), tail: Math.max(...tails), click: Math.max(...clicks), alias: db(between / rms(high)),
  };
}
type Measured = Awaited<ReturnType<typeof measure>>;

export function checkPart(part: number): void {
  const all: Measured[] = [];
  beforeAll(() => soft(async () => {
    for (const [i, p] of morePresets.entries()) if (i % PARTS === part && new RegExp(table ?? '').test(p.id)) all.push(await measure(p));
    if (table) for (const m of all) console.log(m.id.padEnd(18), Object.entries(m).filter(([, v]) => typeof v === 'number').map(([key, v]) => `${key} ${(v as number).toFixed(2)}`).join(' '));
  }), 120_000);
  /** Every sound that fails, with its number, so one run shows them all. */
  const failures = (good: (m: Measured) => boolean, show: (m: Measured) => number) => all.filter((m) => !good(m)).map((m) => `${m.id} ${show(m).toFixed(2)}`);

  test('a chord is about as loud as on the first seventy', () => {
    expect(all.length).toBeGreaterThan(40);
    expect(failures((m) => Math.abs(m.loud - USUAL) < 3, (m) => m.loud)).toEqual([]);
  });
  // The hardest plucks of the first seventy reach 1.5 as well, the xylophone aside.
  test('five notes at once don\'t run far into the ceiling', () => expect(failures((m) => m.five < 1.5, (m) => m.five)).toEqual([]));
  test('in tune within five cents', () => {
    // The other notes of a pattern blur this measurement of the one that was played.
    const near = (m: Measured) => (m.pattern ? 10 : 5);
    expect(failures((m) => Math.abs(m.a3) < near(m), (m) => m.a3)).toEqual([]);
    expect(failures((m) => Math.abs(m.a4) < near(m), (m) => m.a4)).toEqual([]);
  });
  test('silent once the release is over, without clicks at either end of a note', () => {
    expect(failures((m) => m.tail < -70, (m) => m.tail)).toEqual([]);
    expect(failures((m) => m.click < 1.35, (m) => m.click)).toEqual([]);
  });
  test('playing harder is louder and brighter', () => {
    expect(failures((m) => m.louder > 3, (m) => m.louder)).toEqual([]);
    expect(failures((m) => m.brighter > 1.02, (m) => m.brighter)).toEqual([]);
  });
  // Sounds with breath or string noise in them have a floor of their own.
  test('high notes have no aliasing', () => expect(failures((m) => m.alias < (m.noisy ? -50 : -65), (m) => m.alias)).toEqual([]));
}

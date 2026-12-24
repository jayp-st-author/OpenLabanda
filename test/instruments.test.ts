import { beforeAll, expect, test } from 'vitest';
import type { InstrumentDef } from '../src/instruments/types.ts';
import { defaultInstrumentParams, instruments } from '../src/instruments/registry.ts';
import { RATE, cents, cut, db, each, jump, peak, probe, render, rms, type Sound } from './instruments-render.ts';

/** Share of the sound's energy in fast movement: rises with brightness, whatever the level. */
const brightness = (s: Sound) => {
  const d = s.map((c) => c.map((v, i) => (i ? v - c[i - 1]! : 0))) as Sound;
  return rms(d) / rms(s);
};

/** SOUND_TABLE=<pattern> prints the measurements of matching instruments, for tuning presets. */
const table = process.env.SOUND_TABLE;
const melodic = instruments.filter((i) => i.category !== 'drums' && i.category !== 'sampler' && new RegExp(table ?? '').test(i.id));

interface Measured {
  def: InstrumentDef; release: number; loud: number; ffPeak: number; a3: number; a4: number;
  soft: number; hard: number; softDb: number; hardDb: number; tails: number[]; starts: number[]; worst: number; c7: number;
}

async function measure(def: InstrumentDef): Promise<Measured> {
  const release = Number(defaultInstrumentParams(def).release);
  // Each note starts once the one before has rung out.
  const score: [pitches: number[], velocity: number, duration: number][] = [
    [def.category === 'bass' ? [36, 40, 43] : [60, 64, 67], 0.63, 1], [[57], 0.63, 1], [[69], 0.63, 1],
    [[57], 0.25, 0.5], [[57], 1, 0.5], [[48, 55, 60, 64], 1, 0.6], [[95], 0.8, 0.35],
  ];
  let t = 0.05;
  const at = score.map(([, , d]) => { const s = t; t += d + release + 0.13; return s; });
  const sound = await render(def, t, (node) => score.forEach(([ps, v, d], i) => ps.forEach((p) => node.play(p, v, at[i]!, d))));
  const part = (i: number) => cut(sound, at[i]!, at[i]! + score[i]![2]);
  const tails = score.map(([, , d], i) => db(peak(cut(sound, at[i]! + d + release + 0.05, at[i]! + d + release + 0.12)) / peak(part(i))));
  // The largest step around a note's start and end, against the largest inside the note.
  const starts = score.slice(1, 5).map(([, , d], i) => {
    const s = at[i + 1]!, inside = jump(cut(sound, s + 0.002, s + d - 0.01));
    return Math.max(jump(cut(sound, s - 0.005, s + 0.002)), jump(cut(sound, s + d - 0.005, s + d + release + 0.1))) / inside;
  });
  // At B6, anything between the harmonics is aliasing (or a sound's own noise).
  const b6 = 440 * 2 ** (26 / 12), x = part(6)[0], n = Math.floor(0.2 * RATE);
  const heard = rms(part(6)), between = Math.max(...[0.27, 0.41, 0.62, 0.78].map((r) => probe(x, b6 * r, 4410, n).level));
  return {
    def, release, loud: db(rms(part(0))), ffPeak: peak(part(5)), a3: cents(part(1), 220), a4: cents(part(2), 440),
    soft: brightness(part(3)), hard: brightness(part(4)), softDb: db(rms(part(3))), hardDb: db(rms(part(4))),
    tails, starts, worst: Math.max(...starts), c7: db(between / heard),
  };
}

let all: Measured[] = [];
beforeAll(async () => {
  all = await each(melodic, measure);
  if (table) {
    for (const m of all) console.log(m.def.id.padEnd(16), 'rms', m.loud.toFixed(1), 'ff', m.ffPeak.toFixed(2), 'a3', m.a3.toFixed(1), 'a4', m.a4.toFixed(1),
      'bright', m.soft.toFixed(3), m.hard.toFixed(3), 'dyn', (m.hardDb - m.softDb).toFixed(1), 'tail', Math.max(...m.tails).toFixed(0), 'click', m.worst.toFixed(2), 'alias', m.c7.toFixed(0));
  }
}, 60_000);


/** Every instrument that fails a condition, with its number, so one run shows them all. */
const failures = (bad: (m: Measured) => boolean, show: (m: Measured) => number) => all.filter(bad).map((m) => `${m.def.id} ${show(m).toFixed(2)}`);

test('there are at least 40 melodic instruments, each with 4 to 8 knobs', () => {
  expect(all.length).toBeGreaterThanOrEqual(40);
  expect(instruments.filter((i) => i.category !== 'drums' && (i.params.length < 4 || i.params.length > 8)).map((i) => i.id)).toEqual([]);
});
test('A3 and A4 are in tune, bells included', () => {
  expect(failures((m) => !(Math.abs(m.a3) < 10), (m) => m.a3)).toEqual([]);
  expect(failures((m) => !(Math.abs(m.a4) < 10), (m) => m.a4)).toEqual([]);
});
test('a medium C major triad is equally loud on all of them (basses play it in their own octave)', () => {
  const levels = all.map((m) => m.loud);
  expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3);
});
test('a full-velocity four-note chord stays below full scale', () => {
  expect(failures((m) => m.ffPeak >= 0.985, (m) => m.ffPeak)).toEqual([]);
});
test('notes are silent once their release time is over', () => {
  expect(failures((m) => Math.max(...m.tails) > -70, (m) => Math.max(...m.tails))).toEqual([]);
});
test('starting and ending a note never steps further than the waveform itself', () => {
  expect(failures((m) => m.worst > 1.35, (m) => m.worst)).toEqual([]);
});
test('playing harder is both louder and brighter', () => {
  expect(failures((m) => m.hardDb - m.softDb < 3, (m) => m.hardDb - m.softDb)).toEqual([]);
  expect(failures((m) => m.hard / m.soft < 1.02, (m) => m.hard / m.soft)).toEqual([]);
});
test('high notes have no aliasing', () => {
  // Sounds with breath or string noise in them have a floor of their own.
  expect(failures((m) => m.c7 > (/noise/.test(m.def.params.map((p) => p.key).join()) || /string/.test(m.def.id) ? -50 : -65), (m) => m.c7)).toEqual([]);
});

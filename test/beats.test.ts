/** The finished beats as arrangements: they read, they have a form, they end, and they fit another song. */
import { describe, expect, test } from 'vitest';
import { regionNotes } from '../src/engine/regions.ts';
import { instrumentById } from '../src/instruments/registry.ts';
import { barLength } from '../src/model/ops.ts';
import type { MidiRegion, Project } from '../src/model/types.ts';
import { type BeatText, beats, beatSong, readBeat } from '../src/sounds/beats.ts';
import { packs } from '../src/sounds/catalogue.ts';
import { keyInSong, rangeOf } from '../src/sounds/fit.ts';
import { strayNotes } from '../src/sounds/score.ts';

/** Every bar as text: what each track plays in it, repeats of clips played out. */
function barsOf(p: Project, count: number): string[] {
  const bar = barLength(p), out = Array.from({ length: count }, () => [] as string[]);
  p.tracks.forEach((t, i) => t.regions.forEach((r) => {
    for (const n of regionNotes(r as MidiRegion)) {
      const at = Math.floor(n.start / bar + 1e-6);
      out[at]!.push(`${i} ${n.pitch} ${(n.start / bar - at).toFixed(3)} ${n.velocity}`);
    }
  }));
  return out.map((notes) => notes.sort().join('|'));
}

test('there is one for every pack, each with a name of its own', () => {
  expect(beats.map((b) => b.id).sort()).toEqual(packs.map((p) => p.id).sort());
  expect(new Set([...beats, ...packs].map((x) => x.name)).size).toBe(32);
});

describe.each(beats)('$name', (beat) => {
  const p = beatSong(beat), bars = barsOf(p, beat.bars);
  test('stays in its key and in the range of its instruments', () => {
    for (const { loop, on } of beat.tracks) {
      expect(strayNotes(loop), loop.name).toEqual([]);
      const pads = instrumentById(on)!.pads, [low, high] = rangeOf(on);
      for (const { pitch } of loop.notes) expect(pads ? pads.some((x) => x.pitch === pitch) : pitch >= low && pitch <= high, `${loop.name} ${pitch}`).toBe(true);
    }
  });
  test('lasts two to three minutes, has a form and markers, and every track plays', () => {
    expect(beat.seconds).toBeGreaterThanOrEqual(120);
    expect(beat.seconds).toBeLessThanOrEqual(180);
    const kinds = new Map(beat.sections.map((s) => [s.name.replace(/ \d$/, ''), bars.slice(s.bar, s.bar + s.bars).join('/')]));
    expect(kinds.size).toBeGreaterThanOrEqual(4);
    expect(new Set(kinds.values()).size).toBe(kinds.size);
    expect(p.markers.map((m) => [m.name, Math.round(m.time / barLength(p))])).toEqual(beat.sections.map((s) => [s.name, s.bar]));
    for (const t of p.tracks) expect(t.regions.length, t.name).toBeGreaterThan(0);
    expect(new Set(p.tracks.map((t) => t.name)).size).toBe(p.tracks.length);
  });
  test('no eight bars come more than twice, and none are empty', () => {
    const times = new Map<string, number>();
    for (let i = 0; i + 8 <= bars.length; i++) { const eight = bars.slice(i, i + 8).join('/'); times.set(eight, (times.get(eight) ?? 0) + 1); }
    expect(Math.max(...times.values())).toBeLessThanOrEqual(2);
    expect(bars.flatMap((b, i) => (b ? [] : [i]))).toEqual([]);
  });
  test('ends: in the last bar nothing begins after its first beat, and something rings', () => {
    const last = bars.at(-1)!.split('|').map((n) => Number(n.split(' ')[2]));
    expect(Math.max(...last)).toBeLessThan(0.26);
    expect(beat.sections.at(-1)!.name).toBe('Outro');
  });
  test('in the key and tempo of another song every track moves alike', () => {
    for (const key of ['Am', 'F#', 'Bb']) {
      const moved = beatSong(beat, { bpm: 100, key, start: 9.6 });
      expect([moved.bpm, moved.key]).toEqual([100, keyInSong(beat, key)]);
      expect(moved.markers[1]!.time).toBeCloseTo(9.6 + beat.sections[1]!.bar * 2.4);
      const by = new Set(moved.tracks.flatMap((t, i) => (t.kind === 'drums' ? [] : t.regions.flatMap((r, k) => (r as MidiRegion).notes.map((n, j) => (
        (((n.pitch - (p.tracks[i]!.regions[k] as MidiRegion).notes[j]!.pitch) % 12) + 12) % 12
      ))))));
      expect(by.size).toBe(1);
    }
  });
});

test('an arrangement that does not add up is refused, with the place', () => {
  const text = (row: string): BeatText => ({ name: 'X', pack: 'Chin Up', drive: 0, about: '', tracks: [['Bass', 'sub-bass', { db: 0 }, { A: 'E1/16 | G1/16' }]], form: [['Verse', 4, { Bass: row }]] });
  expect(readBeat(text('A/2 - A')).tracks[0]!.clips.map((c) => [c.start, c.length, c.times, c.notes[0]!.pitch])).toEqual([[0, 4, 1, 31], [8, 8, 1, 28]]);
  expect(() => readBeat(text('A'))).toThrow('X, Verse, Bass: 2 bars instead of 4');
  expect(() => readBeat(text('B*2'))).toThrow('there is no B*2');
  expect(() => readBeat(text('A/3 -3'))).toThrow('there is no A/3');
  expect(() => readBeat({ ...text('A*2'), form: [['Verse', 4, { Base: 'A*2' }]] })).toThrow('there is no track Base');
});

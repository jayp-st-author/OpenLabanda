import { describe, expect, test } from 'vitest';
import type { Note } from '../src/model/types.ts';
import { loopTo, newMidiRegion } from '../src/model/ops.ts';
import {
  clearRow, clipFromPattern, fillRow, freeBar, keepSlot, patternNotes, patternSlots, readRow, readSwing, rebase, setPatternLength, setStep,
  setSwing, snapToSteps, stepAt, stepCount, stepGrid, stepStart,
} from '../src/ui/dock/patterns.ts';
import { evenSlices, findHits } from '../src/ui/dock/sound.ts';

const hit = (start: number, pitch = 36, velocity = 0.8): Note => ({ start, pitch, duration: 0.1, velocity });

describe('step grid', () => {
  // 120 bpm: a beat is 0.5 s.
  test.each([
    ['4/4', 2, '16', 16], ['6/8', 1.5, '16', 12], ['7/8', 1.75, '16', 14], ['5/4', 2.5, '32', 40],
    ['4/4', 2, '16T', 24], ['7/16', 0.875, '16', 7], ['7/16', 0.875, '16T', 11],
  ] as const)('%s with bars of %f s has the right %s steps', (_, bar, kind, perBar) => {
    const g = stepGrid(0, 2, bar, 120, kind);
    expect(g.perBar).toBe(perBar);
    expect(stepStart(g, perBar)).toBeCloseTo(bar);
    for (let s = 0; s < stepCount(g); s++) {
      expect(stepAt(g, stepStart(g, s))).toBe(s);
      const notes = setStep(g, [], 36, s, 0.5);
      expect([...readRow(g, notes, 36).on.keys()]).toEqual([s]);
      expect(setStep(g, notes, 36, s, null)).toEqual([]);
    }
  });

  test('notes off the grid stay visible and unchanged while painting', () => {
    const g = stepGrid(0, 1, 2, 120, '16');
    const loose = hit(0.29);
    const flam = hit(0.02);
    let notes: Note[] = [flam, loose, hit(0.5)];
    expect(readRow(g, notes, 36).off).toEqual([flam, loose]);
    for (let s = 0; s < 16; s++) notes = setStep(g, notes, 36, s, 0.6);
    expect(notes).toContain(loose);
    expect(notes).toContain(flam);
    expect(notes).toHaveLength(18);
    for (let s = 0; s < 16; s++) notes = setStep(g, notes, 36, s, null);
    expect(notes).toEqual([flam, loose]);
    expect(readRow(g, snapToSteps(g, notes), 36).on.has(2)).toBe(true);
  });

  test('changing a velocity keeps the length of the note', () => {
    const g = stepGrid(0, 1, 2, 120, '16');
    expect(setStep(g, [hit(0)], 36, 0, 1)[0]).toEqual({ ...hit(0), velocity: 1 });
  });

  test('swing is read back from the notes and moves only notes on steps', () => {
    const g = stepGrid(0, 1, 2, 120, '16');
    const loose = hit(0.29);
    const straight = [...fillRow(g, [], 42, 1), loose];
    expect(readSwing(g, straight)).toBe(0);
    const swung = setSwing(g, straight, 0.6);
    expect(swung).toContain(loose);
    expect(readSwing(g, swung)).toBeCloseTo(0.6);
    const g6 = { ...g, swing: 0.6 };
    expect(readRow(g6, swung, 42).on.size).toBe(16);
    expect(setSwing(g6, swung, 0).map((n) => n.start)).toEqual(straight.toSorted((a, b) => a.start - b.start).map((n) => expect.closeTo(n.start)));
    expect(readSwing(g, [hit(0)])).toBeNull();
  });

  test('clear and fill touch one row inside the pattern', () => {
    const g = stepGrid(0, 1, 2, 120, '16');
    const later = hit(3);
    const other = hit(0, 38);
    const notes = fillRow(g, [other, later], 36, 4);
    expect([...readRow(g, notes, 36).on.keys()]).toEqual([0, 4, 8, 12]);
    expect(clearRow(g, notes, 36)).toEqual([other, later]);
  });
});

describe('patterns as clips', () => {
  const beat = (start: number, notes = [hit(0)]) => newMidiRegion(start, 2, notes);

  test('slots are the distinct patterns in the order they are heard', () => {
    const slots = patternSlots([beat(4, [hit(1)]), beat(0), beat(2), beat(6, [hit(1.0001)])]);
    expect(slots.map((s) => [s.name, s.clips.length])).toEqual([['A', 2], ['B', 2]]);
  });

  test('a pattern pasted into another slot stays there, wherever it is heard', () => {
    const inSlot = (start: number, slot: string, notes?: ReturnType<typeof hit>[]) => ({ ...beat(start, notes), slot });
    const slots = patternSlots([beat(4), inSlot(0, 'B'), inSlot(2, 'D', []), inSlot(6, 'E', []), beat(8), beat(10, [hit(1)])]);
    expect(slots.map((s) => s.name + s.clips.length).sort()).toEqual(['A2', 'B1', 'C1', 'D1', 'E1']);
    expect(patternSlots(Array.from({ length: 10 }, (_, i) => beat(i * 2, [hit(i / 10)]))).map((s) => s.name).join('')).toBe('ABCDEFGH910');
  });

  test('changing a pattern keeps its slot, and its clips can have any name', () => {
    const [verse, chorus, again] = [{ ...beat(0), name: 'Verse' }, { ...beat(2, [hit(1)]), name: 'Chorus' }, { ...beat(4, [hit(1)]), name: 'Last' }];
    const all = [verse, chorus, again];
    const paste = (ids: string[]) => {
      const run = keepSlot(all, new Set(ids), (r) => ({ ...r, notes: verse.notes }));
      return patternSlots(all.map((r) => (ids.includes(r.id) ? run(r) : r))).map((s) => s.name + s.clips.map((c) => c.name)).sort();
    };
    expect(paste([chorus.id, again.id])).toEqual(['AVerse', 'BChorus,Last']);
    // The other clip of the slot isn't linked and stays as it was, so this one leaves it.
    expect(paste([again.id])).toEqual(['AVerse,Last', 'BChorus']);
    expect(keepSlot(all, new Set([verse.id]), (r) => ({ ...r, notes: [...r.notes] }))(verse)).toBe(verse);
  });

  test('where the content starts does not change the pattern', () => {
    const shifted = { ...beat(8, [hit(1)]), offset: 1 };
    expect(patternSlots([beat(0), shifted])).toHaveLength(1);
    const silent = { ...beat(0, [hit(0)]), offset: -0.5 };
    expect(patternNotes(rebase(silent))).toEqual(patternNotes(silent));
    expect(rebase(silent).offset).toBe(0);
  });

  test('length: long clips repeat, short ones grow', () => {
    expect(setPatternLength(beat(0), 4)).toMatchObject({ duration: 4, loopLength: 0 });
    const long = loopTo(beat(0), 8);
    expect(setPatternLength(long as ReturnType<typeof beat>, 4)).toMatchObject({ duration: 8, loopLength: 4 });
  });

  test('placing finds the next bar with room', () => {
    const regions = [beat(0), beat(2), beat(6)];
    expect(freeBar(regions, 0, 2, 2)).toBe(4);
    expect(freeBar(regions, 0, 4, 2)).toBe(8);
    expect(freeBar(regions, 20.5, 2, 2)).toBe(20);
    expect(clipFromPattern(patternNotes(beat(0)), 2, 4, 'A')).toMatchObject({ start: 4, duration: 2, name: 'A' });
  });
});

describe('sound', () => {
  const rate = 44100;
  const hitsAt = [0, 0.4, 0.75, 1.3];
  const data = new Float32Array(rate * 2);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  hitsAt.forEach((t, k) => {
    for (let i = 0; i < 0.2 * rate; i++) data[Math.round(t * rate) + i]! += noise() * Math.exp(-i / 2000) * (0.9 - k * 0.15);
  });

  test('finds where hits begin, never late', () => {
    const found = findHits([data], rate);
    expect(found).toHaveLength(4);
    hitsAt.forEach((t, i) => {
      expect(found[i]!).toBeLessThanOrEqual(t + 0.001);
      expect(found[i]!).toBeGreaterThan(t - 0.006);
    });
    expect(findHits([data], rate, 0.5, 3)).toHaveLength(3);
    expect(findHits([new Float32Array(rate)], rate)).toEqual([0]);
  });

  test('even slices', () => expect(evenSlices(2, 4)).toEqual([0, 0.5, 1, 1.5]));
});

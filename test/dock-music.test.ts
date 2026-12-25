import { describe, expect, test } from 'vitest';
import type { Note } from '../src/model/types.ts';
import { newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import {
  arpeggiate, chordById, diatonicChords, keyName, keyOptions, keyScale, liveChord, noteLength, noteName, parseKey, scaleById, scaleName, stampChord, toScale,
} from '../src/ui/dock/music.ts';
import { drawVelocity, moveNotes, onSongGrid, putNotes, resizeNotes, stepPitch, toContent } from '../src/ui/dock/noteEdits.ts';

const note = (start: number, pitch = 60, duration = 0.5, velocity = 0.8): Note => ({ start, pitch, duration, velocity });

describe('music', () => {
  test('key labels use the usual spellings without changing or duplicating the stored key', () => {
    const names = 'C D♭ D E♭ E F F# G A♭ A B♭ B Cm C#m Dm E♭m Em Fm F#m Gm G#m Am B♭m Bm'.split(' ');
    for (const key of ['A#m', 'Bbm', 'B♭ minor', 'D#m', 'G♭', 'D♭']) {
      const choices = keyOptions(key);
      expect(choices.map((o) => o.label)).toEqual(names);
      expect(choices.find((o) => o.value === key)?.label).toBe(keyName(key));
    }
    expect(keyName('A#m')).toBe('B♭m');
    expect(keyName('B♭ minor')).toBe('B♭m');
    expect(keyName('C#')).toBe('D♭');
    expect(keyName('C#m')).toBe('C#m');
    expect(diatonicChords(10, scaleById('minor')).map((c) => c.name)).toEqual(['B♭m', 'Cdim', 'D♭', 'E♭m', 'Fm', 'G♭', 'A♭']);
  });

  test('names and keys', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(21)).toBe('A0');
    expect(parseKey('F#m')).toEqual({ tonic: 6, scale: 'minor' });
    expect(parseKey('Bb')).toEqual({ tonic: 10, scale: 'major' });
    expect(parseKey('Cb major')).toEqual({ tonic: 11, scale: 'major' });
    expect(parseKey('A minor')).toEqual({ tonic: 9, scale: 'minor' });
    expect(parseKey('Cmaj')).toEqual({ tonic: 0, scale: 'major' });
    expect(parseKey(null)).toBeNull();
    expect(parseKey('?')).toBeNull();
  });

  test('scales', () => {
    expect(toScale(61, 0, scaleById('major'))).toBe(60);
    expect(toScale(66, 0, scaleById('minor-pentatonic'))).toBe(65);
    expect(toScale(64, 0, [0])).toBe(60);
    expect(scaleName([0, 2, 3, 5, 7, 8, 10])).toBe('minor');
    expect(scaleName([0, 1])).toBeNull();
  });

  test('chords', () => {
    expect(diatonicChords(0, scaleById('major')).map((c) => c.name)).toEqual(['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim']);
    expect(diatonicChords(9, scaleById('minor')).map((c) => c.name)).toEqual(['Am', 'Bdim', 'C', 'Dm', 'Em', 'F', 'G']);
    expect(diatonicChords(9, scaleById('harmonic-minor')).map((c) => c.name)).toEqual(['Am', 'Bdim', 'Caug', 'Dm', 'E', 'F', 'G#dim']);
    expect(diatonicChords(0, scaleById('blues'))).toEqual([]);
    expect(stampChord([note(0)], chordById('m7')).map((n) => n.pitch)).toEqual([60, 63, 67, 70]);
    expect(stampChord([note(0, 60), note(0, 64)], chordById('maj')).map((n) => n.pitch)).toEqual([60, 64, 67, 68, 71]);
    expect(stampChord([note(0, 125)], chordById('maj')).map((n) => n.pitch)).toEqual([125]);
  });

  test('one key plays the chord on its step of the song\'s key, as rich as asked', () => {
    const inKey = (key: string, pitch: number, size: Parameters<typeof liveChord>[2] = 'triad') => liveChord(pitch, 'key', size, keyScale(key));
    expect([60, 62, 64, 65, 67, 69, 71].map((p) => inKey('C', p).map((n) => n - p).join())).toEqual(['0,4,7', '0,3,7', '0,3,7', '0,4,7', '0,4,7', '0,3,7', '0,3,6']);
    expect(inKey('Am', 69)).toEqual([69, 72, 76]);
    expect(inKey('Am', 71, '7')).toEqual([71, 74, 77, 81]);
    expect(inKey('F#m', 66, '9')).toEqual([66, 69, 73, 76, 80]);
    // Outside the key, the nearest step answers.
    expect(inKey('C', 61)).toEqual([60, 64, 67]);
    expect(liveChord(61, 'key', '9', null)).toEqual([61]);
    const kinds = (['maj', 'min', 'sus4', 'dim', 'power'] as const).map((c) => (['triad', '7', '9'] as const).map((size) => liveChord(60, c, size, null).map((n) => n - 60).join()));
    expect(kinds).toEqual([
      ['0,4,7', '0,4,7,11', '0,4,7,11,14'], ['0,3,7', '0,3,7,10', '0,3,7,10,14'], ['0,5,7', '0,5,7,10', '0,5,7,10,14'],
      ['0,3,6', '0,3,6,9', '0,3,6,9,14'], ['0,7', '0,7,10', '0,7,10,14'],
    ]);
    expect(liveChord(125, 'maj', 'triad', null)).toEqual([125]);
  });

  test('arpeggios', () => {
    const chord = [note(1, 60, 1), note(1.01, 64, 1), note(1, 67, 0.99)];
    const play = (pattern: Parameters<typeof arpeggiate>[1]['pattern'], swing = 0) => (
      arpeggiate(chord, { pattern, rate: 0.125, length: 0.5, swing }, () => 0.5)
    );
    expect(play('up').map((n) => n.pitch)).toEqual([60, 64, 67, 60, 64, 67, 60, 64, 67]);
    expect(play('down').slice(0, 4).map((n) => n.pitch)).toEqual([67, 64, 60, 67]);
    expect(play('up-down').slice(0, 6).map((n) => n.pitch)).toEqual([60, 64, 67, 64, 60, 64]);
    expect(play('down-up').slice(0, 6).map((n) => n.pitch)).toEqual([67, 64, 60, 64, 67, 64]);
    expect(play('random').every((n) => n.pitch === 64)).toBe(true);
    expect(play('up')[1]!.start).toBeCloseTo(1.125);
    expect(play('up', 1)[1]!.start).toBeCloseTo(1 + 0.125 * (4 / 3));
    expect(play('up')[0]!.duration).toBeCloseTo(0.0625);
    // One note repeats rather than vanishing.
    expect(arpeggiate([note(0, 60, 0.5)], { pattern: 'up-down', rate: 0.25, length: 1, swing: 0 })).toHaveLength(2);
  });

  test('note lengths', () => {
    expect(noteLength('1/16', 120)).toBeCloseTo(0.125);
    expect(noteLength('1/8T', 120)).toBeCloseTo(1 / 6);
    expect(noteLength('off', 120)).toBe(0);
  });
});

describe('editing notes', () => {
  const a = note(0.5, 60);
  const b = note(1, 64);
  const c = note(2, 67);
  const all = [a, b, c];

  test('moving keeps the group together and leaves others untouched', () => {
    const { notes, chosen } = moveNotes(all, new Set([a, b]), -2, 100);
    expect(notes).toContain(c);
    expect([...chosen].map((n) => [n.start, n.pitch])).toEqual([[0, 123], [0.5, 127]]);
  });

  test('scale lock', () => {
    const lock = { tonic: 0, steps: scaleById('major') };
    expect([...moveNotes([a], new Set([a]), 0, 1, lock).chosen][0]!.pitch).toBe(60);
    expect([...stepPitch([a], new Set([a]), 1, lock).chosen][0]!.pitch).toBe(62);
    expect([...stepPitch([a], new Set([a]), 1).chosen][0]!.pitch).toBe(61);
  });

  test('resizing', () => {
    const right = [...resizeNotes(all, new Set([a, b]), 'end', 0.25).chosen];
    expect(right.map((n) => n.duration)).toEqual([0.75, 0.75]);
    const left = [...resizeNotes(all, new Set([a]), 'start', 5).chosen][0]!;
    expect(left.start + left.duration).toBeCloseTo(1);
    expect(left.duration).toBeGreaterThan(0);
  });

  test('a drawn velocity line', () => {
    const drawn = drawVelocity(all, new Set(), { time: 2, velocity: 1 }, { time: 0.5, velocity: 0.4 }, 0.01).notes;
    expect(drawn.map((n) => n.velocity)).toEqual([0.4, expect.closeTo(0.6), 1]);
    const only = drawVelocity(all, new Set([b]), { time: 0, velocity: 0.2 }, { time: 3, velocity: 0.2 }, 0);
    expect(only.notes.map((n) => n.velocity)).toEqual([0.8, 0.2, 0.8]);
    expect(only.chosen.size).toBe(1);
  });

  test('a clip grows by whole bars but not over the next one', () => {
    const track = newTrack('instrument', 'Keys');
    const first = newMidiRegion(2, 2, []);
    const next = newMidiRegion(7, 2, []);
    const p = { ...newProject(), tracks: [{ ...track, regions: [first, next] }] };
    const grown = putNotes(p, first, [note(2.1)], 2).tracks[0]!.regions[0]!;
    expect(grown.duration).toBe(4);
    expect(putNotes(p, first, [note(4.6)], 2).tracks[0]!.regions[0]!.duration).toBe(5);
    expect(putNotes(p, first, [note(1)], 2).tracks[0]!.regions[0]!.duration).toBe(2);
  });

  test('a trimmed clip keeps its length until a note that is new or moved needs more', () => {
    const heard = note(0.5);
    const cut = [note(3), note(6)];
    const clip = newMidiRegion(0, 2, [heard, ...cut]);
    const p = { ...newProject(), tracks: [{ ...newTrack('instrument', 'Keys'), regions: [clip] }] };
    const after = (notes: Note[]) => putNotes(p, clip, notes, 2).tracks[0]!.regions[0]!.duration;
    expect(after([{ ...heard, velocity: 0.2 }, ...cut])).toBe(2);
    expect(after([{ ...heard, start: 1 }, ...cut.map((n) => ({ ...n, pitch: 70, start: n.start + 1e-12 }))])).toBe(2);
    expect(after([heard])).toBe(2);
    expect(after([{ ...heard, duration: 2 }, ...cut])).toBe(4);
    expect(after([heard, ...cut, note(3)])).toBe(4);
  });

  test('song grid and loop folding', () => {
    const r = { ...newMidiRegion(1.1, 4, []), offset: 0.1, loopLength: 1 };
    const seen: number[] = [];
    const back = onSongGrid(r, [note(0.5)], (notes) => { seen.push(notes[0]!.start); return notes; });
    expect(seen[0]).toBeCloseTo(1.5);
    expect(back[0]!.start).toBeCloseTo(0.5);
    expect(toContent(r, 2.6)).toBeCloseTo(0.6);
  });
});

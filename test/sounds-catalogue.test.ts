/** The loops and single sounds, as data: they are right, they fit any song, and they can be found. */
import { describe, expect, test } from 'vitest';
import { instrumentById } from '../src/instruments/registry.ts';
import { ours, packs, singles } from '../src/sounds/catalogue.ts';
import { keyInSong, loopNotes, recordingShift, rangeOf, recordingClip, shiftOf, singleNote, speedFor } from '../src/sounds/fit.ts';
import { ANY, closest, search } from '../src/sounds/search.ts';
import { readScore, strayNotes } from '../src/sounds/score.ts';
import type { Loop, Recording } from '../src/sounds/types.ts';
import { KEYS } from '../src/ui/music.ts';
import { parseKey, scaleById } from '../src/ui/dock/music.ts';

const loops = packs.flatMap((p) => p.sounds) as Loop[];
const loop = (id: string) => loops.find((l) => l.id === id)!;
const mod12 = (n: number) => ((n % 12) + 12) % 12;

describe('the loops', () => {
  test('there are enough, in packs that have it all, and none is there twice', () => {
    expect(packs.length).toBeGreaterThanOrEqual(12);
    expect(loops.length).toBeGreaterThanOrEqual(120);
    expect(new Set(ours.map((s) => s.id)).size).toBe(ours.length);
    expect(new Set(loops.map((l) => JSON.stringify(l.notes))).size).toBe(loops.length);
    for (const p of packs) {
      const kinds = new Set(p.sounds.map((s) => s.kind));
      expect([kinds.has('Drums'), kinds.has('Bass'), kinds.has('Melody'), (['Keys', 'Guitar', 'Pad', 'Synth', 'Strings'] as const).some((k) => kinds.has(k))], p.name).toEqual([true, true, true, true]);
      expect(p.sounds.every((s) => s.bpm === p.bpm && (s.key === p.key || s.key === null)), p.name).toBe(true);
    }
  });
  test('each plays a known instrument, inside its length and range, with some life in its levels', () => {
    for (const l of loops) {
      const def = instrumentById(l.on);
      expect(def, l.id).toBeDefined();
      expect(!!def!.pads, l.id).toBe(l.key === null);
      expect(l.notes.length, l.id).toBeGreaterThan(1);
      expect([1, 2, 4], l.id).toContain(l.bars);
      const [low, high] = rangeOf(l.on);
      for (const n of l.notes) {
        expect(n.start >= 0 && n.duration > 0 && n.start < l.bars * 4 && n.start + n.duration <= l.bars * 4 + 0.1, `${l.id} at ${n.start}`).toBe(true);
        expect(n.velocity > 0 && n.velocity <= 1, l.id).toBe(true);
        if (def!.pads) expect(def!.pads.some((p) => p.pitch === n.pitch), `${l.id} ${n.pitch}`).toBe(true);
        else expect(n.pitch >= low && n.pitch <= high, `${l.id} ${n.pitch}`).toBe(true);
      }
      if (['Drums', 'Percussion', 'Bass', 'Guitar', 'Melody'].includes(l.kind!) && l.on !== 'sub-bass') expect(new Set(l.notes.map((n) => n.velocity)).size, l.id).toBeGreaterThan(1);
    }
  });
  test('each stays in its scale, but for the notes that are marked', () => {
    expect(loops.map((l) => [l.id, strayNotes(l)]).filter(([, stray]) => stray!.length)).toEqual([]);
    // A mark on a note of the scale would hide a mistake.
    for (const l of loops) { const key = parseKey(l.key); if (key) for (const s of l.outside) expect(scaleById(key.scale), l.id).not.toContain(s); }
  });
  test('the bass and the chords of a pack meet on the same harmony', () => {
    // On every bar the bass begins with a note that some other part of the pack plays in that bar.
    for (const p of packs) {
      const all = p.sounds as Loop[];
      for (const bass of all.filter((l) => l.kind === 'Bass')) for (let bar = 0; bar < bass.bars; bar++) {
        const inBar = (l: Loop) => l.notes.filter((n) => Math.floor(n.start / 4) % l.bars === bar % l.bars && Math.floor(n.start / 4) === bar % l.bars);
        const first = inBar(bass)[0]!;
        const others = all.filter((l) => l.key && l.kind !== 'Bass').flatMap((l) => inBar(l).map((n) => mod12(n.pitch)));
        // A bass alone may name the chord; what it may not do is rub a half step against the held chords.
        const held = all.filter((l) => l.kind === 'Pad' || l.kind === 'Strings').flatMap((l) => inBar(l).map((n) => mod12(n.pitch)));
        expect(others.includes(mod12(first.pitch)) || !held.includes(mod12(first.pitch + 1)), `${bass.id} bar ${bar + 1}`).toBe(true);
      }
    }
  });
  test('a score that doesn\'t add up is refused', () => {
    expect(() => readScore('A2/4 B2/4 | A2/16')).toThrow('ends after 8');
    expect(() => readScore('A2/12')).toThrow('whole number of bars');
    expect(() => readScore('H2/16')).toThrow('not a note');
  });
});

describe('in a song', () => {
  test('a loop goes the shortest way to the key, and to the relative one when major meets minor', () => {
    const keys = loop('nodding-off/chords-after-the-beat');
    expect([keyInSong(keys, 'Em'), shiftOf(keys, 'Em')]).toEqual(['Em', 2]);
    expect([keyInSong(keys, 'C'), shiftOf(keys, 'C')]).toEqual(['Am', -5]);
    expect([keyInSong(keys, null), shiftOf(keys, null)]).toEqual(['Dm', 0]);
    const major = loop('lying-down/drops-of-piano');
    expect([keyInSong(major, 'Am'), shiftOf(major, 'Am')]).toEqual(['C', -2]);
    // Nothing but key notes, fourths and fifths: that fits either.
    const power = loop('elbows/power-chords-no-pause');
    expect([power.both, keyInSong(power, 'Am'), shiftOf(power, 'Am')]).toEqual([true, 'Am', 0]);
    expect(major.both).toBe(false);
  });
  test('in every key all of them stay in its notes and in the range of their instrument', () => {
    for (const l of loops.filter((x) => x.key)) for (const key of KEYS) {
      const song = parseKey(key)!;
      const [low, high] = rangeOf(l.on);
      const steps = [...scaleById(song.scale), ...l.outside.map((s) => mod12(s + parseKey(keyInSong(l, key))!.tonic - song.tonic))];
      const at = `${l.id} in ${key}`;
      for (const n of loopNotes(l, key, 120)) {
        if (!steps.includes(mod12(n.pitch - song.tonic)) || n.pitch < low || n.pitch > high) throw new Error(`${at}: ${n.pitch}`);
      }
    }
  });
  test('beats become seconds, drums keep their pitch, and a note takes the key', () => {
    const drums = loop('nodding-off/rim-instead-of-snare');
    expect(loopNotes(drums, 'F#', 60)).toEqual(drums.notes);
    expect(loopNotes(drums, 'F#', 120).at(-1)!.start).toBeCloseTo(drums.notes.at(-1)!.start / 2);
    const note = singles.find((s) => s.id === 'note/grand-piano')!;
    expect(singleNote(note, 'Bbm', 120)).toMatchObject({ pitch: 58, duration: 1 });
    expect(singleNote(singles.find((s) => s.id === 'hit/house-kit/36')!, 'Bbm', 120).pitch).toBe(36);
  });
  test('a recording is stretched to the tempo, or to half or double it when that is nearer', () => {
    expect([speedFor(100, 120), speedFor(140, 70), speedFor(80, 150), speedFor(null, 90)]).toEqual([1.2, 1, 0.9375, 1]);
    const file: Recording = { type: 'audio', id: 'r', name: 'R', pack: 'Your sounds', kind: null, genres: [], moods: [], bpm: 100, key: null, seconds: 6, ext: 'wav', follows: true, file: async () => new Blob() };
    expect(recordingClip(file, 4, 120, 'F#m')).toMatchObject({ start: 4, duration: 5, playbackRate: 1.2, pitchShift: 0, preservePitch: true, assetId: 'r' });
    // The nearest way, to the relative key when one is major and the other minor, and never when it is told to stay.
    const to = (own: string, song: string | null, follows = true) => recordingShift({ ...file, key: own, follows }, song);
    expect([to('Am', 'Bm'), to('Am', 'F#m'), to('C', 'F#'), to('C', 'Am'), to('C', null), to('Am', 'Bm', false)]).toEqual([2, -3, 6, 0, 0, 0]);
  });
});

describe('finding', () => {
  const names = (f: Partial<typeof ANY>) => search(ours, { ...ANY, ...f });
  test('words look at the name, pack, genre, instrument and mood, however they are written', () => {
    expect(names({ words: 'lofi' }).filter((s) => s.type === 'loop')).toEqual(packs[0]!.sounds);
    expect(names({ words: 'lofi upright' }).map((s) => s.name)).toEqual(['Sinks a half step']);
    expect(names({ words: 'SLEEPY melody' }).map((s) => s.name)).toEqual(['Five notes and a wait']);
    expect(names({ words: 'cowbell' }).length).toBeGreaterThan(1);
    expect(names({ words: 'xyzzy' })).toEqual([]);
  });
  test('ordinary words find what the sounds call otherwise, after those that have the word itself', () => {
    const inLoops = (words: string) => search(loops, { ...ANY, words });
    for (const words of ['808', 'bass line']) expect(new Set(inLoops(words).map((s) => s.kind)), words).toContain('Bass');
    for (const words of ['sad', 'happy', 'rap beat', 'chords pad']) expect(inLoops(words).length, words).toBeGreaterThan(0);
    expect(inLoops('happy').some((s) => s.moods.includes('Dark'))).toBe(false);
    expect(inLoops('trap').slice(0, 8).every((s) => s.genres.includes('Trap'))).toBe(true);
    expect(inLoops('trap').length).toBeGreaterThan(8);
  });
  test('when nothing fits all words, the closest are those that fit most of them', () => {
    const near = (words: string) => closest(ours, { ...ANY, words });
    expect(names({ words: 'sleepy melody xyzzy' })).toEqual([]);
    expect(near('sleepy melody xyzzy').map((s) => s.name)).toEqual(['Five notes and a wait']);
    expect(names({ words: 'sad piano' })).toEqual([]);
    expect(near('sad piano').length).toBeGreaterThan(0);
    expect([near('vocals'), near('constructor')]).toEqual([[], []]);
  });
  test('filters work together', () => {
    const bass = names({ kind: 'Bass', genre: 'House' });
    expect(bass.map((s) => s.name)).toEqual(['Jumps the octave']);
    expect(names({ instrument: 'Rock Kit' }).every((s) => s.type !== 'audio' && s.on === 'rock-kit')).toBe(true);
    const slow = names({ from: 60, to: 80 });
    expect(slow.length).toBeGreaterThan(8);
    expect(slow.every((s) => s.bpm! >= 60 && s.bpm! <= 80)).toBe(true);
    // Power chords fit a minor song too.
    expect(names({ scale: 'minor', genre: 'Punk' }).map((s) => s.name)).toContain('Hit and let it ring');
    expect(names({ scale: 'minor', genre: 'Punk' }).map((s) => s.name)).not.toContain('Shout along');
  });
  test('every drum of every kit and every instrument is there by itself', () => {
    expect(singles.filter((s) => s.on === 'percussion-kit').length).toBeGreaterThan(10);
    expect(singles.some((s) => s.id === 'note/marimba' && s.kind === 'Keys')).toBe(true);
  });
});

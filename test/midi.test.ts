import { describe, expect, test } from 'vitest';
import { readMidi, writeMidi } from '../src/midi/file.ts';
import { handleMessage, openComputerKeyboard, openMidiInput, type PlayHandlers } from '../src/midi/input.ts';

const u16 = (n: number) => [n >> 8, n & 255];
const file = (format: number, division: number, ...tracks: number[][]) => Uint8Array.from([
  0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, ...u16(format), ...u16(tracks.length), ...u16(division),
  ...tracks.flatMap((t) => [0x4d, 0x54, 0x72, 0x6b, 0, 0, ...u16(t.length), ...t]),
]);
const END = [0, 0xff, 0x2f, 0];
/** 100 ticks per beat at 120 bpm: 100 ticks = 0.5 s. */
const notesOf = (...events: number[]) => readMidi(file(0, 100, [...events, ...END])).tracks[0]!.notes;

describe('reading', () => {
  test('a one-tick drum hit keeps its duration even below a millisecond', () => {
    const midi = readMidi(file(0, 15360, [0, 0x99, 36, 100, 1, 0x89, 36, 0, ...END]));
    expect(midi.tracks[0]!.notes[0]!.duration).toBe(0.5 / 15360);
    expect(notesOf(0, 0x90, 60, 100, 0, 60, 0)[0]!.duration).toBe(0.001);
  });
  test('running status, and note-on with velocity 0 as note-off', () => {
    expect(notesOf(0, 0x90, 60, 127, 100, 60, 0, 0, 64, 127, 100, 64, 0)).toEqual([
      { start: 0, duration: 0.5, pitch: 60, velocity: 1 }, { start: 0.5, duration: 0.5, pitch: 64, velocity: 1 },
    ]);
  });
  test('tempo changes, also when they sit in another track', () => {
    const tempo = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 100, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, ...END]; // 120, then 60 bpm
    const s = readMidi(file(1, 100, tempo, [100, 0x92, 60, 100, 100, 0x82, 60, 0, ...END]));
    expect(s.bpm).toBe(120);
    expect(s.tracks).toHaveLength(1);
    expect(s.tracks[0]).toMatchObject({ channel: 2, notes: [{ start: 0.5, duration: 1 }] });
  });
  test('the sustain pedal holds notes until it lifts or the note is struck again', () => {
    const n = notesOf(0, 0xb0, 64, 127, 0, 0x90, 60, 100, 0, 62, 100, 50, 60, 0, 0, 62, 0, 50, 60, 100, 50, 60, 0, 50, 0xb0, 64, 0);
    expect(n.map((x) => [x.pitch, x.start, x.duration])).toEqual([[60, 0, 0.5], [62, 0, 1], [60, 0.5, 0.5]]);
  });
  test('overlapping notes of one pitch end in the order they began', () => {
    const n = notesOf(0, 0x90, 60, 100, 50, 60, 100, 50, 0x80, 60, 0, 100, 60, 0);
    expect(n.map((x) => [x.start, x.duration])).toEqual([[0, 0.5], [0.25, 0.75]]);
  });
  test('a missing note-off lasts to the end of the track', () => {
    expect(readMidi(file(0, 100, [0, 0x90, 60, 100, 0x81, 0x48, 0xff, 0x2f, 0])).tracks[0]!.notes[0]!.duration).toBe(1);
  });
  test('SMPTE time, separate channels, and format 2 tracks with their own tempo', () => {
    // 25 frames of 40 ticks: 1000 ticks per second, whatever the tempo says.
    const s = readMidi(file(0, (0xe7 << 8) | 40, [0, 0xff, 0x51, 3, 1, 0, 0, 100, 0x90, 60, 100, 0, 0x99, 36, 100, 100, 0x80, 60, 0, 0, 0x89, 36, 0, ...END]));
    expect(s.tracks.map((t) => [t.channel, t.notes[0]!.start, t.notes[0]!.duration])).toEqual([[0, 0.1, 0.1], [9, 0.1, 0.1]]);
    const note = [0, 0x90, 60, 100, 100, 0x80, 60, 0, ...END];
    const two = readMidi(file(2, 100, [0, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, ...note], note));
    expect(two.tracks.map((t) => t.notes[0]!.duration)).toEqual([1, 0.5]);
  });
  test('damaged files give a readable error, wherever they break off', () => {
    const good = writeMidi({ bpm: 120, timeSignature: [4, 4], tracks: [{ name: 'A', drums: false, notes: [{ start: 0, duration: 1, pitch: 60, velocity: 1 }] }] });
    for (let n = 0; n < good.length; n++) expect(() => readMidi(good.subarray(0, n)), `cut at ${n}`).toThrow(/MIDI file/);
    expect(() => readMidi(file(0, 0, END))).toThrow(/damaged/);
    expect(() => readMidi(file(0, 100, [0, 60, 100]))).toThrow(/damaged/);
    expect(() => readMidi(file(0, 100, [0xff, 0xff, 0xff, 0xff, 0xff]))).toThrow(/damaged/);
    // Random damage: an answer or a readable error, never a hang or a crash of another kind.
    let seed = 1;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
    for (let i = 0; i < 3000; i++) {
      const bad = good.slice();
      for (let k = 0; k < 3; k++) bad[rnd(bad.length)] = rnd(256);
      try { readMidi(bad); } catch (e) { expect((e as Error).message).toMatch(/MIDI file/); }
    }
  });
});

test('writing and reading back keeps everything to within a millisecond', () => {
  const notes = (seed: number) => Array.from({ length: 400 }, (_, i) => ({
    start: i * 0.731 + (seed % 7) * 0.013, duration: 0.05 + ((i * seed) % 11) * 0.06, pitch: 30 + ((i * seed) % 60), velocity: (1 + ((i * 37) % 127)) / 127,
  }));
  const song = { bpm: 137.5, timeSignature: [6, 8] as [number, number], tracks: [
    { name: 'Päd 🎹', drums: false, notes: notes(13) }, { name: 'Beat', drums: true, notes: notes(29) }, { name: 'Bass', drums: false, notes: notes(31) },
  ] };
  const back = readMidi(writeMidi(song));
  expect(back.bpm).toBeCloseTo(137.5, 2);
  expect(back.timeSignature).toEqual([6, 8]);
  expect(back.tracks.map((t) => [t.name, t.channel])).toEqual([['Päd 🎹', 0], ['Beat', 9], ['Bass', 1]]);
  back.tracks.forEach((t, k) => {
    expect(t.notes).toHaveLength(400);
    const worst = t.notes.reduce((a, n, i) => {
      const o = song.tracks[k]!.notes[i]!;
      expect(n.pitch).toBe(o.pitch);
      expect(n.velocity).toBeCloseTo(o.velocity, 5);
      return Math.max(a, Math.abs(n.start - o.start), Math.abs(n.start + n.duration - o.start - o.duration));
    }, 0);
    expect(worst).toBeLessThan(0.001);
  });
});

test('notes of one pitch inside each other end where the next begins, and come back that way', () => {
  const note = (start: number, duration: number, pitch = 60) => ({ start, duration, pitch, velocity: 1 });
  const back = (...notes: ReturnType<typeof note>[]) => readMidi(writeMidi({ bpm: 120, timeSignature: [4, 4], tracks: [{ name: '', drums: false, notes }] })).tracks[0]!.notes
    .map((n) => [n.pitch, n.start, Math.round(n.duration * 100) / 100]);
  expect(back(note(0, 4), note(1, 1), note(0, 4, 64))).toEqual([[60, 0, 1], [64, 0, 4], [60, 1, 1]]);
  // Struck at once: both stay, and the longer one is heard in full.
  expect(back(note(0, 2), note(0, 1))).toEqual([[60, 0, 0], [60, 0, 2]]);
});

describe('live input', () => {
  const recorder = () => {
    const log: unknown[][] = [];
    const on: PlayHandlers = {
      noteOn: (p, v) => log.push(['on', p, v]), noteOff: (p) => log.push(['off', p]), sustain: (d) => log.push(['pedal', d]),
      bend: (x) => log.push(['bend', x]), control: (c, v) => log.push(['cc', c, v]),
    };
    return { log, on };
  };

  test('MIDI messages', () => {
    const { log, on } = recorder();
    for (const m of [[0x90, 60, 127], [0x90, 60, 0], [0x83, 61, 5], [0xb0, 64, 127], [0xb0, 64, 0], [0xb0, 1, 127], [0xe0, 0, 64], [0xe0, 127, 127], [0xe0, 0, 0], [0xf8]]) handleMessage(m, on);
    expect(log).toEqual([['on', 60, 1], ['off', 60], ['off', 61], ['pedal', true], ['pedal', false], ['cc', 1, 1], ['bend', 0], ['bend', 1], ['bend', -1]]);
  });

  test('unplugging a MIDI keyboard lets go of its notes, pedal and pitch wheel', async () => {
    const input = { id: 'k', name: 'Keys', state: 'connected', onmidimessage: null as ((e: { data: Uint8Array }) => void) | null };
    const access = { inputs: new Map([['k', input]]), onstatechange: null as (() => void) | null };
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access, configurable: true });
    const { log, on } = recorder(), seen: number[] = [];
    const midi = await openMidiInput(() => on, (d) => seen.push(d.length));
    expect(midi.devices()).toEqual([{ id: 'k', name: 'Keys' }]);
    input.onmidimessage!({ data: Uint8Array.of(0x90, 60, 127) });
    input.state = 'disconnected';
    access.onstatechange!();
    expect(log).toEqual([['on', 60, 1], ['off', 60], ['pedal', false], ['bend', 0]]);
    let from = '';
    on.control = (_, __, ___, device) => { from = device; };
    input.onmidimessage!({ data: Uint8Array.of(0xb0, 1, 5) });
    expect(from).toBe('Keys');
    expect(seen).toEqual([1, 0]);
    midi.close();
  });

  test('the computer keyboard plays, shifts octave and velocity, and stays out of the way of typing', () => {
    const { log, on } = recorder(), target = new EventTarget();
    const key = (type: string, code: string, extra: object = {}) => {
      const e = Object.assign(new Event(type), { code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
      if ('typing' in extra) Object.defineProperty(e, 'target', { value: { tagName: 'INPUT', type: 'text' } });
      target.dispatchEvent(e);
    };
    const close = openComputerKeyboard(on, undefined, target);
    key('keydown', 'KeyA'); key('keydown', 'KeyA', { repeat: true });
    key('keydown', 'KeyX'); key('keydown', 'KeyV'); key('keydown', 'KeyP');
    key('keyup', 'KeyA'); // started an octave lower
    key('keydown', 'KeyS', { ctrlKey: true }); key('keydown', 'KeyD', { typing: true });
    close();
    key('keydown', 'KeyA');
    expect(log).toEqual([['on', 60, 0.8], ['on', 87, 0.9], ['off', 60], ['off', 87]]);
  });

  test('letting go of Cmd lets go of every typed note, since macOS drops their key-ups', () => {
    const { log, on } = recorder(), target = new EventTarget();
    const key = (type: string, code: string, name: string, metaKey = false) => target.dispatchEvent(Object.assign(new Event(type), { code, key: name, metaKey }));
    const close = openComputerKeyboard(on, undefined, target);
    key('keydown', 'KeyA', 'a'); key('keydown', 'KeyD', 'd'); key('keydown', 'MetaLeft', 'Meta', true);
    key('keyup', 'MetaLeft', 'Meta');
    expect(log.slice(2)).toEqual([['off', 60], ['off', 64]]);
    key('keydown', 'KeyA', 'a');
    expect(log.at(-1)).toEqual(['on', 60, 0.8]);
    close();
  });
});

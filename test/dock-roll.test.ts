/** The piano roll's keys and buttons, working on the real store. */
import { beforeEach, expect, test, vi } from 'vitest';
import type { MidiRegion, Note } from '../src/model/types.ts';
import { newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

const at = vi.hoisted(() => ({ position: 0, heard: [] as number[] }));
vi.mock('../src/ui/session.ts', async () => {
  const { view, useView } = await vi.importActual<typeof import('../src/ui/view.ts')>('../src/ui/view.ts');
  return {
    view, useView, onFrame: () => () => {}, syncPlayer() {}, noteOn() {}, noteOff() {}, toast() {},
    player: { noteOn: (_: string, pitch: number) => at.heard.push(pitch), noteOff() {} },
    transport: { position: () => at.position, seek(t: number) { at.position = t; } },
    useTransportState: { getState: () => ({ playing: false }), subscribe() {} },
  };
});
vi.stubGlobal('window', globalThis);
const { rollKey, chosenIn, choose, insertChord, legatoNotes, stampFor, transposeNotes } = await import('../src/ui/dock/rollActions.ts');
const { useRoll } = await import('../src/ui/dock/rollState.ts');

const note = (start: number, pitch: number): Note => ({ start, pitch, duration: 0.25, velocity: 0.8 });
const track = newTrack('instrument', 'Keys');
let id = '';
const clip = () => useStudio.getState().project.tracks[0]!.regions[0] as MidiRegion;
const press = (key: string, more: object = {}) => rollKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...more } as KeyboardEvent, { trackId: track.id, clip: clip() });
const pitches = () => clip().notes.map((n) => n.pitch);

beforeEach(() => {
  const r = newMidiRegion(2, 2, [note(0, 60), note(0.52, 64)]);
  id = r.id;
  useStudio.getState().open({ ...newProject(), key: 'C', tracks: [{ ...track, regions: [r] }] });
  useRoll.setState({ chosen: new Set(), snap: '1/16', lock: false, chord: 'off', length: 0 });
  at.position = 0;
  at.heard = [];
});

test('arrows move and transpose the chosen notes, and each press can be undone', () => {
  press('.');
  expect(chosenIn(clip()).size).toBe(1);
  press('ArrowUp');
  press('ArrowUp', { shiftKey: true });
  expect(pitches()).toEqual([73, 64]);
  press('ArrowRight');
  expect(clip().notes[0]!.start).toBeCloseTo(0.125);
  press('ArrowRight', { shiftKey: true });
  expect(clip().notes[0]!.duration).toBeCloseTo(0.375);
  expect(at.heard).toContain(61);
  for (let i = 0; i < 4; i++) useStudio.getState().undo();
  expect(clip().notes).toEqual([note(0, 60), note(0.52, 64)]);
});

test('without a choice, commands change every note and Delete changes none', () => {
  press('q');
  expect(clip().notes.map((n) => n.start)).toEqual([0, expect.closeTo(0.5)]);
  press('ArrowDown');
  expect(pitches()).toEqual([59, 63]);
  expect(press('Delete')).toBe(true);
  expect(pitches()).toHaveLength(2);
  expect(clip().id).toBe(id);
});

test('copy, paste at the playhead, duplicate, cut', () => {
  press('a', { ctrlKey: true });
  press('c', { ctrlKey: true });
  at.position = 3;
  press('v', { ctrlKey: true });
  expect(clip().notes.map((n) => n.start)).toEqual([0, 0.52, 1, 1.52]);
  expect(chosenIn(clip()).size).toBe(2);
  press('x', { ctrlKey: true });
  expect(clip().notes).toHaveLength(2);
  press('a', { ctrlKey: true });
  press('d', { ctrlKey: true });
  // The phrase lasts 0.77 s, so its copy starts on the next free sixteenth.
  expect(clip().notes.map((n) => n.start)).toEqual([0, 0.52, expect.closeTo(0.875), expect.closeTo(1.395)]);
});

test('new notes bring the chosen chord, in key when asked', () => {
  useRoll.setState({ chord: 'key' });
  expect(stampFor(62)).toEqual([62, 65, 69]);
  expect(stampFor(71)).toEqual([71, 74, 77]);
  useRoll.setState({ chord: 'm7' });
  choose([]);
  at.position = 2.5;
  press('n');
  expect([...chosenIn(clip())].map((n) => [n.start, n.pitch])).toEqual([60, 63, 67, 70].map((p) => [0.5, p]));
});

test('named chords go in at the playhead, one after another', () => {
  const target = () => ({ trackId: track.id, clip: clip() });
  at.position = 2;
  insertChord(target(), 9, [0, 3, 7]);
  expect([...chosenIn(clip())].map((n) => [n.pitch, n.duration])).toEqual([[57, 2], [60, 2], [64, 2]]);
});

test('scale lock steps through the scale; keys for the studio pass through', () => {
  useRoll.setState({ lock: true });
  transposeNotes({ trackId: track.id, clip: clip() }, 1);
  expect(pitches()).toEqual([62, 65]);
  for (const key of [' ', 'r', 'ArrowUpx']) expect(press(key)).toBe(false);
  expect(press('z', { ctrlKey: true })).toBe(false);
  expect(press('ArrowUp', { ctrlKey: true })).toBe(false);
});

test('undo and redo leave all notes chosen or none, never some', () => {
  press('a', { ctrlKey: true });
  // The last note stays as it is, and so stays the same object.
  legatoNotes({ trackId: track.id, clip: clip() });
  expect(chosenIn(clip()).size).toBe(2);
  useStudio.getState().undo();
  expect(chosenIn(clip())).toEqual(new Set(clip().notes));
  useStudio.getState().redo();
  expect(chosenIn(clip()).size).toBe(2);
  // Somewhere else than before: quantizing moves only the second one.
  press('q');
  useStudio.getState().undo();
  expect(chosenIn(clip()).size).toBe(0);
});

/** The pitch editor in use, on a made-up singer and the real store. */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { attribute, closeAll, fire, press, refresh, settle, show, type Stand } from './dock-kit.ts';
import { diff, apply } from '../src/share/changes.ts';
import { newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { audio, player } from '../src/ui/session.ts';
import { AudioClip } from '../src/ui/dock/AudioClip.tsx';
import { blocksOf, joinBlocks, nearestPitch, songAt, soundAt } from '../src/ui/dock/audioEdits.ts';
import { usePitch } from '../src/ui/dock/PitchBlocks.tsx';
import { KEYS, RULER } from '../src/ui/dock/rollDraw.ts';
import { useRoll } from '../src/ui/dock/rollState.ts';
import { audio as buffer, SR } from './engine-kit.ts';
import { phrase, sing } from './pitch-kit.ts';

const studio = () => useStudio.getState();
const clip = () => studio().project.tracks[0]!.regions[0] as AudioRegion;
const edits = () => (clip().pitchEdits ?? []).map((e) => ({ ...e, start: +e.start.toFixed(1), end: +e.end.toFixed(1), shift: +e.shift.toFixed(2) }));
const heard = vi.spyOn(player, 'preview').mockImplementation(() => {});

beforeAll(() => {
  audio.put('voice', buffer(phrase(57)));
  // One voice, then three more join in.
  audio.put('chord', buffer([57, 61, 64, 68].map((pitch, i) => sing([{ for: 0.5, pitch: i ? 0 : pitch }, { for: 1.2, pitch }])).reduce((a, b) => a.map((v, i) => v + b[i]!))));
  audio.put('nothing', buffer(new Float32Array(SR)));
});
afterEach(() => { closeAll(); vi.unstubAllGlobals(); });
beforeEach(() => {
  heard.mockClear();
  usePitch.setState({ open: false, chosen: new Set(), slice: false, several: false, toKey: false });
});

/** Opens a clip of three notes, A3, B3 and C#4, meeting at 0.5 and 1.1 s. */
async function setup(change: Partial<AudioRegion> = {}, key: string | null = null, wait = /3 notes/) {
  studio().open({ ...newProject(), key, tracks: [{ ...newTrack('audio', 'Voice'), regions: [{ ...newAudioRegion('voice', 0, 1.6, 'Take'), ...change }] }] });
  const ui = show(() => AudioClip({ track: useStudio((s) => s.project.tracks[0])!, clip: useStudio((s) => s.project.tracks[0]!.regions[0]) as AudioRegion }), {});
  // The knob is called Pitch too.
  if (!usePitch.getState().open) fire(ui.all('[aria-pressed=false]')[0]!, 'onClick');
  await vi.waitFor(() => { refresh(); expect(ui.text()).toMatch(wait); });
  const canvas = () => ui.get(/^Sung notes of/);
  const scroller = ui.all('[className=dock-roll-scroll]')[0]!;
  // In a browser the next frame does this.
  Object.assign(scroller, { scrollLeft: 0, scrollTop: (127.5 - 60) * 14 - 80 });
  const at = (time: number, pitch: number, more = {}) => ({
    clientX: KEYS + time * useRoll.getState().pps - scroller.scrollLeft, clientY: RULER + (127.5 - pitch) * 14 - scroller.scrollTop, pointerType: 'mouse', ...more,
  });
  const drag = (time: number, from: number, to: number, more = {}) => {
    fire(canvas(), 'onPointerDown', at(time, from, more));
    fire(canvas(), 'onPointerMove', at(time, (from + to) / 2, more));
    fire(canvas(), 'onPointerMove', at(time, to, more));
    fire(canvas(), 'onPointerUp', at(time, to, more));
  };
  const click = (time: number, pitch: number, more = {}) => { fire(canvas(), 'onPointerDown', at(time, pitch, more)); fire(canvas(), 'onPointerUp', at(time, pitch, more)); };
  const button = (name: string) => fire(ui.get(name), 'onClick');
  const key_ = (k: string, more = {}) => press(canvas(), k, more);
  return { ui, canvas, scroller, at, drag, click, button, press: key_ };
}

test('dragging a note moves it to the note under the pointer, lets it be heard, and is one undo step', async () => {
  const { drag, ui } = await setup();
  expect(clip().pitchEdits).toBeUndefined();
  drag(0.8, 59, 62.2);
  expect(edits()).toEqual([{ start: 0.5, end: 1.1, shift: 3 }].map((e) => ({ ...e, shift: expect.closeTo(3, 1) })));
  expect(ui.text()).toMatch(/D4, moved up/);
  await vi.waitFor(() => expect(heard).toHaveBeenCalled());
  expect(studio().past).toHaveLength(1);
  studio().undo();
  expect(clip().pitchEdits).toBeUndefined();
});

test('a click only chooses, a drag with Shift or Alt goes by cents, and a drag back is no edit', async () => {
  const { drag, click, ui } = await setup();
  click(0.8, 59);
  expect(ui.text()).toMatch(/B3/);
  expect(studio().past).toHaveLength(0);
  drag(0.8, 59, 59.4, { altKey: true });
  drag(0.2, 57, 57.3, { shiftKey: true });
  // The first is still chosen, so it moved along.
  expect(edits().map((e) => e.shift)).toEqual([expect.closeTo(0.3, 1), expect.closeTo(0.7, 1)]);
  expect(studio().past).toHaveLength(2);
});

test('notes land in the key when asked, by drag, by key and all at once', async () => {
  const { drag, press, button, click } = await setup({}, 'C');
  button('Snap to key');
  drag(0.8, 59, 60.7);
  expect(edits()[0]!.shift).toBeCloseTo(1, 1);
  press('ArrowUp');
  expect(edits()[0]!.shift).toBeCloseTo(3, 1);
  press('Escape');
  button('Snap to nearest note');
  // C#4 isn't in C major; C and D are as near, and what was sung decides.
  expect(Math.abs(edits()[2]!.shift)).toBeCloseTo(1, 1);
  click(0.2, 57);
  press('ArrowDown');
  expect(edits()[0]!.shift).toBeCloseTo(-2, 1);
});

test('arrow keys move by a semitone, an octave or ten cents; Delete resets the note and keeps the clip', async () => {
  const { press } = await setup();
  press('ArrowRight');
  press('ArrowRight');
  press('ArrowUp');
  press('ArrowUp', { shiftKey: true });
  // An octave is as far as it goes.
  expect(edits()).toEqual([{ start: 0.5, end: 1.1, shift: 12 }]);
  press('ArrowDown', { altKey: true });
  expect(edits()[0]!.shift).toBe(11.9);
  expect(studio().past).toHaveLength(3);
  expect(press('Delete')).toEqual({ stopped: true, prevented: true });
  expect(clip().pitchEdits).toBeUndefined();
  press('Escape');
  expect(press('Backspace').stopped).toBe(true);
  expect(studio().past).toHaveLength(4);
  expect(press('z', { ctrlKey: true }).stopped).toBe(false);
});

test('slice by double-click, tool or key, move a half, join and reset', async () => {
  const { canvas, at, button, press, click, drag, ui } = await setup();
  fire(canvas(), 'onDoubleClick', at(0.8, 59));
  expect(edits()).toEqual([{ start: 0.5, end: 0.8, shift: 0 }, { start: 0.8, end: 1.1, shift: 0 }]);
  expect(ui.text()).toMatch(/4 notes|B3/);
  drag(0.95, 59, 61);
  // Half a note holds an uneven part of the vibrato, so its middle lies a little off.
  expect(edits()).toEqual([{ start: 0.5, end: 0.8, shift: 0 }, { start: 0.8, end: 1.1, shift: expect.closeTo(2, 0) }]);
  click(0.6, 59, { ctrlKey: true });
  button('Join');
  expect(edits()).toHaveLength(1);
  expect(edits()[0]).toMatchObject({ start: 0.5, end: 1.1 });
  button('Reset');
  expect(clip().pitchEdits).toBeUndefined();
  button('Slice notes where you click');
  click(0.25, 57);
  expect(edits().map((e) => e.start)).toEqual([0, 0.3]);
  // Too close to an edge does nothing.
  click(0.02, 57);
  expect(edits()).toHaveLength(2);
  press('Escape');
  button('Reset all');
  expect(clip().pitchEdits).toBeUndefined();
  for (let i = studio().past.length; i > 0; i--) studio().undo();
  expect(clip().pitchEdits).toBeUndefined();
});

test('box, Ctrl+A and tapping choose several; Steady is one step when let go', async () => {
  const { canvas, at, press, ui, click, button } = await setup();
  fire(canvas(), 'onPointerDown', at(0.05, 60));
  fire(canvas(), 'onPointerMove', at(0.9, 56));
  fire(canvas(), 'onPointerUp', at(0.9, 56));
  expect(ui.text()).toMatch(/2 notes chosen/);
  press('a', { ctrlKey: true });
  expect(ui.text()).toMatch(/3 notes chosen/);
  const slider: Stand = ui.all('input')[0]!;
  for (const value of ['0.2', '0.5', '0.8']) fire(slider, 'onChange', { target: { value } });
  expect(studio().past).toHaveLength(0);
  fire(slider, 'onPointerUp');
  expect(edits().map((e) => e.drift)).toEqual([0.8, 0.8, 0.8]);
  expect(studio().past).toHaveLength(1);
  expect(attribute(ui.all('input')[0]!, 'value')).toBe(0.8);
  press('Escape');
  button('Choose several notes');
  click(0.2, 57, { pointerType: 'touch' });
  click(0.8, 59, { pointerType: 'touch' });
  expect(ui.text()).toMatch(/2 notes chosen/);
  click(0.8, 59, { pointerType: 'touch' });
  expect(ui.text()).toMatch(/A3/);
});

test('a finger beside the notes moves the view, and near one takes hold of it', async () => {
  const { drag, scroller, canvas, at } = await setup();
  const before = scroller.scrollTop;
  fire(canvas(), 'onPointerDown', at(0.8, 63.5, { pointerType: 'touch' }));
  const to = { ...at(0.8, 63.5, { pointerType: 'touch' }) };
  fire(canvas(), 'onPointerMove', { ...to, clientY: to.clientY + 40 });
  fire(canvas(), 'onPointerUp', to);
  expect(scroller.scrollTop).toBe(before - 40);
  expect(studio().past).toHaveLength(0);
  scroller.scrollTop = before;
  drag(0.8, 60.2, 62.2, { pointerType: 'touch' });
  expect(edits()[0]!.shift).toBeCloseTo(2, 1);
});

/** Analysis that never ends, counting how often it was started and stopped. */
function endless() {
  const count = { started: 0, stopped: 0 };
  vi.stubGlobal('Worker', class { postMessage() { count.started++; } terminate() { count.stopped++; } });
  return count;
}
const change = (more: Partial<AudioRegion>) => {
  studio().edit('Change', (p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, ...more }) as AudioRegion) })) }));
  refresh();
};

test('finding the notes can be stopped and started again, and stops by itself when nobody needs it', async () => {
  for (const name of ['new', 'newer']) audio.put(name, buffer(phrase(57)));
  const count = endless();
  const { ui, button, press } = await setup({ assetId: 'new' }, null, /Finding the notes/);
  await vi.waitFor(() => expect(count.started).toBe(1));
  // A trim within the same seconds needs nothing new.
  change({ duration: 1.55 });
  await settle();
  expect(count).toEqual({ started: 1, stopped: 0 });
  button('Stop');
  await vi.waitFor(() => expect(count.stopped).toBe(1));
  expect(ui.text()).toMatch(/Stopped before/);
  expect(ui.find('Stop')).toBeUndefined();
  button('Find the notes');
  await vi.waitFor(() => expect(count.started).toBe(2));
  press('Escape');
  await vi.waitFor(() => expect(count.stopped).toBe(2));
  // Another clip starts on its own, and leaves no work behind for the one before.
  change({ id: 'other' });
  await vi.waitFor(() => expect(count.started).toBe(3));
  change({ id: 'third', assetId: 'newer' });
  await vi.waitFor(() => expect(count).toEqual({ started: 4, stopped: 3 }));
  closeAll();
  await vi.waitFor(() => expect(count.stopped).toBe(4));
  vi.unstubAllGlobals();
  await setup({ assetId: 'newer' });
});

test('another take shows nothing of the old one until its own notes are found, not even a drag that was going on', async () => {
  audio.put('take 2', buffer(phrase(60)));
  const { ui, canvas, at, drag } = await setup();
  fire(canvas(), 'onPointerDown', at(0.8, 59));
  fire(canvas(), 'onPointerMove', at(0.8, 61));
  endless();
  change({ assetId: 'take 2' });
  fire(canvas(), 'onPointerUp', at(0.8, 61));
  expect(ui.text()).toMatch(/Finding the notes/);
  drag(0.8, 59, 61);
  expect(clip().pitchEdits).toBeUndefined();
});

test('Shift with Left and Right, or the arrows alone while choosing several, add neighbours to join', async () => {
  const { ui, press, button } = await setup();
  press('ArrowRight');
  press('ArrowRight');
  press('ArrowRight', { shiftKey: true });
  expect(ui.text()).toMatch(/2 notes chosen/);
  press('ArrowLeft', { shiftKey: true });
  expect(ui.text()).toMatch(/3 notes chosen/);
  press('Escape');
  button('Choose several notes');
  press('ArrowRight');
  press('ArrowRight');
  expect(ui.text()).toMatch(/2 notes chosen/);
  button('Join');
  expect(edits()).toMatchObject([{ start: 0, end: 1.1 }]);
});

test('two fingers zoom around what is between them, and undo what the first one began', async () => {
  const { canvas, at, scroller, button } = await setup();
  const finger = (pointerId: number, clientX: number, clientY = 100) => ({ pointerId, clientX, clientY, pointerType: 'touch' });
  const before = useRoll.getState().pps;
  scroller.scrollLeft = 50;
  const time = (x: number) => (x - KEYS + scroller.scrollLeft) / useRoll.getState().pps;
  const middle = time(300);
  button('Slice notes where you click');
  // The first finger lands on a note, which must not be cut.
  fire(canvas(), 'onPointerDown', { ...finger(1, 250), clientY: at(0, 57).clientY });
  fire(canvas(), 'onPointerDown', { ...finger(2, 350), clientY: at(0, 57).clientY });
  fire(canvas(), 'onPointerMove', { ...finger(1, 200), clientY: at(0, 57).clientY });
  fire(canvas(), 'onPointerMove', { ...finger(2, 400), clientY: at(0, 57).clientY });
  expect(useRoll.getState().pps).toBeCloseTo(before * 2);
  expect(time(300)).toBeCloseTo(middle);
  fire(canvas(), 'onPointerUp', finger(1, 200));
  fire(canvas(), 'onPointerMove', finger(2, 500));
  fire(canvas(), 'onPointerUp', finger(2, 500));
  expect(useRoll.getState().pps).toBeCloseTo(before * 2);
  expect(studio().past).toHaveLength(0);
});

test('shows the pitch the clip plays: its own shift counts, and reverse turns the notes around', async () => {
  const { drag, click, ui } = await setup({ pitchShift: 2, reversed: true });
  click(0.8, 61);
  expect(ui.text()).toMatch(/C#4/);
  drag(1.4, 59, 60);
  expect(edits()).toEqual([{ start: 0, end: 0.5, shift: expect.closeTo(1, 0) }]);
  const r = { ...clip(), start: 3, offset: 0.2, playbackRate: 2 };
  expect(soundAt(r, songAt(r, 0.7, 1.6), 1.6)).toBeCloseTo(0.7);
  expect(soundAt({ ...r, reversed: false, loopLength: 0.4 }, 3.5, 1.6)).toBeCloseTo(0.4);
});

test('says so when it is no single voice, and when there is nothing', async () => {
  await setup({ assetId: 'chord', duration: 1.7 }, null, /more than one note at a time/);
  closeAll();
  const { press } = await setup({ assetId: 'nothing', duration: 1 }, null, /No notes were found/);
  press('ArrowUp');
  expect(studio().past).toHaveLength(0);
});

test('people on the same song get the edits, and a reset takes them away', () => {
  const song = { ...newProject(), tracks: [{ ...newTrack('audio', 'Voice'), regions: [newAudioRegion('voice', 0, 1.6, 'Take')] }] };
  const change = (more: object) => ({ ...song, tracks: song.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, ...more })) })) });
  const moved = change({ pitchEdits: [{ start: 0.5, end: 1.1, shift: 3 }] });
  expect(apply(song, JSON.parse(JSON.stringify(diff(song, moved))))).toEqual(moved);
  expect(apply(moved, JSON.parse(JSON.stringify(diff(moved, song))))).toEqual(song);
});

test('edits hide only the found notes they cover', () => {
  const sung = { hop: 0.01, pitch: new Float32Array(300).fill(60), notes: [{ start: 0, end: 1 }, { start: 1.5, end: 2 }], single: true };
  const spans = (edits: object[]) => blocksOf(sung, edits as never).map((b) => [b.start, b.end]);
  expect(spans([])).toEqual([[0, 1], [1.5, 2]]);
  expect(spans([{ start: 0.4, end: 0.6, shift: 1 }])).toEqual([[0, 0.4], [0.4, 0.6], [0.6, 1], [1.5, 2]]);
  expect(spans([{ start: 0.02, end: 1.7, shift: 1 }])).toEqual([[0.02, 1.7], [1.7, 2]]);
  expect(joinBlocks(blocksOf(sung), new Set([0, 1.5]))).toEqual([]);
  expect(nearestPitch(61.4, { tonic: 0, steps: [0, 2, 4, 5, 7, 9, 11] })).toBe(62);
  expect(nearestPitch(61.4, null)).toBe(61);
});

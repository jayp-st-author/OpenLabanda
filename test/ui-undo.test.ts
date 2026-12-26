/** Undo takes back what it says, one step at a time, and Delete deletes what is chosen now. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { findTrack, loopTo, mapRegions, newAudioRegion, setAutomation, updateTrack } from '../src/model/ops.ts';
import { apply, diff } from '../src/share/changes.ts';
import { MenuHost } from '../src/ui/controls.tsx';
import { none, studio, ui } from './ui-kit.ts';

const track = (i: number) => studio().project.tracks[i]!;
const toasts = () => ui.toast.useToasts.getState().toasts;
const choosePoint = () => {
  const { id } = track(0);
  ui.actions.edit('Add point', (p) => setAutomation(p, id, 'volume', [{ time: 1, value: 0.5 }]));
  studio().selectTrack(id);
  ui.points.choosePoints({ trackId: id, key: 'volume', times: new Set([1]) });
  return id;
};
const lane = () => track(0).automation.volume;

it('deletes the clip chosen with the keyboard, not a point chosen before', () => {
  choosePoint();
  ui.actions.stepClip(1);
  ui.actions.deleteSelection();
  expect([track(0).regions.map((r) => r.name), lane()?.length]).toEqual([['Two'], 1]);
});
it('forgets the chosen point when a song opens, also the same one again', async () => {
  choosePoint();
  await ui.song.openProject(studio().project, new Map());
  ui.actions.deleteSelection();
  expect(lane()).toHaveLength(1);
});
it('deletes the clip when the chosen point is already gone', () => {
  choosePoint();
  studio().undo();
  studio().edit('Rename song', (p) => ({ ...p, name: 'x' }));
  const steps = studio().past.length;
  ui.actions.deleteSelection();
  expect(studio().past).toHaveLength(steps);
});

it('offers to undo a deleted track only while that was the last step', () => {
  const { id } = track(1);
  ui.actions.deleteTrack(id);
  const [offer] = toasts();
  offer!.actions![0]!.run();
  expect(findTrack(studio().project, id)).toBeDefined();

  ui.actions.deleteTrack(id);
  const late = toasts().at(-1)!;
  ui.actions.edit('Rename song', (p) => ({ ...p, name: 'Kept' }));
  expect(toasts()).not.toContain(late);
  late.actions![0]!.run();
  expect(studio().project.name).toBe('Kept');
});

it('chooses the track below a deleted one, or the one above, and leaves another choice alone', () => {
  const [a, b, c] = studio().project.tracks.map((t) => t.id);
  const chosen = () => studio().selection.trackId;
  studio().selectTrack(b!);
  ui.actions.deleteTrack();
  expect(chosen()).toBe(c);
  ui.actions.deleteTrack();
  expect(chosen()).toBe(a);
  studio().undo();
  ui.actions.deleteTrack(c);
  expect(chosen()).toBe(a);
  ui.actions.deleteTrack();
  expect(chosen()).toBeNull();
});

it('undoes nudges of different clips one by one', () => {
  const [one, two] = track(0).regions.map((r) => r.id);
  const starts = () => track(0).regions.map((r) => r.start);
  studio().selectRegions([one!]);
  ui.actions.nudge(1);
  ui.actions.nudge(1);
  studio().selectRegions([two!]);
  ui.actions.nudge(1);
  expect(starts()).toEqual([1, 4.5]);
  studio().undo();
  expect(starts()).toEqual([1, 4]);
  studio().undo();
  expect(starts()).toEqual([0, 4]);
});

it('offers to rename and delete the marker at the playhead', () => {
  ui.actions.createMarker(4);
  const labels = () => ui.ruler.rulerMenu(undefined, 9).flatMap((i) => (i === 'line' ? [] : 'heading' in i ? [i.heading] : [i.label]));
  expect(labels()).not.toContain('Delete');
  ui.session.transport.seek(4);
  expect(labels()).toEqual(expect.arrayContaining(['At the playhead: Marker 1', 'Rename', 'Delete']));
  const remove = ui.ruler.rulerMenu(undefined, 9).find((i) => i !== 'line' && 'label' in i && i.label === 'Delete');
  (remove as { run(): void }).run();
  expect(studio().project.markers).toEqual([]);
});

it('opens the ruler menu at the playhead with Enter, for keyboards without a menu key', () => {
  ui.actions.createMarker(4);
  ui.session.transport.seek(4);
  let focusVisible = false;
  let handled = 0;
  const press = () => ui.ruler.rulerKey({
    key: 'Enter', preventDefault: () => { handled++; }, stopPropagation: () => {},
    currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 40, width: 800 }), matches: () => focusVisible },
  } as unknown as Parameters<typeof ui.ruler.rulerKey>[0]);
  const menu = () => renderToStaticMarkup(createElement(MenuHost));
  Object.assign(globalThis, { Element: class {}, document: { activeElement: null } });
  try {
    // After a click on the ruler, Enter still goes to the start.
    press();
    expect([handled, menu()]).toEqual([0, '']);
    focusVisible = true;
    press();
    expect(handled).toBe(1);
    expect(menu()).toContain('At the playhead: Marker 1');
    expect(menu()).toContain('Rename');
  } finally {
    Reflect.deleteProperty(globalThis, 'Element');
    Reflect.deleteProperty(globalThis, 'document');
  }
});

it('Escape in the middle of a drag leaves the song, undo and redo as they were', () => {
  for (let i = 0; i < 3; i++) { ui.actions.edit('Move', (p) => ({ ...p, notes: `${p.notes}${i}` })); }
  studio().undo();
  studio().undo();
  const { project, past, future } = studio();
  const drag = ui.gestures.editing('Move clip', (p, to) => ({ ...p, name: `at ${to.x}` }), { x: 0, y: 0 });
  drag.move({ x: 20, y: 0 }, none);
  drag.move({ x: 40, y: 0 }, none);
  expect([studio().project.name, studio().future]).toEqual(['at 40', []]);
  drag.cancel();
  expect(studio().project).toBe(project);
  expect([studio().past, studio().future]).toEqual([past, future]);
  // Somebody else's change in the middle of it gets into the redo steps as well.
  const next = ui.gestures.editing('Move clip', (p, to) => ({ ...p, name: `at ${to.x}` }), { x: 0, y: 0 });
  next.move({ x: 20, y: 0 }, none);
  studio().receive((p) => ({ ...p, key: 'Am' }));
  next.cancel();
  expect([studio().project.name, studio().future.map((s) => [s.label, s.project.key, s.project.notes])]).toEqual([project.name, [['Move', 'Am', '012'], ['Move', 'Am', '01']]]);
});

it('a new tempo leaves the playhead and what is seen on their bars, and so does undo', () => {
  const { useView, transport } = ui.session;
  transport.seek(16);
  useView.setState({ pps: 100, scrollX: 1400 });
  const seen = () => [transport.position() * studio().project.bpm / 240, useView.getState().scrollX / useView.getState().pps * studio().project.bpm / 240].map((x) => +x.toFixed(9));
  expect(seen()).toEqual([8, 7]);
  ui.actions.changeTempo(60);
  expect([transport.position(), ...seen()]).toEqual([32, 8, 7]);
  studio().undo();
  expect([transport.position(), ...seen()]).toEqual([16, 8, 7]);
  transport.seek(0);
});

it('offers once to stretch recordings to a new tempo, as part of the same step', () => {
  const start = studio().project;
  ui.actions.changeTempo(60);
  ui.actions.endGesture();
  const lengths = () => track(0).regions.map((r) => [r.start, r.duration]);
  expect(lengths()).toEqual([[0, 2], [8, 2]]);
  const [offer] = toasts();
  expect([offer!.text, offer!.actions![0]!.label]).toEqual(['Your recordings kept their speed.', 'Stretch them too']);
  offer!.actions![0]!.run();
  expect(lengths()).toEqual([[0, 4], [8, 4]]);
  expect([studio().past.length, ui.session.useView.getState().stretchWithTempo, toasts()]).toEqual([1, false, []]);
  studio().undo();
  expect(studio().project).toBe(start);
});

it('a slice inside a repeat makes two clips', () => {
  const [id] = track(0).regions.map((r) => r.id);
  ui.actions.edit('Loop', (p) => mapRegions(p, new Set([id!]), (r) => loopTo(r, 20)));
  ui.actions.splitAt(5, new Set([id!]));
  expect(track(0).regions.filter((r) => r.start < 20 && r.loopLength).map((r) => [r.start, r.duration, r.loopPhase])).toEqual([[0, 5, undefined], [5, 15, 1]]);
});

it('keys do nothing behind the screen that says what is being read', () => {
  const press = () => ui.shortcuts.handleKey(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Delete', code: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }) as unknown as KeyboardEvent);
  Object.assign(globalThis, { HTMLElement: class {} });
  try {
    studio().selectRegions([track(0).regions[0]!.id]);
    ui.song.useApp.setState({ busy: { text: 'Reading a.wav', fraction: 0 } });
    press();
    expect(track(0).regions).toHaveLength(2);
    ui.song.useApp.setState({ busy: null });
    press();
    expect(track(0).regions).toHaveLength(1);
  } finally { Reflect.deleteProperty(globalThis, 'HTMLElement'); ui.song.useApp.setState({ busy: null }); }
});

it('a drag leaves a clip at least a step of the grid long, or a sixteenth without one', () => {
  const [r] = track(0).regions;
  const after = (part: string, x: number, keys = none) => {
    const row = ui.layout.layoutRows(studio().project, 1, false, false).find((y) => y.type === 'track')!;
    const drag = ui.gestures.clipGesture({ region: track(0).regions[0]!, row, part } as never, { x: part === 'left' ? 0 : 200, y: 0 }, none, [row]);
    drag.move({ x, y: 0 }, keys);
    const { start, duration } = track(0).regions[0]!;
    drag.cancel();
    return [start, duration].map((n) => +n.toFixed(9));
  };
  const free = { ...none, ctrlKey: true };
  expect([after('left', 900), after('right', -900), after('loop', -900)]).toEqual([[1.5, 0.5], [0, 0.5], [0, 0.5]]);
  expect([after('left', 900, free), after('right', -900, free)]).toEqual([[1.875, 0.125], [0, 0.125]]);
  ui.session.useView.setState({ tool: 'stretch' });
  expect([after('left', 900), after('right', -900)]).toEqual([[1.5, 0.5], [0, 0.5]]);
  // One that is shorter already is neither cut further nor made longer.
  ui.session.useView.setState({ tool: 'select' });
  ui.actions.edit('Trim', (p) => mapRegions(p, new Set([r!.id]), (c) => ({ ...c, duration: 0.05 })));
  expect(after('right', -900)).toEqual([0, 0.05]);
});

it('stretching recordings to a new tempo leaves a track with its original render alone, for others too', () => {
  const { id } = track(1);
  // Its clips are recordings as well, and the render goes with every tempo.
  ui.actions.edit('Import', (p) => updateTrack(p, id, (t) => {
    const regions = [newAudioRegion('tone', 2, 2, 'Riff')];
    return { ...t, regions, playback: 'exact', exact: { assetId: 'tone', made: { bpm: p.bpm, regions } } };
  }));
  ui.actions.changeTempo(60);
  const before = studio().project;
  const left = track(1);
  expect(left.playback).toBe('exact');
  toasts()[0]!.actions![0]!.run();
  expect(track(0).regions[0]!.duration).toBe(4);
  expect(track(1)).toEqual(left);
  expect(apply(before, diff(before, studio().project)).tracks).toEqual(studio().project.tracks);
  const start = studio().past.at(-1)!.project;
  expect(apply(start, diff(start, studio().project)).tracks).toEqual(studio().project.tracks);
});

it('no key reaches a button under the screen that says what is being read, but its own Cancel works', () => {
  const send = (key: string, on: string, type = 'keydown', more = {}) => {
    const seen = { prevented: false, stopped: false };
    ui.shortcuts.coverKey({
      type, key, ctrlKey: false, metaKey: false, altKey: false, ...more, target: { closest: (s: string) => (s.includes(on) ? {} : null) },
      preventDefault() { seen.prevented = true; }, stopPropagation() { seen.stopped = true; },
    } as unknown as KeyboardEvent);
    return [seen.prevented, seen.stopped];
  };
  expect(send(' ', '.studio')).toEqual([false, false]);
  ui.song.useApp.setState({ busy: { text: 'Reading a.wav', fraction: 0 } });
  try {
    for (const key of [' ', 'Enter']) {
      expect(send(key, '.studio')).toEqual([true, true]);
      expect(send(key, '.studio', 'keydown', { ctrlKey: true })).toEqual([true, true]);
      expect(send(key, '.app-busy')).toEqual([false, false]);
    }
    // Firefox presses on letting go; a note that is held must still hear that.
    expect(send(' ', '.studio', 'keyup')).toEqual([true, false]);
    // On to Cancel, and loading the page again.
    expect([send('Tab', '.studio'), send('F5', '.studio')]).toEqual([[false, false], [false, true]]);
  } finally { ui.song.useApp.setState({ busy: null }); }
});

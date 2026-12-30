/** Escape during a drag, and closing one open thing at a time on a phone. */
import { createElement } from 'react';
import { beforeEach, expect, test } from 'vitest';
import { attribute, closeAll, fire, focused, refresh, show, type Stand } from './dock-kit.ts';
import { newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { MidiRegion } from '../src/model/types.ts';

Object.assign(document, { fonts: { ready: Promise.resolve() } });
const { EffectsTab } = await import('../src/ui/dock/EffectsTab.tsx');
const { PianoRoll } = await import('../src/ui/dock/PianoRoll.tsx');
const { toEffect } = await import('../src/ui/dock/chain.ts');
const { KEYS, RULER } = await import('../src/ui/dock/rollDraw.ts');
const { useRoll } = await import('../src/ui/dock/rollState.ts');
const { Dialog, Fader, Knob, MenuHost, openMenu } = await import('../src/ui/controls.tsx');
const { TransportBar } = await import('../src/ui/TopBar.tsx');
const { closeTopmost } = await import('../src/ui/App.tsx');
const { useApp } = await import('../src/ui/song.ts');
const { useNotes } = await import('../src/ui/notes.ts');
const { edit, endGesture } = await import('../src/ui/actions.ts');
const { useView } = await import('../src/ui/session.ts');

const studio = () => useStudio.getState();
const track = () => studio().project.tracks[0]!;
const steps = () => { const { project, past, future } = studio(); return { project, past, future }; };
const escape = () => {
  const key = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  window.dispatchEvent(key);
  refresh();
  return key.defaultPrevented;
};

beforeEach(() => {
  closeAll();
  const notes = [{ start: 0.5, duration: 0.5, pitch: 62, velocity: 0.8 }];
  studio().open({ ...newProject(), tracks: [{ ...newTrack('instrument', 'Keys'), regions: [newMidiRegion(0, 4, notes)], effects: ['gain', 'compressor'].map((type) => toEffect({ type, params: {} })) }] });
  studio().edit('Rename', (p) => ({ ...p, name: 'Later' }));
  studio().edit('Rename', (p) => ({ ...p, name: 'Latest' }));
  studio().undo();
  useView.setState({ size: 'wide', snapOn: true });
  useRoll.setState({ chosen: new Set(), pencil: false, fold: false, length: 0 });
});

test.each(['Escape', 'Escape inside', 'Close', 'outside tap', 'Back'])('More controls gives focus back after %s', (how) => {
  useView.setState({ size: 'phone' });
  const bar = show(TransportBar, {});
  const button = bar.get('More controls');
  const panel = bar.all('[role=dialog]').find((el) => attribute(el, 'id') === attribute(button, 'popoverTarget'))!;
  // The stand-in page doesn't implement the browser's popover toggle events.
  panel.hidePopover = () => fire(panel, 'onToggle', { newState: 'closed' });
  button.focus();
  fire(panel, 'onToggle', { newState: 'open' });
  expect(attribute(button, 'aria-expanded')).toBe(true);
  const close = bar.get('Close More controls');
  if (how !== 'Escape') close.focus();
  if (how.startsWith('Escape')) expect(escape()).toBe(true);
  if (how === 'Close') fire(close, 'onClick');
  if (how === 'Back') expect(closeTopmost()).toBe(true);
  if (how === 'outside tap') {
    expect(attribute(panel, 'className')).toBe('phone-sheet');
    expect(fire(panel, 'onPointerDown')).toEqual({ prevented: true, stopped: true });
    expect(attribute(button, 'aria-expanded')).toBe(true);
    expect(fire(panel, 'onClick').stopped).toBe(true);
  }
  expect(attribute(button, 'aria-expanded')).toBe(false);
  expect(focused.el).toBe(button);
});

test('Back closes a menu, its dialog, then the panels, and leaves the song alone', () => {
  useApp.setState({ screen: 'studio' });
  useView.setState({ dockOpen: true });
  expect(closeTopmost()).toBe(false);
  useView.setState({ size: 'phone' });
  useNotes.setState({ open: true });
  let busy = true;
  const page = show(Dialog, { title: 'Settings', onClose() { if (!busy) page.close(); }, children: createElement(MenuHost) });
  const dialog = page.all('dialog')[0]!;
  dialog.addEventListener('cancel', () => fire(dialog, 'onCancel'));
  openMenu({ x: 0, y: 0 }, [{ label: 'Choice', run() {} }]);
  refresh();
  expect(closeTopmost()).toBe(true);
  refresh();
  expect(page.find('Choice')).toBeUndefined();
  expect(closeTopmost()).toBe(false);
  expect(useNotes.getState().open).toBe(true);
  busy = false;
  expect(closeTopmost()).toBe(true);
  expect(useNotes.getState().open).toBe(true);
  expect(closeTopmost()).toBe(true);
  expect(useNotes.getState().open).toBe(false);
  expect(useView.getState().dockOpen).toBe(true);
  expect(closeTopmost()).toBe(true);
  expect(useView.getState().dockOpen).toBe(false);
  expect(closeTopmost()).toBe(false);
});

test.each([['its middle', 0.75, 0, false], ['its end', 0.98, 0, false], ['a new one', 2, 0, true], ['its velocity', 0.5, 1, false]])('dragging a note by %s', (what, time, low, pencil) => {
  const ui = show(() => PianoRoll({ track: useStudio((s) => s.project.tracks[0])!, clip: useStudio((s) => s.project.tracks[0]!.regions[0]) as MidiRegion }), {});
  useRoll.setState({ pps: 100, pencil });
  useView.setState({ velocityLane: true });
  refresh();
  const canvas = ui.all('[role=application]')[0]!;
  const scroller = ui.all('[className=dock-roll-scroll]')[0]!;
  const { rowHeight } = useRoll.getState();
  // The row of D4, with every note from the highest down in view.
  Object.assign(scroller, { scrollLeft: 0, scrollTop: (127.5 - 62) * rowHeight - 80 });
  const from = { clientX: KEYS + time * 100, clientY: low ? 190 : RULER + 80 };
  const before = { ...steps(), roll: useRoll.getState() };
  fire(canvas, 'onPointerDown', from);
  fire(canvas, 'onPointerMove', { clientX: from.clientX + 60, clientY: from.clientY - (low ? 20 : 2 * rowHeight) });
  expect(studio().project, what).not.toBe(before.project);
  expect(escape()).toBe(true);
  fire(canvas, 'onPointerMove', { clientX: from.clientX + 90, clientY: from.clientY });
  fire(canvas, 'onPointerUp');
  expect(steps()).toEqual({ project: before.project, past: before.past, future: before.future });
  expect([useRoll.getState().chosen, useRoll.getState().length]).toEqual([before.roll.chosen, before.roll.length]);
  expect(escape()).toBe(false);
});

test('dragging an effect', () => {
  const ui = show(() => EffectsTab({ track: useStudio((s) => s.project.tracks[0])! }), {});
  const [first, second] = ui.all('[data-effect]') as [Stand, Stand];
  second.getBoundingClientRect = () => ({ left: 300, right: 500, top: 0, bottom: 200, width: 200, height: 200 });
  const grip = ui.get(/^Move /);
  const point = (type: string, clientX = 0) => grip.dispatchEvent(Object.assign(new Event(type), { clientX }));
  const order = () => track().effects.map((e) => e.type);
  expect(first).not.toBe(second);
  const before = steps();
  fire(grip, 'onPointerDown');
  point('pointermove', 550);
  expect(escape()).toBe(true);
  point('pointerup', 550);
  expect(steps()).toEqual(before);
  expect(escape()).toBe(false);
  // Without Escape the same drag moves it.
  fire(grip, 'onPointerDown');
  point('pointermove', 550);
  point('pointerup', 550);
  expect(order()).toEqual(['compressor', 'gain']);
});

test('dragging an EQ point', () => {
  studio().edit('Add EQ', (p) => ({ ...p, tracks: [{ ...track(), effects: [toEffect({ type: 'parametric-eq', params: {} })] }] }));
  studio().edit('Rename', (p) => ({ ...p, name: 'After EQ' }));
  studio().undo();
  const ui = show(() => EffectsTab({ track: useStudio((s) => s.project.tracks[0])! }), {});
  const point = ui.get('Point 1');
  const before = steps();
  fire(point, 'onPointerDown');
  fire(point, 'onPointerMove', { clientX: 300, clientY: 150 });
  expect(studio().project).not.toBe(before.project);
  expect(escape()).toBe(true);
  expect(steps()).toEqual(before);
  fire(point, 'onPointerMove', { clientX: 450, clientY: 75 });
  fire(point, 'onPointerUp');
  expect(steps()).toEqual(before);
});

test('dragging a fader of the song, also right after its wheel was turned', () => {
  const ui = show(() => Fader({
    label: 'Volume', value: useStudio((s) => s.project.masterVolume), min: 0, max: 2, defaultValue: 1, format: String,
    onChange: (masterVolume) => edit('Change master volume', (p) => ({ ...p, masterVolume }), 'master'), onCommit: endGesture,
  }), {});
  const fader = ui.get('Volume');
  const before = steps();
  fire(fader, 'onPointerDown', { clientX: 300 });
  for (const clientX of [250, 200]) fire(fader, 'onPointerMove', { clientX });
  expect(studio().project.masterVolume).toBeLessThan(0.9);
  // Saved while the mouse was held still, so it has to be saved again.
  studio().markSaved(studio().project);
  expect(studio().dirty).toBe(false);
  expect(escape()).toBe(true);
  expect(studio().dirty).toBe(true);
  fire(fader, 'onPointerMove', { clientX: 100 });
  fire(fader, 'onPointerUp');
  expect(steps()).toEqual(before);
  expect(escape()).toBe(false);

  fader.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: 500, deltaX: 0, deltaMode: 0 }));
  refresh();
  const wheeled = studio().project;
  expect(wheeled).not.toBe(before.project);
  fire(fader, 'onPointerDown', { clientX: 300 });
  fire(fader, 'onPointerMove', { clientX: 200 });
  escape();
  expect(studio().project).toBe(wheeled);
});

test('dragging a knob that isn\'t part of the song', () => {
  let value = 0.25;
  const ui = show(() => Knob({ label: 'Amount', value, min: 0, max: 1, defaultValue: 0, format: String, onChange: (v) => { value = v; } }), {});
  const before = steps();
  fire(ui.get('Amount'), 'onPointerDown', { clientY: 100 });
  ui.set({});
  fire(ui.get('Amount'), 'onPointerMove', { clientY: 60 });
  expect(value).toBeCloseTo(0.5);
  expect(escape()).toBe(true);
  expect(value).toBe(0.25);
  expect(steps()).toEqual(before);
});

/** Undo takes back what it says, one step at a time, and Delete deletes what is chosen now. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { findTrack, setAutomation } from '../src/model/ops.ts';
import { MenuHost } from '../src/ui/controls.tsx';
import { studio, ui } from './ui-kit.ts';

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

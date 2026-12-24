/** The timeline under a finger, and controls under the keyboard: real components, with a stand-in page. */
import { createElement as h } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fire, closeAll, press, show } from './dock-kit.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

Object.assign(document, { fonts: { ready: Promise.resolve() } });
const { Timeline } = await import('../src/ui/timeline/Timeline.tsx');
const { TrackHeads } = await import('../src/ui/TrackHeads.tsx');
const { Fader } = await import('../src/ui/controls.tsx');
const { useView, transport } = await import('../src/ui/session.ts');
const { NAME_HEIGHT } = await import('../src/ui/timeline/layout.ts');
const { showBus, useFxBus } = await import('../src/ui/dock/fxBus.ts');

const studio = () => useStudio.getState();
const start = () => studio().project.tracks[0]!.regions[0]!.start;
const chosen = () => studio().selection.regionIds.size;

beforeEach(() => {
  let p = newProject('Song');
  p = addTrack(addTrack(p, newTrack('audio', 'Vocals')), newTrack('audio', 'Guitar'));
  p = addRegion(p, p.tracks[0]!.id, newAudioRegion('a', 1, 4, 'Verse'));
  studio().open(p);
  useView.setState({ size: 'phone', pps: 100, scrollX: 0, scrollY: 0, snap: '1/4', snapOn: true, automation: false, rowScale: 1 });
  transport.seek(0);
});
afterEach(closeAll);

const canvas = () => show(Timeline, {}).all('canvas')[1]!;
const touch = (x: number, y = NAME_HEIGHT + 45, more = {}) => ({ pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, ...more });

it('scrolls over a clip without choosing or moving it, however often', () => {
  const el = canvas();
  for (let i = 0; i < 3; i++) {
    fire(el, 'onPointerDown', touch(300));
    fire(el, 'onPointerMove', touch(280));
    fire(el, 'onPointerCancel', touch(260));
  }
  expect([chosen(), start(), studio().past.length]).toEqual([0, 1, 0]);
});
it('a tap chooses the clip and puts the playhead there; then the same finger moves it', () => {
  const el = canvas();
  fire(el, 'onPointerDown', touch(302));
  fire(el, 'onPointerUp', touch(304));
  expect([chosen(), transport.position()]).toEqual([1, 3]);
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onPointerMove', touch(305));
  expect(start()).toBe(1);
  fire(el, 'onPointerMove', touch(400));
  fire(el, 'onPointerUp', touch(400));
  expect([start(), studio().past.length, transport.position()]).toEqual([2, 1, 3]);
});
it('a second finger takes back what the first began', () => {
  const el = canvas();
  studio().selectRegions([studio().project.tracks[0]!.regions[0]!.id]);
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onPointerMove', touch(400));
  expect(start()).toBe(2);
  fire(el, 'onPointerDown', touch(200, 60, { isPrimary: false, pointerId: 2 }));
  fire(el, 'onPointerUp', touch(400));
  expect([start(), transport.position()]).toEqual([1, 0]);
});
it('a long press opens the menu, and letting go is not a tap', () => {
  const el = canvas();
  fire(el, 'onPointerDown', touch(300));
  fire(el, 'onContextMenu', touch(300));
  fire(el, 'onPointerUp', touch(300));
  expect([chosen(), transport.position()]).toEqual([1, 0]);
});
it('leaves the mouse as it was: one press moves a clip', () => {
  useView.setState({ size: 'wide' });
  const el = canvas();
  fire(el, 'onPointerDown', { pointerType: 'mouse', clientX: 300, clientY: 40 });
  fire(el, 'onPointerMove', { pointerType: 'mouse', clientX: 400, clientY: 40 });
  fire(el, 'onPointerUp', { pointerType: 'mouse', clientX: 400, clientY: 40 });
  expect(start()).toBe(2);
});

it('goes back from a bus to the track that was chosen all along', () => {
  const p = studio().project;
  studio().open({ ...p, buses: [{ id: 'b', name: 'Echo', returnLevel: 1, effects: [] }] });
  const { id } = p.tracks[0]!;
  studio().selectTrack(id);
  useView.setState({ size: 'wide' });
  const bus = show(() => h('p', null, useFxBus()?.name ?? 'none'), {});
  const heads = show(TrackHeads, {});
  showBus('b');
  bus.set({});
  expect(bus.text()).toContain('Echo');
  fire(heads.get('Vocals'), 'onPointerDown');
  expect(bus.text()).toContain('none');
  expect(studio().selection.trackId).toBe(id);
});

it.each([['a control', false], ['a locked control', true]])('Delete on %s stays there', (_, disabled) => {
  let value = 0.3;
  const shown = show(Fader, { label: 'Volume', value, min: 0, max: 1, defaultValue: 1, format: String, disabled, onChange: (v: number) => { value = v; } });
  for (const more of [{}, { shiftKey: true }, { ctrlKey: true }]) {
    expect(press(shown.get('Volume'), 'Delete', more).stopped).toBe(true);
  }
  expect(value).toBe(0.3);
  expect(press(shown.get('Volume'), 'Backspace').stopped).toBe(true);
  expect(value).toBe(disabled ? 0.3 : 1);
  expect(press(shown.get('Volume'), 's').stopped).toBe(false);
});

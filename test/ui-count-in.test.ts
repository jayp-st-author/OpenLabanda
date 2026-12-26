/** What the transport shows while it counts in, and dragging a loop on the ruler. */
import { beforeEach, expect, test, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, show } from './dock-kit.ts';
import { addTrack, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

const { TransportBar } = await import('../src/ui/TopBar.tsx');
const { Ruler } = await import('../src/ui/timeline/Ruler.tsx');
const { Timeline } = await import('../src/ui/timeline/Timeline.tsx');
const { MenuHost } = await import('../src/ui/controls.tsx');
const { toggleRecording } = await import('../src/ui/recording.ts');
const { player, transport, useView } = await import('../src/ui/session.ts');

Object.assign(document, { fonts: { ready: Promise.resolve() } });
const studio = () => useStudio.getState();
beforeEach(() => {
  closeAll();
  studio().open(addTrack(newProject(), newTrack('instrument', 'Keys')));
  useView.setState({ pps: 100, scrollX: 0, scrollY: 0, snap: '1/4', snapOn: true, size: 'wide' });
});

test('counts the beats down to 1, and then shows the place again', async () => {
  let clock = 10;
  let next: ((now: number) => void) | null = null;
  Object.assign(globalThis, { requestAnimationFrame: (f: (now: number) => void) => { next = f; return 1; } });
  Object.defineProperty(player.ctx, 'currentTime', { get: () => clock, configurable: true });
  Object.defineProperty(player, 'position', { get: () => Math.max(0, clock - 12), configurable: true });
  // At 120 bpm a bar takes two seconds, and it begins a moment after Record.
  Object.assign(player, { play: async () => {}, stop() {}, timeAt: (t: number) => t - 12.01 });
  studio().selectTrack(studio().project.tracks[0]!.id);
  const bar = show(TransportBar, {});
  const place = bar.get(/^Position/);
  const shown = (at: number) => {
    clock = at;
    next!(0);
    refresh();
    return [place.children.filter((el) => el !== place).map((el) => (el as unknown as { textContent: string }).textContent), !!bar.find('Counting in')];
  };
  await toggleRecording();
  refresh();
  expect(attribute(bar.get('Counting in'), 'aria-pressed')).toBe(true);
  expect([10, 10.6, 11.1, 11.9].map(shown)).toEqual(['4', '3', '2', '1'].map((n) => [[n, '0:00.0'], true]));
  expect(shown(12.6)).toEqual([['1.2.20', '0:00.6'], false]);
  expect(bar.find('Stop recording')).toBeDefined();
  await toggleRecording();
});

test.each([['a marker', 300, 185], ['a loop edge', 400, 165], ['the loop', 200, 165], ['a new range', 600, 185]])('Escape takes back a drag of %s, and keeps what can be redone', (what, x, y) => {
  studio().edit('Start', (p) => ({ ...p, loop: { start: 1, end: 4, enabled: true }, markers: [{ id: 'm', time: 3, name: 'Verse' }] }));
  studio().edit('Rename', (p) => ({ ...p, name: 'Later' }));
  studio().undo();
  const { project, past, future } = studio();
  // The width of a marker's name is measured on a canvas, which the stand-in doesn't have.
  const make = vi.spyOn(document, 'createElement').mockReturnValue({ getContext: () => ({ measureText: () => ({ width: 30 }) }) } as unknown as HTMLElement);
  const ruler = show(Ruler, {}).get('Playhead');
  fire(ruler, 'onPointerDown', { clientX: x, clientY: y });
  make.mockRestore();
  fire(ruler, 'onPointerMove', { clientX: x + 150, clientY: y });
  expect(studio().project).not.toBe(project);
  if (what === 'a marker') expect(studio().project.markers[0]!.time).toBeCloseTo(4.5);
  const key = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  window.dispatchEvent(key);
  fire(ruler, 'onPointerMove', { clientX: x + 200, clientY: y });
  fire(ruler, 'onPointerUp', { clientX: x + 200, clientY: y });
  expect(key.defaultPrevented).toBe(true);
  expect(studio().project).toBe(project);
  expect([studio().past, studio().future]).toEqual([past, future]);
});

test.each(['mouse', 'touch'])('with Loop off, a drag along the top of the ruler makes the range that was dragged (%s)', (pointerType) => {
  const ruler = show(Ruler, {}).get('Playhead');
  // The stand-in is 200 high, and what the ruler shows is at its bottom.
  const drag = (from: number, to: number) => {
    fire(ruler, 'onPointerDown', { clientX: from, clientY: 165, pointerType });
    fire(ruler, 'onPointerMove', { clientX: to, clientY: 165, pointerType });
    fire(ruler, 'onPointerUp', { clientX: to, clientY: 165, pointerType });
  };
  for (const [from, to] of [[0, 400], [50, 400], [200, 500]] as const) {
    studio().edit('Loop off', (p) => ({ ...p, loop: { start: 0, end: 4, enabled: false } }));
    drag(from, to);
    expect(studio().project.loop).toEqual({ start: from / 100, end: to / 100, enabled: true });
  }
  // Switched on, it is moved as a whole.
  drag(300, 400);
  expect(studio().project.loop).toEqual({ start: 3, end: 6, enabled: true });
});

test('the menu key on the timeline is about the chosen track at the playhead, and makes an empty clip there', () => {
  const [track] = studio().project.tracks;
  studio().selectTrack(track!.id);
  const at = vi.spyOn(transport, 'position').mockReturnValue(5);
  const menu = show(MenuHost, {});
  const lanes = show(Timeline, {}).get(/^Timeline\. /);
  fire(lanes, 'onContextMenu');
  fire(menu.get('Add clip'), 'onClick');
  const [clip] = studio().project.tracks[0]!.regions;
  expect(clip).toMatchObject({ type: 'midi', start: 4, duration: 2, notes: [] });
  expect([...studio().selection.regionIds]).toEqual([clip!.id]);
  // On a clip it is that clip's menu, as with the right button, and nothing can be put on top of it.
  studio().selectRegions([], track!.id);
  fire(lanes, 'onContextMenu');
  expect(menu.find('Add clip')).toBeUndefined();
  expect([...studio().selection.regionIds]).toEqual([clip!.id]);
  at.mockRestore();
});

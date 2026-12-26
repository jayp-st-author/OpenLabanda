/** Finding, hearing and keeping sounds in the Sound tab. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { attribute, closeAll, fire, focused, press, refresh, show } from './dock-kit.ts';
import { instruments } from '../src/instruments/registry.ts';
import { newProject } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

const now = vi.hoisted(() => ({ heard: [] as string[], stopped: 0 }));
vi.mock('../src/ui/dock/preview.ts', () => ({ hearInstrument: async (d: { id: string }) => { now.heard.push(d.id); }, stopPreview() { now.stopped++; } }));
const { db } = await import('../src/ui/session.ts');
Object.assign(db, { kits: async () => [] });
const { InstrumentPicker } = await import('../src/ui/dock/InstrumentPicker.tsx');
const { SoundTab } = await import('../src/ui/dock/SoundTab.tsx');
const { changeTrack, createTrack } = await import('../src/ui/actions.ts');
const { parseShelf, usedSound, useShelf } = await import('../src/ui/dock/soundShelf.ts');

const open = (drums = false, onChoose = (_: { id: string }) => {}) => show(InstrumentPicker, { trackId: 't', drums, current: drums ? 'studio-kit' : 'grand-piano', onChoose });
const rows = (ui: ReturnType<typeof show>) => ui.all('[data-sound]').map((el) => el.dataset.sound);
/** The button, not the part of the list with the same name. */
const family = (ui: ReturnType<typeof show>, name: string) => ui.all('button').find((b) => 'aria-pressed' in b.fiber.props && b.fiber.props.children === name);
const type = (ui: ReturnType<typeof show>, value: string) => fire(ui.get('Search instruments'), 'onChange', { target: { value } });

beforeEach(() => { vi.useFakeTimers(); now.heard = []; now.stopped = 0; localStorage.removeItem('openlab:sounds'); useShelf.setState({ favourites: [], recent: [] }); });
afterEach(() => { closeAll(); vi.useRealTimers(); });

test('automatic track names follow the sound and undo with it', () => {
  const studio = useStudio.getState;
  studio().open(newProject());
  const first = createTrack('instrument');
  const second = createTrack('instrument');
  const named = createTrack('instrument');
  const drums = createTrack('drums');
  changeTrack('Rename track', named, { name: 'My keys' });
  const track = (id: string) => studio().project.tracks.find((t) => t.id === id)!;
  const choose = (id: string, sound: string) => {
    const ui = show(SoundTab, { track: track(id) });
    fire(ui.all('[data-sound]').find((row) => row.dataset.sound === sound)!, 'onClick');
  };
  choose(first, 'tine-piano');
  expect(track(first).name).toBe('Tine Electric Piano');
  choose(second, 'tine-piano');
  expect(track(second).name).toBe('Tine Electric Piano 2');
  choose(named, 'tine-piano');
  expect(track(named).name).toBe('My keys');
  choose(drums, 'dembow-kit');
  expect(track(drums).name).toBe(instruments.find((def) => def.id === 'dembow-kit')!.name);
  choose(second, 'warm-pad');
  expect(track(second)).toMatchObject({ name: 'Warm Pad', instrument: { id: 'warm-pad' } });
  studio().undo();
  expect(track(second)).toMatchObject({ name: 'Tine Electric Piano 2', instrument: { id: 'tine-piano' } });
});

test('families show their own sounds, and the search looks at names, families and other words', () => {
  const ui = open();
  expect(rows(ui)).toHaveLength(instruments.filter((i) => !i.pads).length);
  fire(family(ui, 'Organs')!, 'onClick');
  expect(rows(ui)).toEqual(instruments.filter((i) => i.category === 'organ').map((i) => i.id));
  type(ui, 'charango');
  expect(ui.text()).toContain('Nothing matches “charango” in Organs');
  fire(ui.get('Search all sounds'), 'onClick');
  expect(rows(ui)).toEqual(['andean-charango']);
  for (const [word, id] of [['warm', 'warm-pad'], ['808', 'boom-bass'], ['retro', 'chip-lead'], ['WOODWINDS', 'flute'], ['guitar nylon', 'nylon-guitar']]) {
    type(ui, word!);
    expect(rows(ui), word).toContain(id);
    expect(rows(ui).length, word).toBeLessThan(120);
  }
  const kits = open(true);
  expect(rows(kits)).toEqual([...instruments.filter((i) => i.pads).map((i) => i.id), 'sampler']);
  expect(family(kits, 'Organs')).toBeUndefined();
});

test('arrow keys go from the search through the sounds and play the one they stop at', () => {
  const chosen: string[] = [];
  const ui = open(false, (d) => chosen.push(d.id));
  type(ui, 'organ');
  const list = rows(ui);
  expect(press(ui.get('Search instruments'), 'ArrowDown')).toEqual({ stopped: true, prevented: true });
  press(focused.el!, 'ArrowDown');
  press(focused.el!, 'ArrowDown');
  press(focused.el!, 'ArrowUp');
  expect(focused.el!.dataset.sound).toBe(list[1]);
  expect(now.heard).toEqual([]);
  vi.advanceTimersByTime(400);
  expect(now.heard).toEqual([list[1]]);
  // Tab leaves the list instead of walking through hundreds of buttons.
  expect(ui.all('[data-sound]').filter((el) => attribute(el, 'tabIndex') === 0)).toEqual([focused.el]);
  expect(chosen).toEqual([]);
  fire(focused.el!, 'onClick');
  expect(chosen).toEqual([list[1]]);
});

test('favourites and the last used are kept in this browser', () => {
  const ui = open();
  fire(family(ui, 'Favourites')!, 'onClick');
  expect(ui.text()).toContain('No favourites yet');
  fire(family(ui, 'All')!, 'onClick');
  fire(ui.get('Favourite Flute'), 'onClick');
  expect(attribute(ui.get('Favourite Flute'), 'aria-pressed')).toBe(true);
  fire(family(ui, 'Favourites')!, 'onClick');
  expect(rows(ui)).toEqual(['flute']);
  for (const id of ['choir', 'studio-kit', 'flute', 'choir']) usedSound(id);
  refresh();
  fire(family(ui, 'Recently used')!, 'onClick');
  expect(rows(ui)).toEqual(['choir', 'flute']);
  expect(parseShelf(localStorage.getItem('openlab:sounds'))).toEqual({ favourites: ['flute'], recent: ['choir', 'flute', 'studio-kit'] });
  for (const text of [null, 'x', '[]', '{"recent":"a","favourites":[1,"b"]}']) expect(parseShelf(text).recent).toEqual([]);
});

test('arrow-keying onto the sampler cancels the pending preview and stops what is playing', () => {
  const ui = open(true);
  const list = rows(ui);
  const samplerAt = list.indexOf('sampler');
  expect(samplerAt).toBeGreaterThan(0);
  press(ui.get('Search instruments'), 'ArrowDown');
  for (let i = 0; i < samplerAt - 1; i++) press(focused.el!, 'ArrowDown');
  expect(focused.el!.dataset.sound).not.toBe('sampler');
  const stoppedBefore = now.stopped;
  press(focused.el!, 'ArrowDown');
  expect(focused.el!.dataset.sound).toBe('sampler');
  expect(now.stopped).toBeGreaterThan(stoppedBefore);
  vi.advanceTimersByTime(400);
  expect(now.heard).toEqual([]);
});

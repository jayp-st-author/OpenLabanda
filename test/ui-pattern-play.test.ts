import { beforeEach, expect, it, vi } from 'vitest';
import { addTrack, newMidiRegion, newTrack } from '../src/model/ops.ts';
import type { MidiRegion } from '../src/model/types.ts';
import { none, studio, ui } from './ui-kit.ts';

let play: typeof import('../src/ui/dock/pattern-play.ts');
let at = 0;
const press = (keys: string) => ui.shortcuts.SHORTCUTS.find((s) => s.keys === keys)!.run!();
const drums = () => studio().project.tracks.at(-1)!;
/** What is played instead of the song: the clips of the drum track, as [pattern, from, to]. */
const heard = () => ui.session.instead.play(studio().project);
const beats = () => heard().tracks.at(-1)!.regions.map((r) => [r.name, r.start, r.start + r.duration]);

beforeEach(async () => {
  play = await import('../src/ui/dock/pattern-play.ts');
  at = 0;
  const { player } = ui.session;
  Object.defineProperty(player, 'position', { get: () => at, configurable: true });
  Object.assign(player, { setProject: async () => {}, play: async (from?: number) => { if (from !== undefined) at = from; }, stop: () => {}, seek: (t: number) => { at = t; } });
  const hit = (pitch: number) => [{ start: 0, duration: 0.1, pitch, velocity: 1 }];
  // One bar is 2 seconds.
  const track = { ...newTrack('drums', 'Beat'), muted: true, regions: [newMidiRegion(4, 2, hit(36), 'A'), newMidiRegion(8, 4, hit(38), 'B')] };
  studio().edit('Add', (p) => addTrack(p, track));
  studio().selectTrack(track.id);
  play.machine.open = null;
});

it('plays the pattern alone in a loop, and then the song as it was', () => {
  at = 1;
  play.machine.open = { trackId: drums().id, clip: drums().regions[0] as MidiRegion };
  press('Space');
  const p = heard();
  expect([p.tracks.length, p.tracks[0]!.muted, p.loop, at]).toEqual([1, false, expect.objectContaining({ enabled: true, start: 4, end: 6 }), 4]);
  press('Space');
  expect(heard()).toBe(studio().project);
  expect(at).toBe(1);
  press('Space');
  press('Shift+Space');
  expect(heard()).toBe(studio().project);
  expect(ui.session.useTransportState.getState().playing).toBe(true);
  ui.session.transport.stop();
});

it('live mode switches patterns at the next bar and leaves the song alone', () => {
  const before = studio().project;
  const [a, b] = drums().regions;
  press('Shift+L');
  expect(beats()).toEqual([['A', 0, 3600]]);
  expect(heard().tracks).toHaveLength(before.tracks.length);
  void ui.session.transport.play(0);
  at = 2.5;
  play.launch(b!.id);
  expect(beats()).toEqual([['A', 0, 4], ['B', 4, 3604]]);
  expect(play.liveNow(drums())).toEqual({ clipId: a!.id, next: b!.id, into: 0.5 });
  // Changing one's mind before the bar is over.
  play.launch(a!.id);
  expect(beats()).toEqual([['A', 0, 3600]]);
  press('Shift+L');
  expect(heard()).toBe(before);
  expect(studio().project).toBe(before);
  ui.session.transport.stop();
});

it('moves the playhead with the arrows and chooses clips with Alt', () => {
  at = 0.6;
  press('ArrowRight');
  expect(at).toBeCloseTo(1);
  press('ArrowLeft');
  expect(at).toBeCloseTo(0.5);
  press('Shift+ArrowRight');
  expect(at).toBeCloseTo(2);
  press('Shift+ArrowLeft'); press('ArrowLeft');
  expect(at).toBe(0);
  vi.stubGlobal('HTMLElement', class {});
  const e = { ...none, key: 'ArrowRight', code: 'ArrowRight', altKey: true, target: null, preventDefault: vi.fn() };
  ui.shortcuts.handleKey(e as never);
  expect([...studio().selection.regionIds]).toEqual([drums().regions[0]!.id]);
  // The browser would go a page forward.
  expect(e.preventDefault).toHaveBeenCalled();
});

it('Ctrl+S never reaches the browser, and keeps a version also while typing', async () => {
  const made: string[] = [];
  Object.assign(ui.session.db, { snapshot: async (_: string, label: string) => { made.push(label); } });
  await ui.song.openProject(studio().project);
  studio().edit('Edit lyrics and notes', (p) => ({ ...p, notes: 'La la' }));
  let inside = '';
  class Field { isContentEditable = false; matches() { return true; } closest(what: string) { return what === inside ? this : null; } }
  vi.stubGlobal('HTMLElement', Field);
  const named = vi.spyOn(ui.shortcuts.openers, 'nameVersion').mockImplementation(() => {});
  const save = (shiftKey = false) => {
    const e = { ...none, ctrlKey: true, shiftKey, key: 's', code: 'KeyS', target: new Field(), preventDefault: vi.fn() };
    ui.shortcuts.handleKey(e as never);
    expect(e.preventDefault).toHaveBeenCalled();
  };
  save();
  await expect.poll(() => made.length).toBe(1);
  save(true);
  expect(named).toHaveBeenCalledTimes(1);
  // Asking for a name would throw away what is typed in the open dialog.
  inside = 'dialog';
  save(true);
  ui.song.useApp.setState({ screen: 'start' });
  save();
  ui.song.useApp.setState({ screen: 'studio' });
  expect([named.mock.calls.length, made.length]).toEqual([1, 1]);
});

it('Ctrl+S keeps a version, but not twice the same', async () => {
  const made: string[] = [];
  Object.assign(ui.session.db, { snapshot: async (_: string, label: string) => { made.push(label); } });
  await ui.song.openProject(studio().project);
  await ui.song.saveVersion();
  await ui.song.saveVersion();
  expect(made).toHaveLength(1);
  studio().edit('Rename song', (p) => ({ ...p, name: 'Other' }));
  await ui.song.saveVersion();
  expect(made).toHaveLength(2);
});

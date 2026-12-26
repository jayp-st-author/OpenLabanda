/** A bus's effects, opened from the mixer and edited in the dock like a track's. */
import { beforeEach, expect, test, vi } from 'vitest';
import { closeAll, fire, refresh, show } from './dock-kit.ts';
import { newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { Track } from '../src/model/types.ts';

interface Item { label: string; disabled?: boolean; run(): void }
const seen = vi.hoisted(() => ({ menu: [] as Item[] }));
vi.mock('../src/ui/controls.tsx', async (load) => ({ ...await load<object>(), openMenu: (_: unknown, items: Item[]) => { seen.menu = items; } }));
// Panels behind buttons are drawn open.
vi.mock('../src/ui/dock/shared.tsx', async (load) => ({
  ...await load<object>(), Pop: ({ children }: { children: unknown }) => (typeof children === 'function' ? children(() => {}) : children),
}));
const { Mixer } = await import('../src/ui/Mixer.tsx');
const { Dock } = await import('../src/ui/dock/Dock.tsx');
const { busAsTrack, editChain, toEffect } = await import('../src/ui/dock/chain.ts');
const { showBus } = await import('../src/ui/dock/fxBus.ts');
const { presets } = await import('../src/ui/dock/presets.ts');
const { useView } = await import('../src/ui/view.ts');

const studio = () => useStudio.getState();
const bus = () => studio().project.buses[0]!;
const types = () => bus().effects.map((e) => e.type);
const tracks: Track[] = [{ ...newTrack('audio', 'Voice'), effects: [toEffect({ type: 'chorus', params: {} })] }, { ...newTrack('instrument', 'Keys'), regions: [newMidiRegion(0, 2)] }];
const choose = (label: string) => { seen.menu.find((m) => m.label === label)!.run(); refresh(); };

beforeEach(() => {
  closeAll();
  showBus(null);
  studio().open({ ...newProject(), tracks, buses: [{ id: 'verb', name: 'Shared reverb', returnLevel: 0.7, effects: [toEffect({ type: 'gain', params: {} })] }] });
  studio().selectTrack(tracks[0]!.id);
  useView.setState({ dockTab: 'mixer', dockOpen: true });
});
const openBus = () => {
  fire(show(Mixer, {}).get(/^Effects of Shared reverb: /), 'onClick');
  return show(Dock, { tab: 'effects', onTab() {} });
};

test('the mixer opens the chain of a bus, and the dock says whose it is', () => {
  const ui = openBus();
  expect(useView.getState().dockTab).toBe('effects');
  expect(ui.text()).toMatch(/Effects on\s*Shared reverb/);
  expect(studio().selection.trackId).toBe(tracks[0]!.id);
  for (const name of [/^Automate/, /^Effects mix/]) expect(ui.find(name)).toBeUndefined();
  fire(ui.get(/^Back to/), 'onClick');
  expect(ui.find('1. Chorus')).toBeDefined();
  expect(ui.find(/^Automate/)).toBeDefined();
});

test('everything a chain can do works on a bus, one undo each, and leaves the tracks alone', () => {
  const ui = openBus();
  const before = studio().project;
  const undone: string[][] = [types()];
  const did = (...now: string[]) => { expect(types()).toEqual(now); expect(studio().past).toHaveLength(undone.length); undone.push(now); };
  fire(ui.get('Echo'), 'onClick');
  did('gain', 'echo');
  fire(ui.get(/^Move Echo/), 'onKeyDown', { key: 'ArrowLeft' });
  did('echo', 'gain');
  fire(ui.get(/^More for Echo/), 'onClick');
  choose('Duplicate');
  did('echo', 'echo', 'gain');
  fire(ui.get('Turn all effects off'), 'onClick');
  did('echo', 'echo', 'gain');
  expect(bus().effects.every((e) => e.bypass)).toBe(true);
  fire(ui.get('Remove Gain'), 'onClick');
  did('echo', 'echo');
  fire(ui.get('Copy and paste the chain'), 'onClick');
  choose('Copy chain');
  fire(ui.get('Copy and paste the chain'), 'onClick');
  choose('Paste after these');
  did('echo', 'echo', 'echo', 'echo');
  const preset = presets.find((p) => p.group === 'Mix')!;
  fire(ui.get(preset.name), 'onClick');
  did(...preset.effects.map((e) => e.type));
  expect(studio().project.tracks).toBe(before.tracks);
  expect(bus()).toMatchObject({ id: 'verb', name: 'Shared reverb', returnLevel: 0.7 });
  while (studio().past.length) studio().undo();
  expect(studio().project).toBe(before);
});

test('settings of a bus change, and a drag is one undo step', () => {
  const ui = openBus();
  const knob = ui.all('[role=slider]')[0]!;
  const start = JSON.stringify(bus().effects[0]!.params);
  for (let i = 0; i < 3; i++) fire(knob, 'onKeyDown', { key: 'ArrowUp' });
  expect(JSON.stringify(bus().effects[0]!.params)).not.toBe(start);
  expect(studio().past).toHaveLength(1);
});

test('selecting a track or a clip, or losing the bus, goes back for good', () => {
  const ui = openBus();
  const onBus = () => { refresh(); return /Effects on/.test(ui.text()); };
  studio().edit('Rename', (p) => ({ ...p, name: 'New name' }));
  expect(onBus()).toBe(true);
  studio().selectTrack(tracks[0]!.id);
  expect(onBus()).toBe(false);
  showBus('verb');
  studio().selectRegions([tracks[1]!.regions[0]!.id], tracks[1]!.id);
  expect(onBus()).toBe(false);
  showBus('verb');
  expect(onBus()).toBe(true);
  studio().edit('Delete bus', (p) => ({ ...p, buses: [] }));
  expect(onBus()).toBe(false);
  studio().undo();
  expect(onBus()).toBe(false);
});

test('in the mixer, pressing the selected strip leaves the bus too, and keeps the chosen clip', () => {
  const clip = tracks[1]!.regions[0]!.id;
  studio().selectRegions([clip], tracks[1]!.id);
  const ui = openBus();
  fire(show(Mixer, {}).get('Keys'), 'onPointerDown');
  expect(/Effects on/.test(ui.text())).toBe(false);
  expect([...studio().selection.regionIds]).toEqual([clip]);
});

test('an edit that changes nothing leaves the song as it was', () => {
  const p = studio().project;
  expect(editChain(p, 'verb', (x) => x)).toBe(p);
  expect(busAsTrack(bus()).effects).toBe(bus().effects);
});

import { afterEach, expect, it } from 'vitest';
import { closeAll, fire, refresh, settle, show } from './dock-kit.ts';
import { addRegion, newMidiRegion, newProject } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { EmptySong } = await import('../src/ui/EmptySong.tsx');
const { TopBar } = await import('../src/ui/TopBar.tsx');
const { db } = await import('../src/ui/session.ts');
const { useApp } = await import('../src/ui/song.ts');
afterEach(closeAll);

const studio = () => useStudio.getState();

it('shows three ways to begin until there is a clip', () => {
  studio().open(newProject());
  const ui = show(EmptySong, { openFiles() {} });
  for (const name of ['Record', 'Drop or choose a file']) ui.get(name);
  fire(ui.get('Add an instrument'), 'onClick');
  const [track] = studio().project.tracks;
  expect(track!.kind).toBe('instrument');
  // A track alone makes no sound yet.
  ui.get('Record');
  studio().edit('Add clip', (p) => addRegion(p, track!.id, newMidiRegion(0, 2, [])));
  refresh();
  expect(ui.find('Record')).toBeUndefined();
});

it('begins, opens and goes back to songs from the song menu', async () => {
  const other = { ...newProject('Waltz'), id: 'waltz' };
  studio().open({ ...newProject('Mine'), id: 'mine' });
  Object.assign(db, {
    list: async () => [{ id: 'mine', name: 'Mine', savedAt: 2 }, { id: 'waltz', name: 'Waltz', savedAt: 1 }],
    load: async () => other, save: async () => {}, lostTakes: async () => [], deleted: async () => ({ songs: [], size: 0 }),
  });
  useApp.setState({ screen: 'studio' });
  const ui = show(TopBar, { openFiles() {} });
  await settle();
  const button = ui.get(/^Song menu/);
  const items = (button.fiber.parent!.props.items as () => MenuItem[])();
  const labels = items.flatMap((i) => (typeof i === 'object' && 'label' in i ? [i.label] : []));
  expect(labels.slice(0, 3)).toEqual(['New song', 'Open…', 'Waltz']);
  expect(labels).not.toContain('Mine');
  (items.find((i) => typeof i === 'object' && 'label' in i && i.label === 'Waltz') as { run(): void }).run();
  await expect.poll(() => studio().project.name).toBe('Waltz');
});

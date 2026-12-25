import { afterEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show } from './dock-kit.ts';
import { newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

const given = vi.hoisted(() => ({ files: [] as File[] }));
vi.mock('../src/ui/files.ts', async (load) => ({ ...await load<object>(), chooseFiles: async () => given.files }));
Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { DropHint } = await import('../src/ui/DropHint.tsx');
const { openNewTrack } = await import('../src/ui/NewTrack.tsx');
const { TopBar } = await import('../src/ui/TopBar.tsx');
const { db, useView } = await import('../src/ui/session.ts');
const { beginning, newSong, useApp } = await import('../src/ui/song.ts');
const { useSounds } = await import('../src/ui/sounds/state.ts');
afterEach(closeAll);

const studio = () => useStudio.getState();

it('asks what the first track is after New song, and leaves an empty song when that is closed', async () => {
  Object.assign(db, { save: async () => {}, list: async () => [], lostTakes: async () => [] });
  beginning.ask = openNewTrack;
  useView.setState({ dockOpen: true });
  const ui = show(DialogHost, {});
  await newSong();
  refresh();
  expect(useView.getState().dockOpen).toBe(false);
  ui.get('New track');
  fire(ui.get('Close'), 'onClick');
  expect(ui.find('New track')).toBeUndefined();
  expect(studio().project.tracks).toEqual([]);
  expect(studio().past).toEqual([]);
});

it('makes the chosen track, selects it and opens its panel', () => {
  const ui = show(DialogHost, {});
  const made = (card: string) => {
    studio().open(newProject());
    openNewTrack();
    refresh();
    fire(ui.all('button').find((b) => new RegExp(`^${card}\\b`).test(b.words))!, 'onClick');
    expect(ui.find('New track'), card).toBeUndefined();
    const [t] = studio().project.tracks;
    expect(studio().selection.trackId, card).toBe(t!.id);
    expect(useView.getState().dockOpen, card).toBe(true);
    return [t!.name, useView.getState().dockTab];
  };
  expect(['Voice or audio', 'Drum machine', 'Guitar', 'Instrument', 'Sampler', 'Bass'].map(made)).toEqual([
    ['Audio', 'sound'], ['Drums', 'clip'], ['Guitar', 'effects'], ['Instrument', 'sound'], ['Sampler', 'sound'], ['Bass', 'effects'],
  ]);
});

it('opens the Sounds panel, which makes tracks itself', () => {
  const ui = show(DialogHost, {});
  for (let i = 0; i < 2; i++) {
    studio().open(newProject());
    openNewTrack();
    refresh();
    fire(ui.all('button').find((b) => /^Sounds\b/.test(b.words))!, 'onClick');
    expect([useSounds.getState().open, studio().project.tracks]).toEqual([true, []]);
  }
});

it('takes a file from the field under the last track', async () => {
  const file = { name: 'loop.wav' } as File;
  given.files = [file];
  studio().open(newProject());
  const opened: File[] = [];
  const ui = show(DropHint, { openFiles: (files: File[]) => void opened.push(...files) });
  const field = ui.get('Drop a loop, or an audio, MIDI or video file');
  const top = () => (attribute(field, 'style') as { top: number }).top;
  const empty = top();
  fire(field, 'onClick');
  await expect.poll(() => opened).toEqual([file]);
  studio().edit('Add track', (p) => ({ ...p, tracks: [newTrack('audio', 'Voice')] }));
  refresh();
  expect(top()).toBe(empty + 72);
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

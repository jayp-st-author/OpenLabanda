import { afterEach, expect, it } from 'vitest';
import { attribute, closeAll, fire, settle, show, Stand } from './dock-kit.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { db } = await import('../src/ui/session.ts');
const { StartScreen } = await import('../src/ui/StartScreen.tsx');
const { useToasts } = await import('../src/ui/toast.ts');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { saveNow, useApp } = await import('../src/ui/song.ts');
const { useStudio } = await import('../src/model/store.ts');
afterEach(closeAll);

interface Song { id: string; name: string; savedAt: number; deletedAt: number }
let kept: Song[] = [{ id: 'a', name: 'Waltz', savedAt: 1, deletedAt: 1 }];
let bin: Song[] = [];
let changed = () => {};
let emptied = 0;
Object.assign(Stand.prototype, { showModal() {}, close() {} });
Object.assign(db, {
  list: async () => kept, deleted: async () => ({ songs: bin, size: 3e6 }),
  bin: async () => { [kept, bin] = [[], kept]; }, unbin: async () => { [kept, bin] = [bin, []]; },
  watch: (f: () => void) => { changed = f; return () => {}; }, emptyDeleted: async () => { emptied++; bin = []; },
});
const later = async () => { await settle(); await settle(); };

it('moves a song to Deleted songs, with undo, and restores it from there', async () => {
  const screen = show(StartScreen, { openFiles: () => {} });
  await later();
  expect(screen.text()).not.toContain('Deleted songs');
  const remove = async () => {
    const menu = screen.get('More for Waltz');
    // The menu's entries are on the component around its button.
    const items = (menu.fiber.parent!.props.items as () => MenuItem[])();
    (items.find((i) => typeof i === 'object' && 'label' in i && i.label === 'Delete') as { run(): void }).run();
    await later();
  };
  await remove();
  expect(screen.text()).toMatch(/Deleted songs\s*\(\s*1\s*\),\s*3 MB/);
  expect(screen.find('More for Waltz')).toBeUndefined();
  useToasts.getState().toasts.at(-1)!.actions![0]!.run();
  await later();
  expect(screen.text()).not.toContain('Deleted songs');

  await remove();
  fire(screen.get('Restore Waltz'), 'onClick');
  await later();
  expect(kept.map((s) => s.name)).toEqual(['Waltz']);
  expect(attribute(screen.get('More for Waltz'), 'aria-label')).toBe('More for Waltz');
});

it('shows what other tabs did, at once and when it is looked at again', async () => {
  let look = () => {};
  Object.assign(document, { visibilityState: 'visible', addEventListener: (type: string, f: () => void) => { if (type === 'visibilitychange') look = f; } });
  const screen = show(StartScreen, { openFiles: () => {} });
  await later();
  [kept, bin] = [[], kept];
  changed();
  await later();
  expect(screen.text()).toContain('Deleted songs');
  [kept, bin] = [bin, []];
  look();
  await later();
  expect(screen.text()).not.toContain('Deleted songs');
});

it('asks before the message about a full disk empties the deleted songs', async () => {
  bin = kept;
  let full = true;
  Object.assign(db, { save: async () => { if (full) throw new Error('No room.'); } });
  const host = show(DialogHost, {});
  useApp.setState({ screen: 'studio' });
  useStudio.getState().edit('Rename song', (p) => ({ ...p, name: 'Other' }));
  await saveNow();
  useToasts.getState().toasts.at(-1)!.actions!.find((a) => a.label === 'Empty deleted songs')!.run();
  await later();
  expect(emptied).toBe(0);
  expect(host.text()).toContain('1 deleted song with its versions and recordings');
  full = false;
  fire(host.get('Delete for good'), 'onClick');
  await expect.poll(() => useApp.getState().save).toBe('saved');
  expect(emptied).toBe(1);
  useApp.setState({ screen: 'start' });
});

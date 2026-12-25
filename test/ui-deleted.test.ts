import { afterEach, expect, it } from 'vitest';
import { attribute, closeAll, fire, settle, show, Stand } from './dock-kit.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { db } = await import('../src/ui/session.ts');
const { Home, useHome } = await import('../src/ui/home/Home.tsx');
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
  fillAbout: async () => {}, list: async () => kept, deleted: async () => ({ songs: bin, size: 3e6 }),
  bin: async () => { [kept, bin] = [[], kept]; }, unbin: async () => { [kept, bin] = [bin, []]; },
  watch: (f: () => void) => { changed = f; return () => {}; }, emptyDeleted: async () => { emptied++; bin = []; },
});
const textIn = (el: Stand): string => el.children.map((x) => x.fiber.props.children).flat().filter((x) => typeof x === 'string').join(' ');
const later = async () => { await settle(); await settle(); };

it('moves a song to Deleted songs, with undo, and restores it from there', async () => {
  const screen = show(Home, { openFiles: () => {} });
  const count = () => screen.all('nav')[0]!.children.map((el) => el.fiber).flatMap((f) => (f.props.className === 'home-count num' ? [f.props.children] : []));
  const view = (name: RegExp) => fire(screen.all('nav')[0]!.children.find((el) => el.fiber.type === 'button' && name.test(textIn(el)))!, 'onClick');
  await later();
  expect(count()).toEqual([]);
  const remove = async () => {
    const menu = screen.get('More for Waltz');
    // The menu's entries are on the component around its button.
    const items = (menu.fiber.parent!.props.items as () => MenuItem[])();
    (items.find((i) => typeof i === 'object' && 'label' in i && i.label === 'Delete') as { run(): void }).run();
    await later();
  };
  await remove();
  expect(count()).toEqual([1]);
  expect(screen.find('More for Waltz')).toBeUndefined();
  useToasts.getState().toasts.at(-1)!.actions![0]!.run();
  await later();
  expect(count()).toEqual([]);

  await remove();
  view(/Deleted songs/);
  expect(screen.text()).toMatch(/They take\s+3 MB,\s+and go for good after\s+30\s+days/);
  fire(screen.get('Restore Waltz'), 'onClick');
  await later();
  expect(kept.map((s) => s.name)).toEqual(['Waltz']);
  expect(screen.text()).toContain('Nothing here.');
  view(/All songs/);
  expect(attribute(screen.get('More for Waltz'), 'aria-label')).toBe('More for Waltz');
});

it('shows what other tabs did, at once and when it is looked at again', async () => {
  let look = () => {};
  Object.assign(document, { visibilityState: 'visible', addEventListener: (type: string, f: () => void) => { if (type === 'visibilitychange') look = f; } });
  const screen = show(Home, { openFiles: () => {} });
  await later();
  screen.get('More for Waltz');
  [kept, bin] = [[], kept];
  changed();
  await later();
  expect(screen.find('More for Waltz')).toBeUndefined();
  [kept, bin] = [bin, []];
  look();
  await later();
  screen.get('More for Waltz');
});

it('empties the deleted songs from their own page, after asking', async () => {
  [kept, bin] = [[], kept];
  useHome.setState({ view: 'deleted' });
  const host = show(DialogHost, {});
  const screen = show(Home, { openFiles: () => {} });
  await later();
  fire(screen.get('Empty deleted songs'), 'onClick');
  expect(emptied).toBe(0);
  fire(host.get('Delete for good'), 'onClick');
  await later();
  expect([emptied, screen.find('Restore Waltz')]).toEqual([1, undefined]);
  emptied = 0;
  kept = [{ id: 'a', name: 'Waltz', savedAt: 1, deletedAt: 1 }];
  useHome.setState({ view: 'all' });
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

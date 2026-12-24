import { afterEach, expect, it } from 'vitest';
import { attribute, closeAll, fire, settle, show } from './dock-kit.ts';
import type { MenuItem } from '../src/ui/controls.tsx';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
const { db } = await import('../src/ui/session.ts');
const { StartScreen } = await import('../src/ui/StartScreen.tsx');
const { useToasts } = await import('../src/ui/toast.ts');
afterEach(closeAll);

interface Song { id: string; name: string; savedAt: number; deletedAt: number }
let kept: Song[] = [{ id: 'a', name: 'Waltz', savedAt: 1, deletedAt: 1 }];
let bin: Song[] = [];
Object.assign(db, {
  list: async () => kept, deleted: async () => ({ songs: bin, size: 3e6 }),
  bin: async () => { [kept, bin] = [[], kept]; }, unbin: async () => { [kept, bin] = [bin, []]; },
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

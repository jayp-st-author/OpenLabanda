/** The open song's address, and the browser's Back and Forward. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeAll, settle } from './dock-kit.ts';
import { newProject } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';

/** A tab's history, as slow to go back as a browser's. */
class Tab {
  entries = [{ hash: '', state: null as unknown }];
  at = 0;
  get state() { return this.entries[this.at]!.state; }
  pushState(state: unknown, _: string, to: string) { this.entries.splice(++this.at, Infinity, { state, hash: hashOf(to) }); }
  replaceState(state: unknown, _: string, to: string) { this.entries[this.at] = { state, hash: hashOf(to) }; }
  private go(by: number) { setTimeout(() => { if (this.entries[this.at + by]) { this.at += by; dispatchEvent(new Event('popstate')); } }); }
  back() { this.go(-1); }
  forward() { this.go(1); }
  type(hash: string) { this.pushState(null, '', hash); dispatchEvent(new Event('popstate')); }
}
const hashOf = (to: string) => /#.*$/.exec(to)?.[0] ?? '';
let tab = new Tab();
Object.defineProperty(globalThis, 'history', { configurable: true, get: () => tab });
Object.assign(globalThis, { location: { origin: '', pathname: '/studio/', search: '', get hash() { return tab.entries[tab.at]!.hash; } } });

const settings = vi.hoisted(() => ({ online: true }));
vi.mock('../src/online/config.ts', async (real) => ({ ...await real<object>(), get onlineAvailable() { return settings.online; } }));

vi.mock('../src/ui/dialogs/ask.tsx', async (real) => ({ ...await real<object>(), closeDialog: vi.fn() }));

const { closeDialog } = await import('../src/ui/dialogs/ask.tsx');
const { db, player } = await import('../src/ui/session.ts');
const { closeSong, newSong, openSaved, useApp } = await import('../src/ui/song.ts');
const { useStudio } = await import('../src/model/store.ts');
const { openAddress, showBand, useBand, watchAddress } = await import('../src/ui/home/address.ts');

const disk = new Map<string, Project>();
let expired = 0;
let full = false;
Object.assign(db, {
  save: async (p: Project) => { if (full) throw new Error('No room.'); disk.set(p.id, p); }, load: async (id: string) => disk.get(id)!,
  list: async () => [...disk.values()].map(({ id, name }) => ({ id, name, savedAt: 0 })), deleted: async () => ({ songs: [], size: 0 }),
  lostTakes: async () => [], collect: async () => {}, expireDeleted: async () => { expired++; },
});
/** Which song is open, and what the address and the entries below it say. */
const now = () => [useApp.getState().screen === 'studio' ? useStudio.getState().project.id : null, ...tab.entries.slice(0, tab.at + 1).map((e) => e.hash).reverse()];
const quiet = async () => { await new Promise((r) => { setTimeout(r, 30); }); await settle(); };
let off = () => {};
beforeEach(() => {
  tab = new Tab();
  full = false;
  settings.online = true;
  useBand.setState({ id: null });
  disk.clear();
  for (const id of ['a', 'b']) disk.set(id, { ...newProject(id), id });
  useApp.setState({ screen: 'start', notice: '', save: 'saved' });
  off = watchAddress();
});
afterEach(() => { off(); closeAll(); });

it('starts with the Library, and clears out old deleted songs', async () => {
  expired = 0;
  localStorage.setItem('openlab:last', 'a');
  await openAddress();
  expect([now(), expired]).toEqual([[null, ''], 1]);
});

it('opening adds an entry, closing goes back, and Back and Forward do the same', async () => {
  await openSaved('a');
  expect(now()).toEqual(['a', '#song/a', '']);
  await closeSong();
  await quiet();
  expect(now()).toEqual([null, '']);
  tab.forward();
  await quiet();
  expect(now()).toEqual(['a', '#song/a', '']);
  tab.back();
  await quiet();
  expect(now()).toEqual([null, '']);
  // From one song straight to another there is still only the Library below.
  await openSaved('a');
  await openSaved('b');
  expect(now()).toEqual(['b', '#song/b', '']);
  // Closed and another opened before the browser is back.
  await closeSong();
  await openSaved('a');
  await quiet();
  expect(now()).toEqual(['a', '#song/a', '']);
});

it('Back takes an open dialog away together with its song', async () => {
  await openSaved('a');
  await quiet();
  vi.mocked(closeDialog).mockClear();
  tab.back();
  await quiet();
  expect(now()[0]).toBeNull();
  expect(closeDialog).toHaveBeenCalled();
});

it('Back does not leave a song that can\'t be saved', async () => {
  await newSong();
  const { id } = useStudio.getState().project;
  full = true;
  useStudio.getState().edit('Rename song', (p) => ({ ...p, name: 'Other' }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  tab.back();
  // Only after the second try.
  await vi.waitFor(() => expect(now()).toEqual([id, `#song/${id}`, '']));
  vi.mocked(console.error).mockRestore();
});

it('a reload opens the song again, once, and an address from elsewhere gets the Library below it', async () => {
  tab.entries = [{ hash: '', state: null }, { hash: '#song/a', state: { library: true } }];
  tab.at = 1;
  await openAddress();
  expect(now()).toEqual(['a', '#song/a', '']);
  await closeSong();
  await quiet();
  tab = new Tab();
  tab.entries = [{ hash: '#song/b', state: null }];
  await openAddress();
  expect(now()).toEqual(['b', '#song/b', '']);
});

it('says so when the address knows a song that isn\'t here', async () => {
  tab.entries = [{ hash: '#song/%zz', state: null }];
  await openAddress();
  await quiet();
  expect(now()).toEqual([null, '']);
  expect(useApp.getState().notice).toContain('isn\'t in your Library');
  // Typed while a song is open, that one stays.
  await openSaved('a');
  expect(useApp.getState().notice).toBe('');
  tab.type('#song/nobody');
  await quiet();
  expect(now().slice(0, 2)).toEqual(['a', '#song/a']);
});

it('leaves other addresses to others', async () => {
  await openSaved('a');
  tab.type('#invite=code');
  await quiet();
  // It is still there for them to read, because they hear of it a moment later.
  expect([useApp.getState().screen, location.hash]).toEqual(['studio', '#invite=code']);
});

const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
const band = () => [useBand.getState().id, ...now()];

it('a band\'s page has an address, and a song opened from it leads back to it', async () => {
  showBand(one);
  expect(band()).toEqual([one, null, `#band/${one}`, '']);
  showBand(two);
  expect(band()).toEqual([two, null, `#band/${two}`, '']);
  tab.back(); await quiet();
  expect(band()).toEqual([null, null, '']);
  tab.forward(); await quiet();
  expect(band()).toEqual([two, null, `#band/${two}`, '']);
  await openSaved('a');
  expect(band()).toEqual([two, 'a', '#song/a', `#band/${two}`, '']);
  tab.back(); await quiet();
  expect(band()).toEqual([two, null, `#band/${two}`, '']);
  tab.forward(); await quiet();
  await closeSong(); await quiet();
  expect(band()).toEqual([two, null, `#band/${two}`, '']);
  // One of the Library's own lists.
  showBand(null); await quiet();
  expect(band()).toEqual([null, null, '']);
});

it('a reload shows the band again, also below a song', async () => {
  tab.entries = [{ hash: `#band/${one}`, state: null }];
  await openAddress();
  expect(band()).toEqual([one, null, `#band/${one}`, '']);
  await openSaved('a');
  useBand.setState({ id: null });
  await openAddress();
  await closeSong(); await quiet();
  expect(band()).toEqual([one, null, `#band/${one}`, '']);
});

it('without the online settings a band\'s address means nothing', async () => {
  settings.online = false;
  tab.entries = [{ hash: `#band/${one}`, state: null }];
  await openAddress();
  expect(band()).toEqual([null, null, `#band/${one}`]);
});

it('goes back while the sounds of a song are still being read', async () => {
  const slow = vi.spyOn(player, 'setProject').mockImplementation(() => new Promise(() => {}));
  tab.type('#song/b');
  await quiet();
  expect(now()[0]).toBe('b');
  tab.back();
  await quiet();
  expect(now()).toEqual([null, '']);
  slow.mockRestore();
});

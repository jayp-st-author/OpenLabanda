/** The studio's side of a whole library, as people see it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, focused, refresh, settle, show, Stand } from './dock-kit.ts';
import { newProject } from '../src/model/ops.ts';
import type { Original } from '../src/storage/db.ts';
import { FakeDb } from './fixtures/fake-db.ts';
import { twoTabs } from './fixtures/two-tabs.ts';

Object.assign(globalThis, { location: { origin: '', pathname: '' } });
Object.assign(Stand.prototype, { showModal() {}, close() {} });
const { db } = await import('../src/ui/session.ts');
const { closeDialog, DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { Home } = await import('../src/ui/home/Home.tsx');
const { LibraryScreen, receiveSongs } = await import('../src/ui/library.tsx');
const { useApp } = await import('../src/ui/song.ts');

const BANDLAB = 'https://www.bandlab.com';
const songs = ['One', 'Two', 'Three'].map((title, i) => ({ revisionId: `made-up-${i}`, title }));
beforeEach(() => {
  // The online part has a database of its own.
  const all = new Map<string, FakeDb>();
  vi.stubGlobal('indexedDB', { open: (name: string, version: number) => {
    if (!all.has(name)) all.set(name, new FakeDb());
    return all.get(name)!.factory().open(name, version);
  } });
  vi.stubGlobal('navigator', undefined);
  Object.assign(db, { db: null });
  localStorage.removeItem('openlab:library');
  useApp.setState({ library: null, notice: '', busy: null, screen: 'start' });
});
afterEach(() => { closeAll(); vi.restoreAllMocks(); });

/** The studio's tab with BandLab's behind it, which says what a test tells it to. */
function open() {
  const t = twoTabs();
  const addresses: string[] = [];
  const win = Object.assign(t.openlab.self, { location: { pathname: '/studio/', search: '' }, history: { replaceState: (_: unknown, __: string, to: string) => addresses.push(to) } });
  const done = receiveSongs(win as unknown as Window);
  const heard = (type: string) => t.log.filter(({ data }) => data.type === type).length;
  return { t, done, addresses, heard, say: (data: object) => t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...data }) };
}
const manifest = { format: 'openlab-bandlab-export', version: 1, title: 'x' };
const later = async () => { await new Promise((r) => setTimeout(r, 30)); await settle(); };
const states = (screen: ReturnType<typeof show>) => screen.all('li').map((li) => attribute(li, 'className'));

it('shows each song\'s state, speaks once for a song, and ends with what is here', async () => {
  const p = open();
  const screen = show(LibraryScreen, {});
  expect(p.addresses).toEqual(['/studio/']);
  expect(screen.text()).toContain('Waiting for BandLab\'s tab');
  expect(focused.el, 'the heading').toBe(screen.get('Bringing your songs over'));
  p.say({ type: 'library', songs });
  await expect.poll(() => p.heard('have')).toBe(1);
  await later();
  expect(states(screen)).toEqual(['waiting', 'waiting', 'waiting']);
  p.say({ type: 'begin', revisionId: 'made-up-0', part: 'project', manifest, revision: { name: 'One' }, total: 2 });
  p.say({ type: 'file', path: 'samples/a.wav', blob: new Blob(['x']) });
  await later();
  expect(states(screen)).toEqual(['coming', 'waiting', 'waiting']);
  const [status, ...others] = screen.all('[role=status]');
  expect([status!.fiber.props.children, others.length]).toEqual(['Song 1 of 3: One', 0]);
  expect(attribute(screen.all('[role=progressbar]')[0]!, 'aria-valuenow')).toBe(8);
  expect(attribute(screen.all('a')[0]!, 'target')).toBe('_blank');
  p.say({ type: 'end', problems: [], files: { samples: { a: 'samples/a.wav' }, renders: {}, mixdown: null } });
  await expect.poll(() => p.heard('saved')).toBe(1);
  await expect.poll(() => useApp.getState().library!.songs[0]!.state).toBe('ready');
  // The second couldn't be read, so the third is next.
  p.say({ type: 'begin', revisionId: 'made-up-2', part: 'project', manifest, revision: { name: 'Three' }, total: 1 });
  await later();
  expect(states(screen)).toEqual(['ready', 'failed', 'coming']);
  p.say({ type: 'end', problems: [], files: {} });
  await expect.poll(() => p.heard('saved')).toBe(2);
  p.say({ type: 'library-end', stopped: null, failed: [{ revisionId: 'made-up-1', title: 'Two', reason: 'It is gone.' }] });
  await p.done;
  await later();
  expect(screen.text()).toContain('2 of 3 songs are here');
  expect(screen.text()).toMatch(/Two\s+Needs another try\s+It is gone\./);
  expect(focused.el).toBe(screen.get('2 of 3 songs are here'));
  fire(screen.get('Show my songs'), 'onClick');
  expect(screen.text()).toBe('');
  const start = show(Home, { openFiles: () => {} });
  await later();
  expect([start.find('One') && start.find('Three') && true, start.text().includes('go on')]).toEqual([true, false]);
});

it('stops, and the Library says how far it came until that is dismissed', async () => {
  const p = open();
  const screen = show(LibraryScreen, {});
  p.say({ type: 'library', songs });
  await expect.poll(() => p.heard('have')).toBe(1);
  p.say({ type: 'begin', revisionId: 'made-up-0', part: 'project', manifest, revision: {}, total: 1 });
  p.say({ type: 'end', problems: [], files: {} });
  await expect.poll(() => p.heard('saved')).toBe(1);
  await settle();
  fire(screen.get('Stop'), 'onClick');
  await p.done;
  expect(p.t.log.at(-1)!.data.type).toBe('cancel');
  expect(useApp.getState()).toMatchObject({ library: null, notice: '' });
  const line = '1 of 3 songs is here. Press the bookmark on bandlab.com again to go on.';
  const start = show(Home, { openFiles: () => {} });
  await expect.poll(async () => { await later(); return start.text(); }).toContain(line);
  fire(start.get('Dismiss'), 'onClick');
  expect(start.text()).not.toContain('go on');
  start.close();
  const next = show(Home, { openFiles: () => {} });
  await later();
  expect(next.text()).not.toContain('go on');
});

it('after a stop in the second round it says that only BandLab\'s sound is missing', async () => {
  localStorage.setItem('openlab:library', JSON.stringify(songs.map((s) => s.revisionId)));
  const original = { revision: new Blob(['{}']), manifest: {}, files: {}, received: 'x', madeAt: 1, due: false };
  vi.spyOn(db, 'originals').mockImplementation(async () => songs.map((s, i) => ({ ...original, ...s, project: `p${i}`, done: i ? 'project' : 'all' }) as Original));
  const start = show(Home, { openFiles: () => {} });
  await later();
  expect(start.text()).toContain('All songs are here, but 2 of 3 still lack BandLab\'s sound of their tracks. Press the bookmark');
});

/** Songs that came over just before the studio was closed. */
async function waiting(titles: string[], broken = '') {
  for (const [i, title] of titles.entries()) {
    await db.changeOriginal(`made-up-${i}`, () => ({
      revisionId: `made-up-${i}`, title, revision: new Blob([JSON.stringify({ name: title })]), manifest: title === broken ? {} : manifest,
      files: {}, received: 'x', done: 'project', due: true, project: null, madeAt: null,
    }));
  }
}

it('makes the songs that came over but weren\'t made, and says which it can\'t', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await waiting(['One', 'Two', 'Three'], 'Two');
  const start = show(Home, { openFiles: () => {} });
  const seen = new Set<string>();
  await expect.poll(async () => { await later(); seen.add(start.text()); return start.text(); }, { interval: 1 }).toContain('1 song from BandLab could not be opened: Two. It is kept');
  expect((await db.list()).map((s) => s.name).sort()).toEqual(['One', 'Three']);
  expect([start.find('One') && start.find('Three') && true, start.text().includes('Getting your songs')]).toEqual([true, false]);
  expect((await db.unmade()).map((o) => o.title), 'for next time').toEqual(['Two']);
});

it('makes them one at a time, and pauses until somebody goes on', async () => {
  await waiting(['One', 'Two', 'Three']);
  let open = () => {};
  const gate = new Promise<void>((r) => { open = r; });
  const save = db.saveMade.bind(db);
  const begun: string[] = [];
  db.saveMade = async (project, original) => { begun.push(original.title); await gate; return save(project, original); };
  try {
    const start = show(Home, { openFiles: () => {} });
    await expect.poll(async () => { await later(); return start.text(); }).toContain('Getting your songs from BandLab ready, 1 of 3: One');
    await expect.poll(() => begun).toEqual(['One']);
    fire(start.get('Pause'), 'onClick');
    open();
    await expect.poll(async () => (await db.list()).length).toBe(1);
    await later();
    expect(begun, 'the one it was at is finished').toEqual(['One']);
    expect(start.text()).toMatch(/songs from BandLab are here but not ready yet/);
    // Also after a look at a song.
    start.close();
    const next = show(Home, { openFiles: () => {} });
    await expect.poll(async () => { await later(); return next.text(); }).toContain('2 songs from BandLab are here but not ready yet.');
    fire(next.get('Go on'), 'onClick');
    await expect.poll(async () => (await db.list()).length).toBe(3);
    await expect.poll(async () => { await later(); return next.text(); }).not.toContain('from BandLab ready');
    expect(begun).toEqual(['One', 'Two', 'Three']);
  } finally { db.saveMade = save; }
});

it('says which songs aren\'t ready, and deletes what came of one, but never offers that for a song that is', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await waiting(['One', 'Two', 'Three'], 'Two');
  await db.changeOriginal('made-up-2', (now) => ({ ...now!, due: false, done: 'no', files: { 'samples/a.wav': 'a' } }), { id: 'a', blob: new Blob([new Uint8Array(3e6)]) });
  localStorage.setItem('openlab:library', '["made-up-0","made-up-1","made-up-2"]');
  const dialog = show(DialogHost, {});
  const start = show(Home, { openFiles: () => {} });
  await expect.poll(async () => { await later(); return start.text(); }).toMatch(/could not be opened: Two\.[^]*1 of 3 songs is here\.[^]*2 songs from BandLab aren't ready/);
  const offers = () => start.all('button').map((b) => String(attribute(b, 'aria-label'))).filter((l) => l.startsWith('Delete what'));
  expect(offers()).toEqual(['Delete what came over of Two', 'Delete what came over of Three']);
  fire(start.all('button').find((b) => attribute(b, 'aria-label') === 'Delete what came over of Three')!, 'onClick');
  expect(dialog.text()).toMatch(/What came over of "Three" will be gone from this browser\. That frees 3 MB\./);
  fire(dialog.get('Cancel'), 'onClick');
  expect(await db.originals()).toHaveLength(3);
  fire(start.get('Delete what came over of all 2'), 'onClick');
  expect(dialog.text()).toContain('What came over of 2 songs');
  fire(dialog.get('Delete what came over'), 'onClick');
  await expect.poll(async () => (await db.originals()).map((o) => o.title)).toEqual(['One']);
  await expect.poll(async () => { await later(); return start.text(); }).not.toMatch(/ready|could not be opened/);
  expect(start.text()).toContain('All songs are here, but 1 of 1 still lack');
  expect([await db.asset('a'), (await db.list()).length]).toEqual([undefined, 1]);
});

it('while another tab brings songs over, it says only that', async () => {
  let done = () => {};
  const over = new Promise<void>((r) => { done = r; });
  let held = [{ name: 'openlab-library', clientId: 'other' }];
  const request = async (name: string, options: unknown, work = options as (lock?: object) => unknown) => {
    if (name === 'openlab-library') await over;
    return work({});
  };
  vi.stubGlobal('navigator', { locks: { request, query: async () => ({ held, pending: [] }) } });
  await waiting(['One']);
  localStorage.setItem('openlab:library', '["made-up-0","made-up-1"]');
  const start = show(Home, { openFiles: () => {} });
  await expect.poll(async () => { await later(); return start.text(); }).toContain('Your songs from BandLab are coming over in another tab.');
  expect(start.text()).not.toMatch(/Press the bookmark|ready/);
  expect(await db.list()).toEqual([]);
  held = [];
  done();
  await expect.poll(async () => { await later(); return start.text(); }).toContain('1 of 2 songs is here. Press the bookmark');
  expect(start.text()).not.toContain('in another tab');
});

it('offers to bring BandLab songs under one name: in the list, in the Import menu, and beside New song while there are no songs', async () => {
  const BRING = 'Bring my BandLab songs';
  const dialog = show(DialogHost, {});
  const start = show(Home, { openFiles: () => {} });
  const called = (s: typeof start) => s.all('button').filter((b) => b.words === BRING);
  const inList = (s: typeof start) => s.all('nav')[0]!.children.filter((el) => el.matches('button')).map((el) => el.words).slice(-3);
  await expect.poll(async () => { await later(); return called(start).length; }).toBe(2);
  expect(inList(start)).toEqual(['Deleted songs', BRING, 'Voice training']);
  const all = start.all('button');
  expect(all.indexOf(start.get('New song')) - all.indexOf(called(start)[1]!)).toBe(1);
  for (const button of called(start)) {
    fire(button, 'onClick');
    expect(dialog.all('dialog').length).toBe(1);
    expect(dialog.text()).toContain(BRING);
    closeDialog(); refresh();
  }
  await db.save(newProject('One'));
  start.close();
  const next = show(Home, { openFiles: () => {} });
  await expect.poll(async () => { await later(); return next.text(); }).toContain('One');
  expect([called(next).length, inList(next)]).toEqual([1, ['Deleted songs', BRING, 'Voice training']]);
  const items = (next.get('Import').fiber.parent!.props.items as () => { label: string }[])();
  expect(items.map((i) => i.label)).toEqual([BRING, 'Open a file', 'Master finished files']);
});

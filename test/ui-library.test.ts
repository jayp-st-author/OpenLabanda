/** The studio's side of a whole library, as people see it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, focused, refresh, settle, show, Stand } from './dock-kit.ts';
import { newProject } from '../src/model/ops.ts';
import type { Original } from '../src/storage/db.ts';
import { FakeDb } from './fixtures/fake-db.ts';
import { twoTabs } from './fixtures/two-tabs.ts';

const { locks } = navigator;
Object.assign(globalThis, { location: { origin: '', pathname: '' } });
Object.assign(Stand.prototype, { showModal() {}, close() {} });
const { db } = await import('../src/ui/session.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { closeDialog, DialogHost } = await import('../src/ui/dialogs/ask.tsx');
const { Home } = await import('../src/ui/home/Home.tsx');
const { LibraryStrip, openBandlab, receiveSongs } = await import('../src/ui/library.tsx');
const { closeSong, openSaved, sharing, useApp } = await import('../src/ui/song.ts');
const { bringSongs } = await import('../src/ui/dialogs/ImportDialogs.tsx');
const strip = () => show(LibraryStrip, { showBookmark() {} });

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
  for (const key of ['library', 'brought', 'deleted']) localStorage.removeItem(`openlab:${key}`);
  useApp.setState({ library: null, asking: null, notice: '', busy: null, screen: 'start' });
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
const states = () => useApp.getState().library!.songs.map((s) => s.state);

it('shows how far it is in one strip, speaks once for a song, and ends with what is here and what isn\'t', async () => {
  const p = open();
  const screen = strip();
  expect(p.addresses).toEqual(['/studio/']);
  expect(screen.text()).toContain('Waiting for BandLab\'s tab');
  p.say({ type: 'library', songs });
  await expect.poll(() => p.heard('have')).toBe(1);
  await later();
  expect(states()).toEqual(['waiting', 'waiting', 'waiting']);
  p.say({ type: 'begin', revisionId: 'made-up-0', part: 'project', manifest, revision: { name: 'One' }, total: 2 });
  p.say({ type: 'file', path: 'samples/a.wav', blob: new Blob(['x']) });
  await later();
  expect(states()).toEqual(['coming', 'waiting', 'waiting']);
  const [status, ...others] = screen.all('[role=status]');
  expect([status!.fiber.props.children, others.length]).toEqual(['0 of 3 songs: One', 0]);
  expect(attribute(screen.all('[role=progressbar]')[0]!, 'aria-valuenow')).toBe(8);
  p.say({ type: 'end', problems: [], files: { samples: { a: 'samples/a.wav' }, renders: {}, mixdown: null } });
  await expect.poll(() => p.heard('saved')).toBe(1);
  await expect.poll(() => useApp.getState().library!.songs[0]!.state).toBe('ready');
  // The second couldn't be read, so the third is next.
  p.say({ type: 'begin', revisionId: 'made-up-2', part: 'project', manifest, revision: { name: 'Three' }, total: 1 });
  await later();
  expect(states()).toEqual(['ready', 'failed', 'coming']);
  expect(screen.text()).toContain('1 of 3 songs: Three');
  p.say({ type: 'end', problems: [], files: {} });
  await expect.poll(() => p.heard('saved')).toBe(2);
  p.say({ type: 'library-end', stopped: null, failed: [{ revisionId: 'made-up-1', title: 'Two', reason: 'It is gone.' }] });
  await p.done;
  await later();
  expect(screen.text()).toContain('2 of 3 songs are here');
  expect(screen.text()).toMatch(/Two\s+Needs another try\s+It is gone\./);
  expect(screen.text()).toContain('1 song to look at');
  fire(screen.get('Close'), 'onClick');
  expect(screen.text()).toBe('');
  const start = show(Home, { openFiles: () => {} });
  await later();
  expect([start.find('One') && start.find('Three') && true, start.text().includes('go on')]).toEqual([true, false]);
});

it('Stop leaves assembly for later while recording and hides the extra Bring button during transfer', async () => {
  const { useTransportState, useView } = await import('../src/ui/session.ts');
  useTransportState.setState({ recording: true });
  useView.setState({ size: 'phone' });
  try {
    const p = open();
    const home = show(Home, { openFiles: () => {} });
    p.say({ type: 'library', songs });
    await expect.poll(() => p.heard('have')).toBe(1);
    send(p, 0);
    await expect.poll(() => p.heard('saved')).toBe(1);
    await later();
    expect(home.text()).not.toContain('Bring my BandLab songs');
    useApp.getState().library!.stop();
    await p.done;
    expect(useApp.getState().library).toBeNull();
    expect((await db.unmade()).map((s) => s.revisionId)).toEqual(['made-up-0']);
  } finally {
    useTransportState.setState({ recording: false });
    useView.setState({ size: 'wide' });
  }
});

it('stops, and the Library says how far it came until that is dismissed', async () => {
  const p = open();
  const screen = strip();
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

it('offers to bring BandLab songs under one name: in the list and in the Import menu, and the first page begins with New song', async () => {
  const BRING = 'Bring my BandLab songs';
  const dialog = show(DialogHost, {});
  const start = show(Home, { openFiles: () => {} });
  const called = (s: typeof start) => s.all('button').filter((b) => b.words === BRING);
  const inList = (s: typeof start) => s.all('nav')[0]!.children.filter((el) => el.matches('button')).map((el) => el.words).slice(-3);
  await expect.poll(async () => { await later(); return start.text(); }).toContain('Make music in your browser');
  expect(inList(start)).toEqual(['Deleted songs', BRING, 'Voice training']);
  const all = start.all('button').map((b) => b.words);
  expect([called(start).length, all.filter((x) => x === 'New song').length]).toEqual([1, 1]);
  expect(all.indexOf('New song')).toBeLessThan(all.indexOf('Open BandLab'));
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

/** The studio with BandLab's tab opened from it. */
function opened() {
  const t = twoTabs();
  const addresses: string[] = [];
  const win = Object.assign(t.openlab.self, { opener: null, open: (to: string) => { addresses.push(to); return t.bandlabHandle; } }) as unknown as Window;
  const heard = (type: string) => t.log.filter(({ data }) => data.type === type).length;
  const say = (data: object) => t.openlab.hear(t.bandlabHandle, BANDLAB, { openlab: 1, ...data });
  return { t, win, addresses, heard, say };
}
const send = (p: Pick<ReturnType<typeof opened>, 'say'>, n: number) => {
  p.say({ type: 'begin', revisionId: `made-up-${n}`, part: 'project', manifest, revision: { name: songs[n]!.title }, total: 1 });
  p.say({ type: 'end', problems: [], files: {} });
};

it('opens BandLab, waits for the bookmark there, and brings songs in while one of them is open', async () => {
  vi.stubGlobal('navigator', {});
  const p = opened();
  const start = show(Home, { openFiles: () => {} });
  const over = openBandlab(p.win);
  expect(p.addresses).toEqual(['https://www.bandlab.com/library/projects/recent']);
  await later();
  expect(start.text()).toContain('Press the bookmark in BandLab\'s tab. Everything else happens by itself.');
  expect(start.find('Show the bookmark') && start.find('Cancel') && true).toBe(true);
  p.say({ type: 'hello' });
  await expect.poll(() => p.heard('ready')).toBe(1);
  p.say({ type: 'library', auto: true, songs });
  await expect.poll(() => p.heard('have')).toBe(1);
  send(p, 0);
  await expect.poll(async () => { await later(); return start.all('button').some((b) => b.words.startsWith('One')); }).toBe(true);
  await openSaved((await db.list())[0]!.id);
  expect(useApp.getState().screen).toBe('studio');
  send(p, 1);
  await expect.poll(() => p.heard('saved')).toBe(2);
  expect(p.heard('cancel')).toBe(0);
  await closeSong();
  send(p, 2);
  await expect.poll(() => p.heard('saved')).toBe(3);
  p.say({ type: 'library-end', stopped: null, failed: [] });
  await over;
  await later();
  expect((await db.list()).map((s) => s.name).sort()).toEqual(['One', 'Three', 'Two']);
  expect(start.text()).toContain('3 songs came over from BandLab.');
  expect(localStorage.getItem('openlab:brought')).not.toBeNull();

  // The next time only what is new counts.
  const next = opened();
  void openBandlab(next.win);
  await later();
  next.say({ type: 'hello' });
  await expect.poll(() => next.heard('ready')).toBe(1);
  next.say({ type: 'library', auto: true, songs: [{ revisionId: 'made-up-9', title: 'Nine' }, ...songs] });
  await expect.poll(async () => { await later(); return start.text(); }).toContain('1 new song, the others are here already.');
  fire(start.get('Stop'), 'onClick');
  await expect.poll(() => next.heard('cancel')).toBe(1);
});

it('waits again when BandLab\'s tab goes to another page, and says so when it is gone', async () => {
  const p = opened();
  const screen = strip();
  void openBandlab(p.win);
  await later();
  p.say({ type: 'hello' });
  await expect.poll(() => p.heard('go')).toBe(1);
  await expect.poll(() => p.heard('ready')).toBe(1);
  p.say({ type: 'cancel', why: 'left' });
  await expect.poll(async () => { await later(); return screen.text(); }).toContain('Press the bookmark');
  p.say({ type: 'hello' });
  await expect.poll(() => p.heard('go')).toBe(2);
  await expect.poll(() => p.heard('ready')).toBe(2);
  p.say({ type: 'cancel', why: 'left' });
  await later();
  p.t.bandlab.self.closed = true;
  p.t.openlab.tick();
  await later();
  expect(screen.text()).toContain('BandLab\'s tab was closed');
  fire(screen.get('Close'), 'onClick');
  expect(screen.text()).toBe('');
});

it('answers another press in BandLab\'s tab on every screen for as long as that tab is there', async () => {
  vi.stubGlobal('navigator', {});
  const p = opened();
  const screen = strip();
  void openBandlab(p.win);
  await later();
  /** One round, which finds these songs. */
  const round = async (n: number, numbers: number[]) => {
    p.say({ type: 'hello', quiet: false });
    await expect.poll(() => p.heard('go')).toBe(n);
    await expect.poll(() => p.heard('ready')).toBe(n);
    p.say({ type: 'library', auto: true, songs: numbers.map((i) => songs[i]) });
    await expect.poll(() => p.heard('have')).toBe(n);
  };
  const end = async () => {
    p.say({ type: 'library-end', stopped: null, failed: [] });
    await expect.poll(() => useApp.getState().library?.isOver).toBe(true);
  };
  await round(1, [0]);
  send(p, 0);
  await end();
  // The extension greets on every page that loads, and nobody asked for more.
  p.say({ type: 'hello', quiet: true });
  await later();
  expect([p.heard('go'), useApp.getState().asking]).toEqual([1, null]);

  await openSaved((await db.list())[0]!.id);
  await round(2, [1, 0]);
  p.say({ type: 'hello', quiet: false });
  await later();
  expect(p.heard('go'), 'one at a time').toBe(2);
  send(p, 1);
  await end();
  expect([useApp.getState().screen, (await db.list()).map((s) => s.name).sort()]).toEqual(['studio', ['One', 'Two']]);
  await closeSong();

  // Also after Stop, and after Cancel while it waited.
  await round(3, [2]);
  await later();
  fire(screen.get('Stop'), 'onClick');
  await expect.poll(() => useApp.getState().library).toBeNull();
  await round(4, [2]);
  p.say({ type: 'cancel', why: 'left' });
  await expect.poll(async () => { await later(); return screen.text(); }).toContain('Press the bookmark');
  fire(screen.get('Cancel'), 'onClick');
  p.say({ type: 'hello', quiet: true });
  await later();
  expect(p.heard('go')).toBe(4);
  await round(5, [2]);
  await end();

  p.t.bandlab.self.closed = true;
  p.t.openlab.tick();
  await later();
  expect([useApp.getState().asking, p.t.openlab.isQuiet()], 'nothing to say about it').toEqual([null, true]);
});

it('shows the bookmark first, and goes straight to BandLab once something came over with it', async () => {
  const open = vi.fn(() => null);
  Object.assign(globalThis, { open });
  const dialog = show(DialogHost, {});
  bringSongs();
  refresh();
  expect([open.mock.calls.length, dialog.text().includes('Use files instead')]).toEqual([0, true]);
  closeDialog();
  localStorage.setItem('openlab:brought', '1');
  bringSongs();
  refresh();
  expect([open.mock.calls.length, dialog.text(), useApp.getState().asking]).toEqual([1, '', null]);
});

it('a full localStorage costs no song', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  const p = open();
  p.say({ type: 'library', songs: [songs[0]] });
  await expect.poll(() => p.heard('have')).toBe(1);
  p.say({ type: 'begin', revisionId: 'made-up-0', part: 'project', manifest, revision: { name: 'One' }, total: 1 });
  p.say({ type: 'end', problems: [], files: {} });
  await expect.poll(() => p.heard('saved')).toBe(1);
  p.say({ type: 'library-end', stopped: null, failed: [] });
  await p.done;
  expect(set).toHaveBeenCalled();
  expect([(await db.list()).map((s) => s.name), useApp.getState().library!.isOver]).toEqual([['One'], true]);
});

it('hears the bookmark at once, whatever a newer version of the studio is doing', async () => {
  vi.stubGlobal('navigator', { serviceWorker: { controller: {}, getRegistration: () => new Promise(() => {}) } });
  const p = opened();
  void openBandlab(p.win);
  p.say({ type: 'hello' });
  await expect.poll(() => p.heard('go')).toBe(1);
  await expect.poll(() => p.heard('ready')).toBe(1);
  p.say({ type: 'cancel' });
  await expect.poll(() => useApp.getState().notice).toContain('stopped in BandLab');
});

it('a song that is being opened isn\'t replaced, and one that is being replaced opens as it is then', async () => {
  vi.stubGlobal('navigator', { locks });
  await waiting(['One']);
  const make = async (name: string) => {
    const original = (await db.original('made-up-0'))!;
    await db.saveMade({ ...newProject(name), id: original.project ?? 'the-song', masterVolume: 0.5 }, original);
  };
  await make('One');
  const load = vi.spyOn(db, 'load');
  const volume = async () => (await db.load('the-song')).masterVolume;
  const again = async (masterVolume: number) => {
    const original = (await db.original('made-up-0'))!;
    await db.saveMade({ ...await db.load('the-song'), masterVolume }, original);
  };
  // Read, but not on the screen yet.
  const online = vi.spyOn(sharing, 'load').mockImplementation(async () => { await again(0.6); return null; });
  await openSaved('the-song');
  expect(await volume()).toBe(0.5);
  await closeSong();
  online.mockResolvedValue(null);
  await again(0.7);
  expect(await volume(), 'closed, so it is free').toBe(0.7);

  let done = () => {};
  const over = locks.request('openlab-song-the-song', { mode: 'shared' }, () => new Promise<void>((r) => { done = r; }));
  load.mockClear();
  useToasts.setState({ toasts: [] });
  const [first, second] = [openSaved('the-song'), openSaved('the-song')];
  await new Promise((r) => setTimeout(r, 30));
  expect(load).not.toHaveBeenCalled();
  done();
  await Promise.all([over, first, second]);
  expect([useApp.getState().screen, useToasts.getState().toasts.map((t) => t.text)]).toEqual(['studio', []]);
  await closeSong();
  expect((await locks.query()).held!.filter((l) => l.name!.startsWith('openlab-song'))).toEqual([]);
});

it('the focus on Stop goes to Close or into the Library at the end, and is left alone elsewhere', async () => {
  const main = vi.fn();
  vi.spyOn(document, 'querySelector').mockImplementation(() => ({ focus: main }) as never);
  const screen = strip();
  const run = async (end: object) => {
    const p = open();
    p.say({ type: 'library', songs: [songs[0]] });
    await expect.poll(() => p.heard('have')).toBe(1);
    await later();
    screen.get('Stop').focus();
    p.say(end);
    await p.done;
    await later();
  };
  await run({ type: 'library-end', stopped: null, failed: [] });
  expect([focused.el?.words, main.mock.calls.length]).toEqual(['Close', 0]);
  await run({ type: 'library-end', stopped: 'BandLab is out.', failed: [] });
  expect(main).toHaveBeenCalledTimes(1);

  const p = open();
  p.say({ type: 'library', songs: [songs[0]] });
  await expect.poll(() => p.heard('have')).toBe(1);
  p.say({ type: 'library-end', stopped: 'BandLab is out.', failed: [] });
  await p.done;
  expect(main).toHaveBeenCalledTimes(1);
});

it('"Go on" after a stop opens BandLab', async () => {
  const open = vi.fn(() => null);
  Object.assign(globalThis, { open });
  localStorage.setItem('openlab:library', '["made-up-0"]');
  const start = show(Home, { openFiles: () => {} });
  await expect.poll(async () => { await later(); return start.text(); }).toContain('0 of 1 song are here.');
  fire(start.get('Go on'), 'onClick');
  expect(open).toHaveBeenCalledWith('https://www.bandlab.com/library/projects/recent', '_blank');
});

it('shows how many songs BandLab\'s tab has looked at, and says how many are new only when that is known', async () => {
  await waiting(['One', 'Two']);
  await db.changeOriginal('made-up-0', (now) => ({ ...now!, due: false, done: 'all', project: 'p0', modifiedOn: 'monday', manifest: { ...manifest, song: { id: 'song-0' } } }));
  await db.changeOriginal('made-up-1', (now) => ({ ...now!, due: false, done: 'all', project: 'p1', manifest: { ...manifest, song: { id: 'song-1' } } }));
  const p = open();
  const screen = strip();
  const noted = () => JSON.parse(localStorage.getItem('openlab:library') ?? '[]') as string[];
  p.say({ type: 'list', auto: true, songs: songs.map((s, i) => ({ id: `song-${i}`, title: s.title, modifiedOn: 'monday' })) });
  await expect.poll(() => p.heard('known')).toBe(1);
  await later();
  expect(p.t.log.find(({ data }) => data.type === 'known')!.data.songs).toEqual({ 'song-0': 'made-up-0', 'song-1': null });
  expect(screen.text()).toContain('Looking at your songs on BandLab: 1 of 3');
  expect(screen.text()).not.toMatch(/new song|here already/);
  expect(noted(), 'after a stop here it is still known what is missing').toEqual(['song-2', 'made-up-0', 'made-up-1']);

  p.say({ type: 'library', auto: true, songs: [{ id: 'song-2', ...songs[2] }] });
  await expect.poll(() => p.heard('have')).toBe(1);
  p.say({ type: 'begin', revisionId: 'made-up-2', part: 'project', manifest, revision: { name: 'Three' }, total: 1 });
  await later();
  expect(screen.text()).toContain('Coming over: Three');
  expect(screen.text()).toContain('Looking at your songs on BandLab: 2 of 3');
  p.say({ type: 'end', problems: [], files: {} });
  await expect.poll(() => p.heard('saved')).toBe(1);
  p.say({ type: 'library', auto: true, songs: [{ id: 'song-1', ...songs[1] }] });
  await expect.poll(() => p.heard('have')).toBe(2);
  await later();
  expect(screen.text()).toContain('1 new song, the others are here already.');
  expect(screen.text()).not.toContain('Looking');
  p.say({ type: 'library-end', stopped: null, failed: [] });
  await p.done;
  await later();
  expect(screen.text()).toContain('1 new song came over from BandLab, the others were here already.');
});

/** Songs from BandLab going online by themselves: this browser is the real one, and so is the doorman. Only the line to the open song is a stand-in. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeAll, fire, refresh, show } from './dock-kit.ts';
import { indexedDb } from './online-kit.ts';
import { studio, type Who } from './online/stand-ins.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';

const olga: Who = { uid: 'olga0', mail: 'olga@example.test' };
const stan: Who = { uid: 'stan0', mail: 'stan@example.test' };
const net = vi.hoisted(() => ({
  ask: async (_what: string, _about: object, _as?: string | null): Promise<unknown> => ({}), read: async (_path: string): Promise<unknown> => null, write: async (_: object): Promise<void> => {},
  lines: [] as { onLine(up: boolean): void; onChange(change: (p: Project) => Project): void }[],
}));
vi.mock('../src/online/client.ts', () => ({
  Refused: class extends Error { constructor(message: string, readonly status: number, readonly again?: number) { super(message); } }, DENIED: 'private', holdLine: () => () => {},
  ask: (what: string, about: object = {}, { as }: { as?: string | null } = {}) => net.ask(what, about, as), read: (path: string) => net.read(path), write: (values: object) => net.write(values),
  client: async () => ({ fb: { serverTimestamp: () => ({ '.sv': 'timestamp' }) } }), person: async () => ({ uid: me()!.id }),
}));
vi.mock('../src/online/live.ts', () => ({
  MESSAGES: 500,
  goLive: (_song: string, hooks: { start: { project: Project; shown: Project }; onLine(up: boolean): void; onChange(change: (p: Project) => Project): void }) => {
    net.lines.push(hooks);
    return { song: { project: hooks.start.shown, waiting: 0, settled: false, kept: { ...hooks.start }, edit() {} }, people: { show() {} }, connected: true, close() {} };
  },
}));
for (const name of ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_DATABASE_URL', 'FIREBASE_PROJECT_ID', 'DOORMAN_URL']) vi.stubEnv(`VITE_${name}`, 'http://only-a-test');
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
vi.stubGlobal('indexedDB', indexedDb());
vi.stubGlobal('BroadcastChannel', undefined);
// The waits after a failure grow, so on a busy computer a try can be seconds away.
vi.setConfig({ testTimeout: 20_000 });

const { Refused } = await import('../src/online/client.ts');
const { useStudio } = await import('../src/model/store.ts');
const { useOnline } = await import('../src/ui/online/state.ts');
const { keep, choose } = await import('../src/ui/online/keep.ts');
const { endSharing, putOnline, watchRoom } = await import('../src/ui/online/room.ts');
const { choice, pace, stir: stirAgain, useQueue, watchQueue } = await import('../src/ui/online/queue.ts');
const { KeepBandlabOnline, UploadLine } = await import('../src/ui/online/BandlabOnline.tsx');
const { SendToOpenLabanda } = await import('../src/ui/bookmarklet.tsx');
const { db, useView } = await import('../src/ui/session.ts');
const { closeSong, openSaved } = await import('../src/ui/song.ts');
watchRoom();
Object.assign(pace, { look: 5, wait: 40, idle: 200, compare: 100 });

function me() { return useOnline.getState().me; }
const account = (who: Who) => ({ id: who.uid, name: who.uid, email: who.mail, verified: true, invited: true, admin: false });
let s: ReturnType<typeof studio>;
let off = (): void => {};
let line = true;
/** What a sound does on its way, by what is in it. */
let onPut: (sound: string) => Promise<void> = async () => {};
const puts: string[] = [];
class Request {
  upload: { onprogress?(e: { loaded: number }): void } = {};
  status = 0;
  onload?(): void; onerror?(): void; onabort?(): void; onloadend?(): void;
  private to = '';
  private over = false;
  open(_: string, to: string) { this.to = to; }
  abort() { this.over = true; this.onabort?.(); this.onloadend?.(); }
  send(body: Blob) {
    void (async () => {
      const text = await body.text();
      puts.push(text);
      await onPut(text);
      if (this.over) return;
      const got = await s.net(this.to, { method: 'PUT', body });
      this.status = got.status;
      this.onload?.();
      this.onloadend?.();
    })().catch(() => { this.onerror?.(); this.onloadend?.(); });
  }
}
vi.stubGlobal('XMLHttpRequest', Request);

/** A new browser with this server. */
function begin(options?: Parameters<typeof studio>[0]): void {
  s = studio(options);
  s.database.root = { passes: { 'olga@example,test': { at: 1, admin: true }, 'stan@example,test': { at: 1 } }, people: { olga0: { name: 'Olga', mail: olga.mail }, stan0: { name: 'Stan', mail: stan.mail } } };
}
const names = (who: Who) => Object.keys(s.database.at(`mine/${who.uid}`) as object ?? {}).map((id) => (s.database.at(`songs/${id}`) as { title: string }).title).sort();
const wait = { timeout: 10_000, interval: 10 };
const idle = () => new Promise((done) => { setTimeout(done, 250); });
/** `day`: the later, the earlier its turn comes. `version`: BandLab's id of this version of the song. */
async function fromBandlab(name: string, day = 1, sounds = [`${name} one`, `${name} two`], version = name): Promise<string> {
  let p: Project = { ...addTrack(newProject(name), newTrack('audio', 'Voice')), origin: { app: 'bandlab', mixdownAssetId: null, importedAt: '2026-01-01T00:00:00Z', modifiedAt: `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`, revisionId: version, people: [], notes: [] } };
  const files = new Map(sounds.map((text) => [text.replaceAll(' ', '-'), new Blob([text], { type: 'audio/mpeg' })]));
  for (const id of files.keys()) p = addRegion({ ...p, assets: { ...p.assets, [id]: { id, name: id, kind: 'audio', ext: 'mp3', duration: 1 } } }, p.tracks[0]!.id, newAudioRegion(id, 0, 1, id));
  // As the import does it.
  const original = { revisionId: version, title: name, revision: new Blob([JSON.stringify({ id: version, song: { id: `bandlab id of ${name}` } })]), manifest: {}, files: {}, received: '', done: 'all' as const, due: true, project: null, madeAt: null };
  for (const [id, blob] of files) await db.changeOriginal(version, () => original, { id, blob });
  await db.saveMade(p, original);
  return p.id;
}
/** Who is signed in when songs come over. */
const signIn = (who = olga) => useOnline.setState({ me: account(who), songs: [] });
const start = (who = olga, told = true) => { if (told) choose(who.uid, { told: true }); useOnline.setState({ me: account(who), songs: [] }); off = watchQueue(); };
/** Another computer with nothing on it, where nobody has signed in yet. */
async function otherComputer(): Promise<void> {
  await closeSong();
  useOnline.setState({ me: null, songs: null });
  off();
  for (const l of await keep.links()) await keep.remove(l.id);
  for (const { id } of await db.list()) { await db.bin(id); await db.delete(id); }
  kept.clear();
  puts.length = 0;
  signIn();
}
const done = () => expect.poll(() => [useQueue.getState().all > 0, useQueue.getState().waiting.size, useQueue.getState().sending], wait).toEqual([true, 0, null]);

beforeEach(() => {
  begin();
  signIn();
  line = true;
  onPut = async () => {};
  puts.length = 0;
  net.ask = async (what, about, as) => {
    if (!line) throw new TypeError('Failed to fetch');
    if (as && as !== me()?.id) throw new Error('Somebody else is signed in now.');
    const { status, body } = await s.ask(me()?.id === stan.uid ? stan : olga, { do: what, ...about });
    if (status !== 200) throw new Refused(body.error, status, body.again);
    return body;
  };
  net.read = async (path) => { if (!line) throw new TypeError('Failed to fetch'); return s.database.at(path); };
  net.write = async (values) => { await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify(values) }); };
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(async () => {
  closeAll();
  await closeSong();
  // While it is still watching, so that it forgets what waited.
  useOnline.setState({ me: null, songs: null });
  off();
  for (const l of await keep.links()) await keep.remove(l.id);
  for (const { id } of await db.list()) { await db.bin(id); await db.delete(id); }
  kept.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('they go up one after the other, the one changed last first, private to their owner, and other songs stay here', async () => {
  await fromBandlab('Old', 1);
  await fromBandlab('New', 9);
  await db.save(addTrack(newProject('Mine'), newTrack('audio', 'Voice')));
  start();
  await done();
  expect(names(olga)).toEqual(['New', 'Old']);
  expect(puts.map((x) => x.split(' ')[0])).toEqual(['New', 'New', 'Old', 'Old']);
  for (const id of Object.keys(s.database.at('mine/olga0') as object)) {
    expect(s.database.at(`members/${id}`)).toEqual({ olga0: { role: 'owner', name: 'Olga' } });
    expect(Object.values(s.database.at(`sounds/${id}`) as object).map((x) => x.ready)).toEqual([true, true]);
    expect((await s.ask(stan, { do: 'title', song: id, title: 'x' })).status).toBe(403);
  }
  expect(useOnline.getState().songs!.map((x) => [x.name, x.role])).toEqual([['Old', 'owner'], ['New', 'owner']]);
  // One that somebody takes offline stays offline.
  const [first] = Object.keys(s.database.at('mine/olga0') as object);
  await endSharing(first!, 'owner');
  await idle();
  expect(names(olga)).toHaveLength(1);
});

it('when the day is full it waits for the next one and goes on by itself', async () => {
  const midnight = Date.UTC(2027, 0, 6);
  const now = vi.spyOn(Date, 'now').mockReturnValue(midnight - 900);
  begin({ day: 30 });
  await fromBandlab('A', 9, ['A 45678901234567890']);
  await fromBandlab('B', 1, ['B 45678901234567890']);
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('day');
  expect([puts.map((x) => x[0]), useQueue.getState().rest!.again]).toEqual([['A'], Date.UTC(2027, 0, 6)]);
  const asked = vi.spyOn(net, 'ask');
  await idle();
  expect(asked).not.toHaveBeenCalled();
  now.mockReturnValue(midnight);
  await done();
  expect([names(olga), Date.now() >= Date.UTC(2027, 0, 6)]).toEqual([['A', 'B'], true]);
});

it('a song whose sounds are refused halfway goes on with the rest the next day', async () => {
  const midnight = Date.UTC(2027, 0, 6);
  const now = vi.spyOn(Date, 'now').mockReturnValue(midnight - 900);
  begin({ day: 30 });
  await fromBandlab('Big', 1, ['Big 1 78901234567890', 'Big 2 78901234567890']);
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('day');
  now.mockReturnValue(midnight);
  await done();
  expect([names(olga), puts.length]).toEqual([['Big'], 2]);
});

it('a song that is opened meanwhile is there once, with every sound sent for good once and what was changed in it', async () => {
  const id = await fromBandlab('Open', 1, ['Open one', 'Open two', 'Open three']);
  let held = true;
  onPut = async (x) => { if (held && x !== 'Open one') await new Promise(() => {}); };
  start();
  await expect.poll(() => puts.length, wait).toBe(3);
  held = false;
  // Its name was changed in the Library since it went online.
  await db.rename(id, 'Renamed');
  await openSaved(id);
  expect([useOnline.getState().room?.song, useStudio.getState().project.name]).toEqual([Object.keys(s.database.at('mine/olga0') as object)[0], 'Renamed']);
  await expect.poll(() => useQueue.getState().sending, wait).toBeNull();
  await idle();
  // The queue keeps away while it is open.
  expect(puts).toHaveLength(3);
  net.lines.at(-1)!.onLine(true);
  await expect.poll(() => useOnline.getState().room?.starting === false && useOnline.getState().room?.upload === null && puts.length, wait).toBe(5);
  await closeSong();
  await done();
  expect([puts.length, Object.keys(s.database.at('songs') as object).length, s.bucket.objects.size - 1]).toEqual([5, 1, 3]);
});

/** Holds the answer to `create` back until it is let go. */
function holdCreate(): () => void {
  const real = net.ask;
  let go = () => {};
  const held = new Promise<void>((done_) => { go = done_; });
  net.ask = async (what, about, as) => { const got = await real(what, about, as); if (what === 'create') await held; return got; };
  return go;
}
const online = () => Object.keys(s.database.at('songs') as object ?? {});

it('a song that is opened while it is put there comes down again, and goes up with what was changed once it is closed', async () => {
  const id = await fromBandlab('Early');
  const go = holdCreate();
  start();
  await expect.poll(online, wait).toHaveLength(1);
  await openSaved(id);
  expect(useOnline.getState().room).toBeNull();
  go();
  await expect.poll(online, wait).toEqual([]);
  expect([await keep.links(), puts]).toEqual([[], []]);
  useStudio.getState().edit('Edit', (p) => ({ ...p, notes: 'changed' }));
  await closeSong();
  await done();
  expect(online()).toHaveLength(1);
  await openSaved(id);
  expect([useOnline.getState().room?.role, useStudio.getState().project.notes]).toEqual(['owner', 'changed']);
});

it('the same when another tab has it open, or is just opening it', async () => {
  for (const [name, mode] of [['openlab-song-', 'exclusive'], ['openlab-opening-', 'shared']] as const) {
    const id = await fromBandlab(name);
    const go = holdCreate();
    if (name === 'openlab-song-') start(); else stirAgain();
    await expect.poll(online, wait).toHaveLength(name === 'openlab-song-' ? 1 : 2);
    let close = () => {};
    const tab = navigator.locks.request(name + id, { mode }, () => new Promise<void>((done_) => { close = done_; }));
    await expect.poll(async () => (await navigator.locks.query()).held!.some((l) => l.name === name + id), wait).toBe(true);
    go();
    await expect.poll(online, wait).toHaveLength(name === 'openlab-song-' ? 0 : 1);
    expect((await keep.links()).some((l) => l.id === id)).toBe(false);
    close();
    await tab;
    await done();
    expect((await keep.links()).some((l) => l.id === id)).toBe(true);
  }
});

it('turning it off while a song is put there or sent takes it down again, and complete ones stay', async () => {
  await fromBandlab('Whole', 9);
  await fromBandlab('Half', 1);
  onPut = async (x) => { if (x.startsWith('Half')) await new Promise(() => {}); };
  start();
  await expect.poll(() => puts.length, wait).toBe(4);
  choice({ on: false });
  await expect.poll(() => names(olga), wait).toEqual(['Whole']);
  expect((await keep.links()).map((l) => l.name)).toEqual(['Whole']);
  const go = holdCreate();
  choice({ on: true });
  await expect.poll(() => names(olga), wait).toEqual(['Half', 'Whole']);
  choice({ on: false });
  go();
  await expect.poll(() => names(olga), wait).toEqual(['Whole']);
  // Without a connection it comes down later.
  onPut = async (x) => { if (x === 'Half two') await new Promise(() => {}); };
  choice({ on: true });
  await expect.poll(() => puts.includes('Half two') && names(olga).length, wait).toBe(2);
  line = false;
  choice({ on: false });
  await idle();
  expect(names(olga)).toEqual(['Half', 'Whole']);
  line = true;
  stirAgain();
  await expect.poll(() => names(olga), wait).toEqual(['Whole']);
});

it.each([false, true])('turning off a partial upload keeps a copy already joined on another computer (older doorman: %s)', async (older) => {
  const id = await fromBandlab('Joined');
  onPut = () => new Promise(() => {});
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  const [song] = online();
  await net.write({ [`songs/${song}/into`]: { song: crypto.randomUUID(), number: 0 } });
  const ask = net.ask;
  if (older) net.ask = (job, ...args) => {
    if (job === 'delete') throw new Refused('Use the Library.', 409);
    return ask(job, ...args);
  };
  choice({ on: false });
  await idle();
  expect((await keep.links())[0]).toMatchObject({ id, unsent: true });
  expect((await keep.links())[0]?.queued).toBeFalsy();
  expect(names(olga)).toEqual(['Joined']);
  net.ask = ask;
  await endSharing(song!, 'owner');
  expect(names(olga)).toEqual([]);
  expect((await db.load(id)).name).toBe('Joined');
});

it('deleting a song while it is put there or sent takes it down again', async () => {
  const first = await fromBandlab('First', 9, ['First one', 'First two', 'First three']);
  let go = () => {};
  onPut = () => new Promise((done_) => { go = done_; });
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  await db.bin(first);
  onPut = async () => {};
  stirAgain();
  go();
  await idle();
  // The other sound still hangs. Without it nothing more is sent.
  expect(puts).not.toContain('First three');
  off();
  off = watchQueue();
  await expect.poll(online, wait).toEqual([]);
  const second = await fromBandlab('Second');
  const answer = holdCreate();
  stirAgain();
  await expect.poll(online, wait).toHaveLength(1);
  await db.bin(second);
  answer();
  await expect.poll(online, wait).toEqual([]);
  expect(await keep.links()).toEqual([]);
});

it('a sign-in that ran out isn\'t taken for a song that was taken offline', async () => {
  await fromBandlab('Kept');
  onPut = () => new Promise(() => {});
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  off();
  const real = net.read;
  net.read = async () => { throw new Refused('expired', 401); };
  off = watchQueue();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('line');
  expect((await keep.links()).map((l) => l.unsent)).toEqual([true]);
  net.read = real;
  onPut = async () => {};
  await done();
  expect(names(olga)).toEqual(['Kept']);
});

it('songs that came while nobody was signed in go up only after somebody says so', async () => {
  useOnline.setState({ me: null });
  await fromBandlab('Whose');
  await fromBandlab('Theirs');
  start();
  await expect.poll(() => useQueue.getState().free.length, wait).toBe(2);
  await idle();
  expect([names(olga), useQueue.getState().all]).toEqual([[], 0]);
  const s1 = show(UploadLine, { songs: null });
  expect(s1.text()).toContain('Keep 2 songs from BandLab online too?');
  fire(s1.get('Keep online'), 'onClick');
  await done();
  expect([names(olga), useQueue.getState().free]).toEqual([['Theirs', 'Whose'], []]);
  // One that began to come over while Olga was here is hers, also when it is finished under somebody else.
  await db.changeOriginal('Begun', () => ({ revisionId: 'Begun', title: 'Begun', revision: new Blob(['{}']), manifest: {}, files: {}, received: '', done: 'all', due: true, project: null, madeAt: null }));
  useOnline.setState({ me: account(stan) });
  const p: Project = { ...newProject('Begun'), origin: { app: 'bandlab', mixdownAssetId: null, importedAt: '2026-01-01T00:00:00Z', revisionId: 'Begun', people: [], notes: [] } };
  await db.saveMade(p, (await db.original('Begun'))!);
  expect((await db.list()).find((x) => x.id === p.id)!.whose).toBe(olga.uid);
});

it('one that fails doesn\'t stop the rest, and is tried again later', async () => {
  await fromBandlab('Bad', 9);
  await fromBandlab('Good', 5);
  await fromBandlab('Fine', 1);
  let bad = true;
  onPut = async (x) => { if (bad && x.startsWith('Bad')) throw new Error('no'); };
  start();
  await expect.poll(() => useQueue.getState().waiting.size, wait).toBe(1);
  expect([...useQueue.getState().waiting]).toEqual([(await db.list()).find((x) => x.name === 'Bad')!.id]);
  bad = false;
  await done();
  expect(names(olga)).toEqual(['Bad', 'Fine', 'Good']);
});

it('an answer that got lost doesn\'t make a second song, also after a reload', async () => {
  await fromBandlab('Once');
  const real = net.ask;
  let lost = 0;
  net.ask = async (what, about, as) => { const got = await real(what, about, as); if (what === 'create' && !lost++) throw new TypeError('Failed to fetch'); return got; };
  start();
  await expect.poll(() => lost, wait).toBe(1);
  off();
  off = watchQueue();
  await done();
  expect([lost, Object.keys(s.database.at('songs') as object).length]).toEqual([2, 1]);
});

it('goes on after a reload and after the connection was gone', async () => {
  await fromBandlab('Half');
  onPut = () => new Promise(() => {});
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  off();
  line = false;
  onPut = async () => {};
  off = watchQueue();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('line');
  line = true;
  await done();
  expect([names(olga), puts.length]).toEqual([['Half'], 4]);
});

it('signing out stops it, and the next account doesn\'t get the songs of the first', async () => {
  await fromBandlab('One', 9);
  await fromBandlab('Two', 1);
  onPut = () => new Promise(() => {});
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  useOnline.setState({ me: null });
  onPut = async () => {};
  await idle();
  expect([useQueue.getState().sending, useQueue.getState().waiting.size, puts.length]).toEqual([null, 0, 2]);
  choose(stan.uid, { told: true });
  useOnline.setState({ me: account(stan) });
  await idle();
  expect([names(stan), useQueue.getState().all]).toEqual([[], 0]);
  // What comes over while Stan is here is his.
  await fromBandlab('His');
  await done();
  expect([names(stan), names(olga)]).toEqual([['His'], ['One']]);
  useOnline.setState({ me: account(olga) });
  await expect.poll(() => names(olga), wait).toEqual(['One', 'Two']);
  await done();
  expect(names(stan)).toEqual(['His']);
});

it('the same library on a second computer becomes the songs that are online, and nothing is sent again', async () => {
  await fromBandlab('Both');
  start();
  await done();
  const [song] = Object.keys(s.database.at('mine/olga0') as object);
  await otherComputer();
  const id = await fromBandlab('Both');
  start();
  await done();
  expect([names(olga), puts, useOnline.getState().songs!.length]).toEqual([['Both'], [], 1]);
  expect((await keep.links()).map((l) => [l.id, l.song, !!l.unsent])).toEqual([[id, song, false]]);
  expect(JSON.stringify(s.database.root)).not.toContain('bandlab id of');
  await openSaved(id);
  expect([useOnline.getState().room?.song, useStudio.getState().project.id]).toEqual([song, id]);
  // The tracks are those of the song online, or edits from here would find nothing there.
  const [key] = Object.keys(s.database.at(`saves/${song}/songs`) as object);
  const online = JSON.parse(s.database.at(`saves/${song}/songs/${key}`) as string) as Project;
  expect(useStudio.getState().project.tracks.map((t) => t.id)).toEqual(online.tracks.map((t) => t.id));
});

it('one that was changed on the second computer, or is newer there, stays a song of its own and isn\'t sent', async () => {
  await fromBandlab('Changed', 1);
  await fromBandlab('Newer', 2);
  await fromBandlab('Older', 3);
  start();
  // A previous queue can still look idle until this one has listed all three songs.
  await expect.poll(() => names(olga), wait).toEqual(['Changed', 'Newer', 'Older']);
  await done();
  await otherComputer();
  const changed = await fromBandlab('Changed', 1);
  await db.save({ ...await db.load(changed), notes: 'mine' });
  await fromBandlab('Newer', 9, undefined, 'Newer-2');
  const older = await fromBandlab('Older', 1, undefined, 'Older-0');
  start();
  await done();
  await idle();
  expect([names(olga), puts, (await keep.links()).map((l) => l.id)]).toEqual([['Changed', 'Newer', 'Older'], [], [older]]);
  expect((await db.load(changed)).notes).toBe('mine');
  // Whoever shares it by hand still can, and gets a second one.
  await openSaved(changed);
  await putOnline();
  expect([useStudio.getState().project.notes, names(olga)]).toEqual(['mine', ['Changed', 'Changed', 'Newer', 'Older']]);
});

it('one that was shared by hand first isn\'t put there again from the second computer, by itself or by hand', async () => {
  await openSaved(await fromBandlab('Hand'));
  useOnline.setState({ me: account(olga), songs: [] });
  await putOnline();
  expect(names(olga)).toEqual(['Hand']);
  await otherComputer();
  await fromBandlab('Hand');
  start();
  await done();
  expect([names(olga), puts]).toEqual([['Hand'], []]);
});

it('copies that somebody made and deleted songs stay here', async () => {
  const id = await fromBandlab('First', 1);
  await db.duplicate(id);
  await db.save({ ...await db.load((await db.list()).find((x) => x.copy)!.id), notes: 'more' });
  await db.bin(await fromBandlab('Binned', 5));
  start();
  await done();
  await idle();
  expect([names(olga), useQueue.getState().all]).toEqual([['First'], 1]);
});

it('fills only a part of the space, and says that sharing by hand still works', async () => {
  begin({ total: 100 });
  await fromBandlab('A', 9, ['A'.repeat(70)]);
  await fromBandlab('B', 1, ['B'.repeat(20)]);
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('full');
  expect(puts.map((x) => x[0])).toEqual(['A']);
  expect(show(UploadLine, { songs: null }).text()).toContain('Sharing one by hand still works. 1 song waits until there is room, and stays in this browser.');
});

it('stops when the shared space is full, and asks for room only rarely', async () => {
  begin({ total: 5 });
  await fromBandlab('Large');
  const asked: string[] = [];
  const real = net.ask;
  net.ask = (what, about, as) => { asked.push(what); return real(what, about, as); };
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('full');
  await idle();
  // Two sounds at a time, and the first refusal may come before the second has asked.
  expect(asked.slice(0, 3)).toEqual(['room', 'create', 'reserve']);
  expect(asked.length).toBeLessThan(5);
  expect(useQueue.getState().rest!.until - Date.now()).toBeGreaterThan(50 * 60_000);
  expect(show(UploadLine, { songs: null }).text()).toContain('The shared space is full. 1 song waits until there is room');
});

it('waits for a song that is still coming over', async () => {
  await fromBandlab('Coming');
  const change = (to: { done: 'project' | 'all'; due: boolean }) => db.changeOriginal('Coming', (now) => ({ ...now!, ...to }));
  await change({ done: 'project', due: false });
  localStorage.setItem('openlab:library', '["Coming"]');
  start();
  await expect.poll(() => useQueue.getState().waiting.size, wait).toBe(1);
  await idle();
  expect(names(olga)).toEqual([]);
  await change({ done: 'all', due: true });
  await idle();
  expect(names(olga)).toEqual([]);
  await change({ done: 'all', due: false });
  await done();
  expect(names(olga)).toEqual(['Coming']);
});

it('sends nothing before the line was there to be read, and nothing after "Not now" or when it is off', async () => {
  await fromBandlab('Told');
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  start(olga, false);
  await expect.poll(() => useQueue.getState().waiting.size, wait).toBe(1);
  const s1 = show(UploadLine, { songs: null });
  expect(s1.text()).not.toContain('Your private online copy stays');
  expect(s1.text()).toContain('go online into your account too');
  await idle();
  expect(names(olga)).toEqual([]);
  fire(s1.get('Not now'), 'onClick');
  await idle();
  refresh();
  expect(s1.text()).toContain('1 song from BandLab isn\'t online yet.');
  expect(names(olga)).toEqual([]);
  fire(s1.get('Turn off'), 'onClick');
  await idle();
  refresh();
  expect([s1.text(), names(olga)]).toEqual(['', []]);
  const box = show(KeepBandlabOnline, {});
  expect(box.text()).toContain("If a friend here brings over the same song, you both see each other's studio name and can agree to work on it together.");
  expect(box.text()).toContain('Only you can open them until you share one.');
  fire(box.get('Keep my BandLab songs online too'), 'onClick');
  await done();
  expect(names(olga)).toEqual(['Told']);
  // Neither shows anything to somebody who isn't in.
  useOnline.setState({ me: { ...account(olga), invited: false } });
  refresh();
  expect([s1.text(), box.text()]).toEqual(['', '']);
});

it('on a phone it says that songs come by themselves to whoever is signed in, and has no switch', () => {
  useView.setState({ size: 'phone' });
  try {
    const way = show(SendToOpenLabanda, {});
    useOnline.setState({ me: { ...account(olga), invited: false } });
    refresh();
    expect(way.text()).toContain('choose Export project file');
    useOnline.setState({ me: account(olga) });
    refresh();
    expect(way.text()).toContain('signed in to the same account. They then show up here by themselves.');
    expect(way.text()).not.toContain('Export project file');
    const box = show(KeepBandlabOnline, {});
    expect(box.text()).toBe('');
    box.close();
    expect(useQueue.getState().choice.told, 'nobody saw it').toBe(false);
    choice({ on: false });
    const again = show(KeepBandlabOnline, {});
    expect(again.text(), 'to turn it on again').toContain('Keep my BandLab songs online too');
    again.close();
  } finally { useView.setState({ size: 'wide' }); }
});

it('starts once the line has been there for twenty seconds, counting only while it can be seen', async () => {
  await fromBandlab('Seen');
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  vi.stubGlobal('document', page);
  start(olga, false);
  await expect.poll(() => useQueue.getState().waiting.size, wait).toBe(1);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  show(UploadLine, { songs: null });
  vi.advanceTimersByTime(60_000);
  expect(useQueue.getState().choice.told).toBe(false);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(19_000);
  expect(useQueue.getState().choice.told).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(useQueue.getState().choice.told).toBe(true);
  vi.useRealTimers();
  choice({ paused: true });
});

it('what others added while the song was open isn\'t sent when the queue goes on with it, and unused sounds stay out', async () => {
  const other = await fromBandlab('Other', 1, ['Other secret']);
  const id = await fromBandlab('Shared', 9, ['Shared one', 'Shared two']);
  const p = await db.load(id);
  await db.save({ ...p, assets: { ...p.assets, unused: { id: 'unused', name: 'unused', kind: 'audio', ext: 'mp3' } } }, new Map([['unused', new Blob(['unused'])]]));
  onPut = async (x) => { if (x === 'Shared two') await new Promise(() => {}); };
  start();
  await expect.poll(() => puts.length, wait).toBe(2);
  const [song] = online();
  expect(JSON.stringify(s.database.at(`saves/${song}`))).not.toContain('unused');
  await openSaved(id);
  net.lines.at(-1)!.onChange((now) => addRegion({ ...now, assets: { ...now.assets, 'Other-secret': { id: 'Other-secret', name: 'x', kind: 'audio', ext: 'mp3' } } }, now.tracks[0]!.id, newAudioRegion('Other-secret', 3, 1, 'x')));
  await db.bin(other);
  onPut = async () => {};
  await closeSong();
  expect((await db.load(id)).assets).toHaveProperty('Other-secret');
  await done();
  expect(Object.values(s.database.at(`sounds/${song}`) as object)).toHaveLength(2);
  expect(puts).not.toContain('Other secret');
});

it('an older doorman without matches still receives private songs', async () => {
  const id = await fromBandlab('Old');
  const p = await db.load(id);
  await db.save({ ...p, origin: { ...p.origin!, song: crypto.randomUUID() } });
  const ask = net.ask;
  let checked = false;
  net.ask = async (what, ...args) => {
    if (what === 'matches') { checked = true; throw new Refused('Unknown job', 400); }
    return ask(what, ...args);
  };
  start();
  await expect.poll(() => checked, wait).toBe(true);
  await done();
  expect(names(olga)).toEqual(['Old']);
});

it('ignores little stirs for five minutes but reports new links and answers', async () => {
  const key = crypto.randomUUID();
  const id = await fromBandlab('Quiet');
  const p = await db.load(id);
  await db.save({ ...p, origin: { ...p.origin!, song: key } });
  const ask = net.ask;
  let reports = 0;
  net.ask = async (what, ...args) => {
    if (what === 'matches') reports++;
    return ask(what, ...args);
  };
  Object.assign(pace, { compare: 300_000 });
  try {
    start();
    await done();
    stirAgain();
    await expect.poll(() => reports, wait).toBeGreaterThanOrEqual(2);
    stirAgain();
    await idle();
    expect(reports).toBe(2);
    await s.ask(stan, { do: 'matches', songs: { [key]: true } });
    const { answerMatch } = await import('../src/ui/online/queue.ts');
    await answerMatch(stan.uid, true);
    await expect.poll(() => reports, wait).toBe(3);
  } finally { Object.assign(pace, { compare: 100 }); }
});

it('checks on returning to the Library after 30 seconds and keeps a mutual yes visible this visit', async () => {
  const key = crypto.randomUUID();
  const id = await fromBandlab('Back');
  const p = await db.load(id);
  await db.save({ ...p, origin: { ...p.origin!, song: key } });
  const now = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const events = vi.spyOn(document, 'addEventListener');
  Object.assign(pace, { compare: 300000 });
  try {
    start();
    await done();
    const card = show(UploadLine, { songs: null });
    await expect.poll(() => s.database.at(`together/olga0/songs/${key}`), wait).toEqual(online()[0]);
    await s.ask(stan, { do: 'matches', songs: { [key]: true } });
    await s.ask(stan, { do: 'together', person: olga.uid, yes: true });
    const back = () => events.mock.calls.forEach(([type, fn]) => { if (type === 'visibilitychange' && typeof fn === 'function') fn(new Event(type)); });
    now.mockReturnValue(129999);
    back();
    await idle();
    expect(useQueue.getState().people).toEqual([]);
    now.mockReturnValue(130000);
    back();
    await expect.poll(() => useQueue.getState().people.length, { timeout: 2000 }).toBe(1);
    refresh();
    fire(card.get('Work together'), 'onClick');
    await expect.poll(() => { refresh(); return card.text(); }, { timeout: 2000 }).toContain('Working together. Your songs become one the next time Stan opens the studio.');
  } finally { pace.compare = 100; }
});

it('the idle wait ends at the next comparison', async () => {
  const id = await fromBandlab('Idle');
  const p = await db.load(id);
  await db.save({ ...p, origin: { ...p.origin!, song: crypto.randomUUID() } });
  pace.idle = 300000;
  try {
    start();
    await done();
    stirAgain();
    await idle();
    const asked = vi.spyOn(net, 'ask');
    await expect.poll(() => asked.mock.calls.some(([job]) => job === 'matches'), { timeout: 1500 }).toBe(true);
  } finally { pace.idle = 200; }
});

it('explains separate songs once, with their names on phones', () => {
  useView.setState({ size: 'phone' });
  const key = 'openlab:joined:' + olga.uid;
  const keptSong = { id: stan.uid, name: 'Stan', kind: 'separate' };
  kept.set(key, JSON.stringify([{ ...keptSong, title: 'Slow train' }, { ...keptSong, title: 'Harbour lights' }]));
  try {
    start();
    const text = show(UploadLine, { songs: null }).text();
    expect(text).toContain("Slow train and Harbour lights: some changes didn't fit together, so your own copy stays beside the shared song.");
    expect(text).not.toContain('You joined');
  } finally { useView.setState({ size: 'wide' }); }
});

it('explains future matches on the card without repeating the import dialog', () => {
  useQueue.setState({ people: [{ id: 'stan0', name: 'Stan', handle: 'stan', same: ['A', 'B', 'C'], agreed: false }] });
  const card = show(UploadLine, { songs: null }).text().replace(/\s+/g, ' ');
  expect(card).toContain('Stan (@stan) has 3 of the same songs from BandLab. Work on them together? Each becomes one song that you can both edit, also those you bring over later. If something doesn\'t fit together, both versions stay.');
  expect(card).not.toContain('If a friend here');
});

it.each(['plain', 'edited', 'renders', 'both mixes', 'my mix', 'their mix', 'different base'])('joins two real imports: %s', async (how) => {
  const { makeSong } = await import('../src/import/library.ts');
  const { importDeps } = await import('../src/ui/files.ts');
  const { madeUpAnswer } = await import('./fixtures/made-up-bandlab.ts');
  const { answerMatch } = await import('../src/ui/online/queue.ts');
  const { openSong, editRow } = await import('../src/online/songs.ts');
  async function upload(mix: boolean, who: Who) {
    signIn(who);
    const revisionId = 'made-up-3';
    const revision = await madeUpAnswer('/revisions/' + revisionId, 'GET', 1).blob();
    const files: Record<string, string> = {};
    const renders = how === 'renders' ? { vox: 'vox-render.wav' } : {};
    const manifest = { format: 'openlab-bandlab-export', version: 2, files: { renders, samples: { 'take-3': 'take.wav', 'notes-3': 'notes.mid' }, mixdown: mix ? 'mix.wav' : null } };
    for (const path of ['take.wav', 'notes.mid', ...Object.values(renders), ...(mix ? ['mix.wav'] : [])]) {
      const blob = await madeUpAnswer('/' + revisionId + '/' + path, 'GET', 1).blob();
      files[path] = crypto.randomUUID();
      await db.changeOriginal(revisionId, () => ({ revisionId, title: 'Tune 3', revision, manifest, files, received: '', done: 'all', due: true, project: null, madeAt: null }), { id: files[path]!, blob });
    }
    await makeSong(revisionId, db, importDeps);
    const p = await db.load((await db.original(revisionId))!.project!);
    expect(!!p.exactMix?.untouched).toBe(mix);
    if (how === 'different base' && who === stan) await db.save({ ...p, notes: 'changed before upload' });
    start(who);
    await done();
    const song = (await keep.links())[0]!.song;
    await expect.poll(() => s.database.at(`together/${who.uid}/songs/${p.origin!.song}`), wait).toBe(song);
    if (how === 'edited' || how === 'both mixes') {
      const row = editRow({ client: crypto.randomUUID(), n: 1, changes: [{ at: ['tracks', p.tracks[0]!.id], set: who === stan ? { pan: 0.2 } : { volume: 0.35 } }] }, 1, who.uid, 1);
      await net.write(Object.fromEntries(Object.entries(row).map(([k, v]) => [`edits/${song}/${k}`, v])));
    }
    return song;
  }
  const song = await upload(how === 'both mixes' || how === 'their mix', stan);
  await otherComputer();
  const copy = await upload(how === 'both mixes' || how === 'my mix', olga);
  await s.ask(stan, { do: 'together', person: olga.uid, yes: true });
  await answerMatch(stan.uid, true);
  await expect.poll(() => useQueue.getState().results.length, wait).toBe(1);
  if (how === 'different base') {
    expect(useQueue.getState().results[0]?.separate).toEqual(['Tune 3']);
    return;
  }
  expect((await keep.links())[0]?.song).toBe(song);
  expect(s.database.at(`songs/${copy}/into/song`)).toBe(song);
  if (how === 'edited' || how === 'both mixes') expect((await openSong(song)).project.tracks[0]).toMatchObject({ pan: 0.2, volume: 0.35 });
});

it.each(['retry', 'changed retry', 'backup only', 'edited base', 'clean', 'state', 'outbox', 'rename', 'stale', 'remote recording'])('joining a private online song with %s', async (how) => {
  const key = crypto.randomUUID();
  const make = (id: string): Project => {
    const track = newTrack('audio', 'Voice');
    const p: Project = {
      ...addTrack(newProject('Song'), track), assets: { [id]: { id, name: 'Mix', kind: 'audio', ext: 'mp3' } },
      origin: { app: 'bandlab', song: key, importedAt: 'today', revisionId: 'same', notes: [], mixdownAssetId: id },
    };
    return { ...p, exactMix: { assetId: id, masterVolume: 1, delay: 0, signature: 'mix', untouched: p } };
  };
  const theirs = make('their-file');
  const { body: { song } } = await s.ask(stan, { do: 'create', title: 'Song' });
  const base = crypto.randomUUID();
  await net.write({ [`saves/${song}`]: { base: { key: base, number: 0 }, songs: { [base]: JSON.stringify({ ...theirs, notes: 'theirs' }) } } });
  expect((await s.ask(stan, { do: 'matches', songs: { [key]: song } })).status).toBe(200);
  const mine = make('my-file');
  const id = mine.id;
  await db.save({ ...mine, tracks: [{ ...mine.tracks[0]!, volume: 0.5 }] }, new Map([['my-file', new Blob(['mix'])]]));
  start();
  await expect.poll(async () => (await keep.links()).some((link) => link.id === id && link.role === 'owner' && !link.unsent), wait).toBe(true);
  await done();
  await expect.poll(() => useQueue.getState().people, wait).toMatchObject([{ id: stan.uid, name: 'Stan' }]);
  expect(show(UploadLine, { songs: null }).text()).toContain('Stan has one of the same songs');
  await s.ask(stan, { do: 'together', person: olga.uid, yes: true });
  const { answerMatch } = await import('../src/ui/online/queue.ts');
  const link = (await keep.links())[0]!;
  const old = link.song;
  const { openSong, songs } = await import('../src/online/songs.ts');
  if (how === 'remote recording') {
    const p = addRegion({ ...mine, assets: { ...mine.assets, remote: { ...mine.assets['my-file']!, id: 'remote' } } }, mine.tracks[0]!.id, newAudioRegion('remote', 0, 1, 'Other'));
    await net.write({ [`saves/${old}`]: { base: { key: base, number: 0 }, songs: { [base]: JSON.stringify(p) } } });
  }
  if (how === 'edited base') {
    await db.save(mine);
    await keep.put({ ...link, unopened: false });
    vi.spyOn(db, 'originals').mockResolvedValue([{ project: id } as Awaited<ReturnType<typeof db.originals>>[number]]);
    vi.spyOn(db, 'standing').mockResolvedValue('free');
    await net.write({ [`saves/${song}/songs/${base}`]: JSON.stringify({ ...theirs, tracks: [], notes: 'theirs', exactMix: { ...theirs.exactMix, untouched: { ...theirs.exactMix!.untouched, tracks: [] } } }) });
  }
  if (how === 'edited base' || how === 'remote recording') {
    await answerMatch(stan.uid, true);
    await expect.poll(() => useQueue.getState().results[0]?.separate, wait).toEqual(['Song']);
    expect((await db.load(id)).name).toBe('Song (my version)');
    expect((await songs()).find((x) => x.id === old)?.name).toBe('Song (my version)');
    expect(useOnline.getState().songs?.find((x) => x.id === old)?.name).toBe('Song (my version)');
    const note = show(UploadLine, { songs: null }).text();
    expect(note).toContain("Song: some changes didn't fit together, so your own copy stays beside the shared song.");
    expect(note).not.toContain('You joined');
    expect((await keep.links())[0]?.song).toBe(old);
    expect(online()).toHaveLength(2);
    expect((await openSong(song)).number).toBe(0);
    if (how === 'edited base') expect((await openSong(old)).project.tracks[0]!.volume).toBe(0.5);
    return;
  }
  if (how === 'changed retry' || how === 'backup only') {
    const { ask, write } = net;
    if (how === 'backup only') net.write = async (values) => {
      await write(values);
      net.write = write;
      throw new Error('Stopped after backup');
    };
    else net.ask = async (what, ...rest) => {
      if (what !== 'into') return ask(what, ...rest);
      net.ask = ask;
      const { editRow } = await import('../src/online/songs.ts');
      const row = editRow({ client: crypto.randomUUID(), n: 1, changes: [{ at: [], set: { masterVolume: 0.2 } }] }, 1, olga.uid, 1);
      await write(Object.fromEntries(Object.entries(row).map(([k, v]) => [`edits/${old}/${k}`, v])));
      throw new Error('Stopped before marking');
    };
    await answerMatch(stan.uid, true);
    await expect.poll(() => useQueue.getState().results.length, wait).toBe(1);
    expect(useQueue.getState().results[0]?.unsafe).toEqual(['Song']);
    expect((await openSong(song)).number).toBe(how === 'backup only' ? 0 : 1);
    expect((await keep.links())[0]!.song).toBe(old);
    expect(show(UploadLine, { songs: null }).text()).toContain(`This song couldn't be joined safely, so your own copy stays beside it.`);
    return;
  }
  if (how !== 'retry') {
    await net.write({ [`songs/${old}/into`]: { song, number: how === 'stale' ? 1 : 0 } });
    const slot = (await keep.slots(id))[0]!;
    const state = (await keep.state(id, slot))!;
    if (how === 'clean') {
      // An adopted private song has this browser's id in the slot and the first computer's id online.
      const project = { ...state.project, id: crypto.randomUUID() };
      await net.write({ [`saves/${old}`]: { base: { key: base, number: 0 }, songs: { [base]: JSON.stringify(project) } } });
      await keep.put({ ...link, unopened: false });
    }
    if (how === 'state') await keep.put({ ...link, unopened: false }, slot, { ...state, shown: { ...state.shown, notes: 'waiting' } });
    if (how === 'rename') await keep.rename(id, 'waiting');
    if (how === 'outbox') await keep.say(id, { key: crypto.randomUUID(), text: 'waiting', at: 'today' });
    await answerMatch(stan.uid, true);
    await expect.poll(() => useQueue.getState().results.length, wait).toBe(1);
    expect((await keep.links()).map((l) => l.song)).toEqual([how === 'clean' ? song : old]);
    expect((await openSong(song)).number).toBe(0);
    if (how === 'state') expect((await keep.state(id, slot))?.shown.notes).toBe('waiting');
    if (how === 'outbox') expect((await keep.outbox(id))[0]?.text).toBe('waiting');
    if (how === 'rename') expect((await keep.links())[0]?.renamed).toBe('waiting');
    return;
  }
  const failed = new Set<string>();
  function cut(step: string) {
    if (failed.has(step)) return;
    failed.add(step);
    expect(s.database.at(`members/${old}/olga0/role`)).toBe('owner');
    expect(s.database.at(`members/${song}/olga0/role`)).toBe('editor');
    throw new TypeError('Failed to fetch');
  }
  const { ask, write } = net;
  net.ask = async (what, ...rest) => {
    const reply = await ask(what, ...rest);
    if (what === 'joinSong' || what === 'into') cut(what);
    return reply;
  };
  net.write = async (values) => {
    const backup = Object.keys(values)[0]!.startsWith('saves/');
    if (backup) cut('backup');
    await write(values);
    if (!backup) cut('edit');
  };
  const replace = keep.replace;
  vi.spyOn(keep, 'replace').mockImplementation(async (...args) => { cut('replace'); await replace(...args); });
  const install = db.installJoined.bind(db);
  vi.spyOn(db, 'installJoined').mockImplementation(async (...args) => { await install(...args); cut('install'); });
  await answerMatch(stan.uid, true);
  await expect.poll(async () => {
    const link = (await keep.links()).find((l) => l.id === id);
    return [link?.song, !!link?.install];
  }, wait).toEqual([song, false]);
  expect([...failed]).toEqual(['joinSong', 'backup', 'edit', 'into', 'replace', 'install']);
  expect(Object.values(s.database.at(`saves/${song}/list`) as object).map((v) => v.name)).toEqual(["Before olga0's changes were joined"]);
  expect((await songs()).find((x) => x.id === old)?.folded).toBe(true);
  expect((await openSong(old)).project.tracks[0]!.volume).toBe(0.5);
  expect(s.database.at(`edits/${song}/last`)).toBe(1);
  expect((await db.versions(id)).map((v) => v.label)).toEqual(["Before it was joined with Stan's"]);
  expect(await db.load(id)).toMatchObject({ id, notes: 'theirs', tracks: [{ volume: 0.5 }] });
  await expect.poll(() => useQueue.getState().results.length, wait).toBe(1);
  const notice = show(UploadLine, { songs: null });
  expect(notice.text()).toContain('You joined 1 song with Stan');
  fire(notice.get('Close'), 'onClick');
  stirAgain();
  await idle();
  expect(useQueue.getState().results).toEqual([]);
  expect(puts).toEqual(['mix']);
});

it('keeps long notices folded across restarts until closed in this browser', async () => {
  const key = 'openlab:joined:' + olga.uid;
  kept.set(key, JSON.stringify(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [i, { id: stan.uid, name: 'Stan', title: 'Song ' + i, kind: 'joined' }]))));
  start();
  const notice = show(UploadLine, { songs: null });
  expect(notice.text()).toContain('You joined 6 songs with Stan');
  expect(notice.all('details')).toHaveLength(1);
  expect(notice.text()).toContain('Song names');
  off();
  useQueue.setState({ results: [] });
  start();
  refresh();
  expect(notice.text()).toContain('You joined 6 songs with Stan');
  fire(notice.get('Close'), 'onClick');
  off();
  start();
  expect(useQueue.getState().results).toEqual([]);
});

it.each([false, true])('a later import joins before sending sounds unless joining fails (%s)', async (fail) => {
  const key = crypto.randomUUID();
  const local: Project = {
    ...newProject('Words'), notes: 'mine',
    origin: { app: 'bandlab', importedAt: 'today', revisionId: 'one', song: key, mixdownAssetId: null, notes: [] },
  };
  const { body: { song } } = await s.ask(stan, { do: 'create', title: 'Words' });
  const base = crypto.randomUUID();
  await net.write({ [`saves/${song}`]: { base: { key: base, number: 0 }, songs: { [base]: JSON.stringify({ ...local, notes: 'theirs' }) } } });
  await s.ask(stan, { do: 'matches', songs: { [key]: song } });
  await s.ask(olga, { do: 'matches', songs: { [key]: true } });
  await s.ask(stan, { do: 'together', person: olga.uid, yes: true });
  await s.ask(olga, { do: 'together', person: stan.uid, yes: true });
  const asked: string[] = [];
  const real = net.ask;
  net.ask = (what, ...rest) => { asked.push(what); if (fail && what === 'joinSong') throw new Error('Offline'); return real(what, ...rest); };
  await db.save(local);
  start();
  if (fail) { await done(); expect(asked).toContain('joinSong'); expect(names(olga)).toEqual(['Words']); return; }
  await expect.poll(async () => (await db.load(local.id)).name, wait).toBe('Words (my version)');
  expect((await db.load(local.id)).notes).toBe('mine');
  expect(await keep.links()).toEqual([]);
  expect(useOnline.getState().songs?.map((x) => x.id)).toContain(song);
  expect(asked).not.toContain('create');
  expect(asked).not.toContain('reserve');
  await expect.poll(() => useQueue.getState().results[0]?.separate, wait).toEqual(['Words']);
});

it('too much that broke off lets it rest for an hour', async () => {
  await fromBandlab('Much');
  const real = net.ask;
  net.ask = async (what, about, as) => { if (what === 'reserve') throw new Refused('You have begun to send 3 GB.', 429); return real(what, about, as); };
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('full');
  expect(useQueue.getState().rest!.until - Date.now()).toBeGreaterThan(50 * 60_000);
  expect(show(UploadLine, { songs: null }).text()).toContain('You have begun to send 3 GB. 1 song waits');
});

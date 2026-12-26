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
  lines: [] as { onLine(up: boolean): void }[],
}));
vi.mock('../src/online/client.ts', () => ({
  Refused: class extends Error { constructor(message: string, readonly status: number, readonly again?: number) { super(message); } }, DENIED: 'private', holdLine: () => () => {},
  ask: (what: string, about: object = {}, { as }: { as?: string | null } = {}) => net.ask(what, about, as), read: (path: string) => net.read(path), write: (values: object) => net.write(values),
  client: async () => ({ fb: { serverTimestamp: () => ({ '.sv': 'timestamp' }) } }), person: async () => ({ uid: me()!.id }),
}));
vi.mock('../src/online/live.ts', () => ({
  MESSAGES: 500,
  goLive: (_song: string, hooks: { start: { project: Project; shown: Project }; onLine(up: boolean): void }) => {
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
const { choice, pace, useQueue, watchQueue } = await import('../src/ui/online/queue.ts');
const { KeepBandlabOnline, UploadLine } = await import('../src/ui/online/BandlabOnline.tsx');
const { db } = await import('../src/ui/session.ts');
const { closeSong, openSaved } = await import('../src/ui/song.ts');
watchRoom();
Object.assign(pace, { look: 5, wait: 40, idle: 200 });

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
}
const done = () => expect.poll(() => [useQueue.getState().all > 0, useQueue.getState().waiting.size, useQueue.getState().sending], wait).toEqual([true, 0, null]);

beforeEach(() => {
  begin();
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
  const real = Date.now;
  // Shortly before midnight in UTC.
  const shift = Date.UTC(2027, 0, 6) - 900 - real();
  vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
  begin({ day: 30 });
  await fromBandlab('A', 9, ['A 45678901234567890']);
  await fromBandlab('B', 1, ['B 45678901234567890']);
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('day');
  expect([names(olga), useQueue.getState().rest!.again]).toEqual([['A'], Date.UTC(2027, 0, 6)]);
  const asked = vi.spyOn(net, 'ask');
  await idle();
  expect(asked).not.toHaveBeenCalled();
  await done();
  expect([names(olga), Date.now() >= Date.UTC(2027, 0, 6)]).toEqual([['A', 'B'], true]);
});

it('a song whose sounds are refused halfway goes on with the rest the next day', async () => {
  const real = Date.now;
  const shift = Date.UTC(2027, 0, 6) - 900 - real();
  vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
  begin({ day: 30 });
  await fromBandlab('Big', 1, ['Big 1 78901234567890', 'Big 2 78901234567890']);
  start();
  await expect.poll(() => useQueue.getState().rest?.why, wait).toBe('day');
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

it('what is changed in a song that opened before it was known to be online isn\'t lost', async () => {
  const id = await fromBandlab('Early');
  const real = net.ask;
  let go = () => {};
  net.ask = async (what, about, as) => { if (what === 'create') await new Promise<void>((done_) => { go = done_; }); return real(what, about, as); };
  start();
  await expect.poll(() => useQueue.getState().sending, wait).toBe(id);
  await idle();
  await openSaved(id);
  expect(useOnline.getState().room).toBeNull();
  go();
  await expect.poll(async () => (await keep.links()).length, wait).toBe(1);
  useStudio.getState().edit('Edit', (p) => ({ ...p, notes: 'changed' }));
  // Pressing Share now finds it there and doesn't put it up again.
  await putOnline();
  expect([useOnline.getState().room?.role, useStudio.getState().project.notes, Object.keys(s.database.at('songs') as object).length]).toEqual(['owner', 'changed', 1]);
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
  expect(names(olga)).toEqual(['A']);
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
  expect([asked, names(olga)]).toEqual([['room'], []]);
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
  expect(box.text()).toContain('Only you can open them until you share one.');
  fire(box.get('Keep my BandLab songs online too'), 'onClick');
  await done();
  expect(names(olga)).toEqual(['Told']);
  // Neither shows anything to somebody who isn't in.
  useOnline.setState({ me: { ...account(olga), invited: false } });
  refresh();
  expect([s1.text(), box.text()]).toEqual(['', '']);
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

/** Own sounds on two devices: this one is the real panel, the other one speaks to the same doorman by hand. */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeAll, fire, refresh, show, type Stand } from './dock-kit.ts';
import { FakeDb, openFake } from './fake-db.ts';
import { studio, type Who } from './online/stand-ins.ts';
import { download } from '../src/online/sounds.ts';
import type { MySound } from '../src/storage/db.ts';

const olga: Who = { uid: 'olga0', mail: 'olga@example.test' };
const stan: Who = { uid: 'stan0', mail: 'stan@example.test' };
const net = vi.hoisted(() => ({ ask: async (_what: string, _about: object, _as?: string): Promise<unknown> => ({}), asked: [] as string[] }));
vi.mock('../src/online/client.ts', () => ({
  Refused: class extends Error { constructor(message: string, readonly status: number) { super(message); } }, DENIED: 'private', holdLine: () => () => {},
  ask: (what: string, about: object = {}, { as }: { as?: string } = {}) => { net.asked.push(what); return net.ask(what, about, as); }, read: async () => null, write: async () => {}, client: async () => ({}), person: async () => ({}),
}));
for (const name of ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_DATABASE_URL', 'FIREBASE_PROJECT_ID', 'DOORMAN_URL']) vi.stubEnv(`VITE_${name}`, 'http://only-a-test');
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
const fake = new FakeDb();
vi.stubGlobal('indexedDB', openFake(fake));

const { Refused } = await import('../src/online/client.ts');
const { default: SoundsPanel } = await import('../src/ui/sounds/SoundsPanel.tsx');
const { changeSound, deleteSound, readMine, useMine } = await import('../src/ui/sounds/mine.ts');
const { merge, setOn, syncMine, useSync } = await import('../src/ui/sounds/sync.ts');
const { useOnline } = await import('../src/ui/online/state.ts');
const { db } = await import('../src/ui/session.ts');
const { useToasts } = await import('../src/ui/toast.ts');
const { useSounds } = await import('../src/ui/sounds/state.ts');

let s: ReturnType<typeof studio>;
let line = true;
class Request {
  upload: { onprogress?(e: { loaded: number }): void } = {};
  status = 0;
  onload?(): void; onerror?(): void; onloadend?(): void;
  private to = '';
  open(_: string, to: string) { this.to = to; }
  abort() {}
  send(body: Blob) { void s.net(this.to, { method: 'PUT', body }).then((got) => { this.status = got.status; this.onload?.(); this.onloadend?.(); }); }
}
vi.stubGlobal('XMLHttpRequest', Request);
const { fetch } = globalThis;
vi.stubGlobal('fetch', (...a: Parameters<typeof fetch>) => (line ? s.net(...a) : Promise.reject(new TypeError('Failed to fetch'))));

const me = (id: string) => ({ id, name: 'Olga', email: olga.mail, verified: true, invited: true, admin: true });
const own = (name: string, more: Partial<MySound> = {}): MySound => ({ id: randomUUID(), name, tags: ['rain'], bpm: 90, key: 'Am', duration: 2, ext: 'wav', addedAt: 1000, file: new Blob([`sound of ${name}`], { type: 'audio/wav' }), ...more });
/** Adds them the way the panel does, which then knows of them. */
const add = async (...sounds: MySound[]) => { for (const x of sounds) await db.saveSound(x); await readMine(); };
const there = async () => (await s.ask(olga, { do: 'own' })).body as { sounds: (Omit<MySound, 'file'> & { ready: boolean })[]; gone: Record<string, number> };
const names = () => useMine.getState().sounds.map((x) => x.name).sort();
/** What the other device does. */
const elsewhere = (x: MySound, name: string) => { const { file: _, ...about } = x; return s.ask(olga, { do: 'ownKeep', follows: true, ...about, name, changedAt: Date.now() + 1 }); };

beforeEach(async () => {
  s = studio();
  line = true;
  net.asked = [];
  net.ask = async (what, about, as) => {
    if (!line) throw new TypeError('Failed to fetch');
    const { status, body } = await s.ask(as === stan.uid ? stan : olga, { do: what, ...about });
    if (status !== 200) throw new Refused(body.error, status);
    return body;
  };
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  useOnline.setState({ me: me('olga0') });
  await readMine();
});
afterEach(async () => {
  closeAll();
  // Signing out also ends what is still going on.
  useOnline.setState({ me: null });
  kept.clear();
  for (const { id } of await db.sounds()) await db.deleteSound(id);
  useMine.setState({ stored: [], there: [], sounds: [] });
  useToasts.setState({ toasts: [] });
  vi.restoreAllMocks();
});

describe('what is compared', () => {
  const about = (id: string, changedAt: number, name = id) => ({ id, name, tags: [], bpm: null, key: null, duration: 1, ext: 'wav', addedAt: 1, changedAt });
  const online = (id: string, changedAt: number, ready = true) => ({ ...about(id, changedAt), ready });
  const compare = (here: ReturnType<typeof about>[], gone: Record<string, number>, sounds: ReturnType<typeof online>[], ended: Record<string, number> = {}) => {
    const { take, drop, end, send, there } = merge(here, gone, { sounds, gone: ended });
    return { take: take.map((x) => x.id), drop, end, send: send.map((x) => [x.sound.id, x.about, x.file]), there: there.map((x) => x.id) };
  };
  const none = { take: [], drop: [], end: [], send: [], there: [] };
  it('new ones go both ways, and what is the same stays', () => {
    expect(compare([about('here', 5), about('same', 5)], {}, [online('same', 5), online('there', 5), online('coming', 5, false)])).toEqual({ ...none, send: [['here', true, true]], there: ['there'] });
  });
  it('the later change wins, and a file that is missing there is sent either way', () => {
    expect(compare([about('a', 9), about('b', 5), about('c', 5), about('d', 5)], {}, [online('a', 5), online('b', 9), online('c', 5, false), online('d', 9, false)]))
      .toEqual({ ...none, take: ['b', 'd'], send: [['a', true, false], ['c', false, true], ['d', false, true]] });
  });
  it('a deletion goes both ways, unless the sound was changed after it', () => {
    expect(compare([about('a', 5), about('b', 9)], { c: 7, d: 7, e: 7 }, [online('c', 5), online('d', 9)], { a: 7, b: 7, e: 6 })).toEqual({ ...none, drop: ['a'], end: [['c', 7]], send: [['b', true, true]], there: ['d'] });
    // Deleted here a moment ago, and still stored.
    expect(compare([about('a', 5)], { a: 5 }, [online('a', 5)])).toEqual({ ...none, end: [['a', 5]] });
  });
});

describe('own sounds online', () => {
  it('are asked for only once somebody turns it on', async () => {
    await add(own('Rain'));
    useSounds.setState({ open: true });
    const p = show(SoundsPanel, { placeOf: () => undefined });
    fire(p.all('button').find((b: Stand) => b.words === 'Your sounds')!, 'onClick');
    const button = () => p.all('[role="switch"]').find((x: Stand) => x.words === 'Keep my sounds online');
    expect(button()).toBeDefined();
    expect(p.text()).toContain('Only you can get them there.');
    expect(net.asked).toEqual([]);
    fire(button()!, 'onClick');
    await vi.waitFor(() => { refresh(); expect(p.text()).toContain('1 sound online'); });
    expect((await there()).sounds).toMatchObject([{ name: 'Rain', tags: ['rain'], bpm: 90, key: 'Am', ready: true }]);
    // Another account on the same computer hasn't turned it on.
    net.asked = [];
    useOnline.setState({ me: me('someone') });
    await syncMine();
    useOnline.setState({ me: null });
    await syncMine();
    refresh();
    expect([net.asked, button()]).toEqual([[], undefined]);
  });

  it('from another device are in the list, and are fetched when they are first used', async () => {
    const rain = own('Rain');
    await add(rain);
    setOn(true);
    await syncMine();
    // As on a new device: nothing of it is here.
    await db.deleteSound(rain.id);
    await readMine();
    await syncMine();
    const [sound] = useMine.getState().sounds;
    expect(sound).toMatchObject({ id: rain.id, name: 'Rain', pack: 'Your sounds, not on this device yet', bpm: 90, key: 'Am', moods: ['rain'], seconds: 2 });
    // What is written about it can be changed before that.
    await changeSound(rain.id, { name: 'Tin roof' });
    expect([names(), (await there()).sounds[0]!.name]).toEqual([['Tin roof'], 'Tin roof']);
    line = false;
    await expect(sound!.file()).rejects.toThrow('“Rain” is kept online and couldn\'t be fetched. The online studio can\'t be reached.');
    line = true;
    net.asked = [];
    const files = await Promise.all([sound!.file(), sound!.file()]);
    expect([await files[0]!.text(), files[0]!.type, net.asked]).toEqual(['sound of Rain', 'audio/wav', ['link']]);
    expect(await db.sounds()).toMatchObject([{ id: rain.id, name: 'Tin roof' }]);
    expect(useMine.getState()).toMatchObject({ there: [], sounds: [{ pack: 'Your sounds' }] });
    net.asked = [];
    await syncMine();
    expect(net.asked).toEqual(['own']);
  });

  it('take over the last change and deletions from the other device, and send their own', async () => {
    const [a, b, c] = [own('A'), own('B'), own('C')];
    await add(a, b, c);
    setOn(true);
    await syncMine();
    await elsewhere(a, 'A from there');
    await s.ask(olga, { do: 'ownEnd', id: b.id, changedAt: Date.now() + 1 });
    await changeSound(c.id, { name: 'C from here' });
    await syncMine();
    expect(names()).toEqual(['A from there', 'C from here']);
    expect((await there()).sounds.map((x) => x.name).sort()).toEqual(['A from there', 'C from here']);

    await deleteSound(c.id);
    await syncMine();
    expect([names(), Object.keys((await there()).gone).sort()]).toEqual([['A from there'], [b.id, c.id].sort()]);
    const undo = useToasts.getState().toasts.find((t) => t.text.includes('C from here'))!;
    expect(undo.text).toBe('“C from here” deleted, on your other devices too. Songs that use it keep it.');
    undo.actions![0]!.run();
    await vi.waitFor(async () => expect((await there()).sounds.filter((x) => x.ready).map((x) => x.name).sort()).toEqual(['A from there', 'C from here']));
  });

  it('a deletion without a line goes out later, and what can\'t be sent is named', async () => {
    const [a, b] = [own('A'), own('B')];
    await add(a);
    setOn(true);
    await syncMine();
    line = false;
    await deleteSound(a.id);
    await syncMine();
    expect(useSync.getState()).toMatchObject({ problem: 'The online studio can\'t be reached.', sending: null, looking: false });
    line = true;
    s.bucket.bad = 'refuses';
    await add(b);
    await syncMine();
    expect(names()).toEqual(['B']);
    expect(useSync.getState()).toMatchObject({ failed: ['B'], online: { sounds: 0 } });
    s.bucket.bad = null;
    await syncMine();
    expect(useSync.getState()).toMatchObject({ failed: [], problem: '', online: { sounds: 1 } });
    expect((await there()).sounds).toMatchObject([{ name: 'B', ready: true }]);
  });

  it('those of one account are never sent under another one in the same browser', async () => {
    await s.net('http://database.test/.json', { method: 'PATCH', headers: { authorization: 'Bearer owner' }, body: JSON.stringify({ 'passes/stan@example,test': { at: 1 } }) });
    const [sent, fetched] = [own('Sent'), own('Fetched')];
    await add(sent, fetched);
    setOn(true);
    await syncMine();
    // One of them came down from another device instead.
    await db.deleteSound(fetched.id);
    await readMine();
    await syncMine();
    await useMine.getState().sounds.find((x) => x.name === 'Fetched')!.file();
    expect((await db.sounds()).map((x) => x.account)).toEqual(['olga0', 'olga0']);

    useOnline.setState({ me: me('stan0') });
    await add(own('Nobody\'s'));
    setOn(true);
    await syncMine();
    const his = async () => (await s.ask(stan, { do: 'own' })).body.sounds.map((x: MySound) => x.name);
    expect([await his(), names()]).toEqual([['Nobody\'s'], ['Fetched', 'Nobody\'s', 'Sent']]);
    // Deleted by him it goes from this browser only.
    await deleteSound(sent.id);
    await syncMine();
    expect([names(), useToasts.getState().toasts.at(-1)!.text]).toEqual([['Fetched', 'Nobody\'s'], '“Sent” deleted. Songs that use it keep it.']);
    expect((await there()).sounds.map((x) => x.name).sort()).toEqual(['Fetched', 'Sent']);
  });

  it('a change made while they are compared is neither deleted nor written over', async () => {
    const [a, b] = [own('A'), own('B')];
    await add(a, b);
    setOn(true);
    await syncMine();
    await s.ask(olga, { do: 'ownEnd', id: a.id, changedAt: Date.now() });
    await elsewhere(b, 'B from there');
    const { sounds } = db;
    // Right after the comparison has read what is here.
    vi.spyOn(db, 'sounds').mockImplementationOnce(async () => {
      const here = await sounds.call(db);
      for (const x of here) await db.saveSound({ ...x, name: `${x.name} from here`, changedAt: Date.now() + 5 });
      return here;
    });
    await new Promise((done) => { setTimeout(done, 10); });
    await syncMine();
    expect((await db.sounds()).map((x) => x.name).sort()).toEqual(['A from here', 'B from here']);
    expect((await there()).sounds.map((x) => x.name).sort()).toEqual(['A from here', 'B from here']);
  });

  it('signing out ends what is on its way up or down, between two parts too', async () => {
    s = studio({ part: 4 });
    const rain = own('Rain');
    await add(rain);
    const { net: go } = s;
    let parts = 0;
    let leave = true;
    const counting = (async (...a: Parameters<typeof go>) => {
      const got = await go(...a);
      if (new URL(String(a[0])).pathname.startsWith('/sounds/')) { parts++; if (leave) useOnline.setState({ me: null }); }
      return got;
    }) as typeof go;
    // The bucket is reached through this by the browser only; the doorman has its own way.
    s = { ...s, net: counting };
    setOn(true);
    await syncMine();
    expect([parts, net.asked.filter((x) => x === 'reserve').length, net.asked.includes('finish')]).toEqual([1, 1, false]);

    leave = false;
    useOnline.setState({ me: me('olga0') });
    await syncMine();
    expect((await there()).sounds).toMatchObject([{ ready: true }]);
    await db.deleteSound(rain.id);
    await readMine();
    await syncMine();
    const [sound] = useMine.getState().sounds;
    [parts, leave] = [0, true];
    await expect(sound!.file()).rejects.toThrow('Cancelled');
    expect([parts, await db.sounds()]).toEqual([1, []]);
    // It would have been whole.
    leave = false;
    expect((await download({ as: 'olga0' }, rain.id)).size).toBe(rain.file.size);
  });
});

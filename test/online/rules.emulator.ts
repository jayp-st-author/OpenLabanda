/** The database rules, attacked in the Firebase emulator the way a browser could: with a token and a request. */
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { RULES, tokenOf, type Who } from './stand-ins.ts';

const HOST = `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}`;
/** A database of its own, so that other tests don't get in the way. */
const NS = 'demo-openlabanda-rules';
type Json = Record<string, unknown>;
const NOW = { '.sv': 'timestamp' };

const [olga, ed, lisa, stan, nina] = ['olga', 'ed', 'lisa', 'stan', 'nina'].map((x) => ({ uid: `${x}0`, mail: `${x}@Example.test` })) as [Who, Who, Who, Who, Who];
/** Everybody who may not even read: the last one was in the song, and their sign-in still works. */
const gone: Who = { uid: 'gone0', mail: 'gone@example.test' };
const outsiders: [string, Who | null | string][] = [
  ['signed out', null], ['without a pass', nina], ['with a pass, but not in the song', stan], ['removed', gone], ['the owner with an unverified address', { ...olga, verified: false }],
  ['the owner without a pass', { ...olga, mail: 'other@example.test' }], ['a forged token', 'a.b.c'],
];

async function request(who: Who | null | string | 'server', method: string, path: string, body?: unknown, query: Record<string, string> = {}): Promise<{ ok: boolean; status: number; body: any }> {
  const url = new URL(`${HOST}/${path}.json`);
  url.searchParams.set('ns', NS);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  if (who && who !== 'server') url.searchParams.set('auth', typeof who === 'string' ? who : tokenOf(who));
  const got = await fetch(url, { method, headers: who === 'server' ? { authorization: 'Bearer owner' } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { ok: got.ok, status: got.status, body: await got.json() };
}
const server = async (values: Json) => { expect((await request('server', 'PATCH', '', values)).ok).toBe(true); };
const at = async (path: string) => (await request('server', 'GET', path)).body;
const write = async (who: Who | null | string, values: Json) => { const { ok, status } = await request(who, 'PATCH', '', values); expect([200, 400, 401]).toContain(status); return ok; };

let song = '';
beforeAll(async () => {
  const got = await fetch(`${HOST}/.settings/rules.json?ns=${NS}`, { method: 'PUT', headers: { authorization: 'Bearer owner' }, body: JSON.stringify(RULES) });
  expect(await got.json()).toEqual({ status: 'ok' });
  expect((await request('server', 'PUT', '', {})).ok).toBe(true);
});
beforeEach(async () => {
  song = randomUUID();
  await server({
    ...Object.fromEntries([olga, ed, lisa, stan, gone].map(({ mail }) => [`passes/${mail.toLowerCase().replaceAll('.', ',')}`, { at: 1 }])),
    [`songs/${song}`]: { title: 'Ours', owner: 'olga0', by: 'Olga', created: 1 },
    [`members/${song}`]: { olga0: { role: 'owner', name: 'Olga' }, ed0: { role: 'editor', name: 'Ed' }, lisa0: { role: 'listener', name: 'Lisa' } },
    [`mine/ed0/${song}`]: 'editor', [`edits/${song}`]: { last: 0, at: 1 }, [`sounds/${song}/a`]: { file: 'f', bytes: 1, ready: true },
    'invites/x': { song, mail: 'nina@example.test' }, 'published/p': { by: 'olga0', name: 'Out' }, 'pictures/p': 'data:', 'pictures/ed0': 'data:', 'masters/p': { k: '{}' }, 'names/ed': { id: 'ed0' }, 'bandsongs/b': { x: 'olga0' }, 'files/f': { key: 'k' }, store: { used: 1 }, bucket: 'its id', look: { at: 1 }, 'reports/p/ed0': { reason: 'law', name: 'Ed', at: 1 }, 'reported/ed0': { p: 1 }, [`own/ed0/${randomUUID()}`]: { name: 'Rain', changedAt: 1 }, [`sounds/ed0/${randomUUID()}`]: { file: 'f', bytes: 1, ready: true },
  });
});

interface Batch { who?: Who | null | string; client?: string; n?: number; number?: number; by?: string; changes?: unknown }
/** What the app writes for one batch, as separate places so that a test can spoil each. */
const batch = ({ who = ed, client = randomUUID(), n = 1, number = 1, by, changes = '[{"at":[]}]' }: Batch): Json => {
  const uid = by ?? (who as Who).uid;
  return { [`edits/${song}/last`]: number, [`edits/${song}/at`]: NOW, [`edits/${song}/list/${number}`]: { client, n, by: uid, changes }, [`edits/${song}/clients/${client}`]: { uid, n } };
};
const send = (b: Batch, more: Json = {}) => write(b.who === undefined ? ed : b.who, { ...batch(b), ...more });

test('members read their song and nothing else; nobody else reads anything', async () => {
  const places = [`songs/${song}`, `members/${song}`, `sounds/${song}`, `edits/${song}`, `saves/${song}`, `messages/${song}`, `here/${song}`];
  const closed = ['', 'together', 'together/ed0', 'together/ed0/answers', 'songs', 'members', 'edits', 'mine', 'passes', 'passes/ed@example,test', 'invites', 'invites/x', 'files', 'files/f', 'store', 'bucket', 'look', 'people', 'people/ed0', 'sounds', 'messages', 'here', 'saves', 'published', 'published/p', 'pictures', 'pictures/p', 'pictures/ed0', 'masters', 'masters/p', 'names', 'names/ed', 'bands', 'crew', 'talk', 'mybands', 'bandsongs', 'bandsongs/b', 'own', 'own/ed0', 'sounds/ed0', 'reports', 'reports/p', 'reports/p/ed0', 'reported', 'reported/ed0'];
  for (const who of [olga, ed, lisa]) for (const place of places) expect((await request(who, 'GET', place)).ok, `${who.uid} ${place}`).toBe(true);
  for (const [name, who] of outsiders) for (const place of places) expect((await request(who, 'GET', place)).ok, `${name}: ${place}`).toBe(false);
  for (const who of [olga, ed, stan, null]) for (const place of closed) expect((await request(who, 'GET', place)).ok, `${place}`).toBe(false);
  expect((await request(ed, 'GET', 'mine/ed0')).body).toEqual({ [song]: 'editor' });
  for (const who of [olga, null, { ...ed, verified: false }]) expect((await request(who, 'GET', 'mine/ed0')).ok).toBe(false);
});

test('nobody writes what only the doorman may, not even the owner', async () => {
  const before = await at('');
  const values: Json = {
    'together/ed0/answers/stan0': true, 'together/ed0/songs': null, 'together/ed0/left': null,
    'passes/nina@example,test': { at: 1 }, [`members/${song}/ed0/role`]: 'owner', [`members/${song}/nina0`]: { role: 'editor', name: 'Nina' }, [`members/${song}/lisa0`]: null, [`songs/${song}/owner`]: 'ed0', [`songs/${song}`]: null,
    [`songs/${randomUUID()}`]: { title: 'x', owner: 'ed0' }, [`mine/ed0/${song}`]: 'owner', [`sounds/${song}/b`]: { file: 'f', bytes: 1, ready: true }, [`sounds/${song}/a`]: null, 'files/f/gone': true, store: null, 'store/used': 0, bucket: 'other',
    'invites/y': { song, role: 'owner' }, 'invites/x': null, 'people/ed0/name': 'Olga', 'people/ed0/handle': 'olga', 'names/ed': null, 'names/new': { id: 'ed0' }, 'own/ed0/x': { name: 'Mine' }, 'sounds/ed0/x': { file: 'f' }, 'published/p': null, 'published/q': { by: 'ed0' }, 'published/p/copy': true, 'pictures/p': null, 'pictures/ed0': 'x', 'masters/p/k': '[]', 'reports/p/ed0': null, 'reports/p/stan0': { reason: 'law' }, 'reported/ed0': null, 'people/ed0/gone': 1,
    [`songs/${song}/band`]: 'b', [`songs/${song}/listen`]: 'p', [`members/${song}/ed0/own`]: 'owner', [`members/${song}/stan0`]: { role: 'editor', name: 'Stan', band: 'b' }, 'bands/b': { name: 'Mine', owner: 'ed0' }, 'crew/b/ed0': { role: 'owner', name: 'Ed' }, 'mybands/ed0/b': 'owner', 'bandsongs/b': null, [`edits/${song}`]: null, [`edits/${song}/list`]: null, [`edits/${song}/clients`]: null, [`saves/${song}`]: null, [`messages/${song}`]: null,
    [`here/${song}`]: null, [`here/${song}/lisa0`]: null, 'something/else': 1, [`edits/${song}/more`]: 1,
  };
  for (const who of [olga, ed, stan, nina, null]) for (const [place, value] of Object.entries(values)) expect(await write(who, { [place]: value }), `${who?.uid} ${place}`).toBe(false);
  expect(await at('')).toEqual(before);
});

test('an owner stays in a retiring song but cannot add edits, versions or messages', async () => {
  await server({ [`songs/${song}/retiring`]: randomUUID() });
  expect((await request(olga, 'GET', `songs/${song}`)).ok).toBe(true);
  expect(await send({ who: olga })).toBe(false);
  expect(await write(olga, { [`saves/${song}/list/${randomUUID()}`]: { name: 'Keep', number: 0, by: olga.uid, at: NOW } })).toBe(false);
  expect(await write(olga, { [`messages/${song}/${randomUUID()}`]: { by: olga.uid, text: 'Hi', name: 'Olga', at: NOW } })).toBe(false);
});

test('a batch gets the next number, from people who may edit', async () => {
  const client = randomUUID();
  expect(await send({ client })).toBe(true);
  expect(await send({ client, n: 2, number: 2 })).toBe(true);
  expect(await send({ who: olga, number: 3 })).toBe(true);
  for (const [name, who] of [...outsiders, ['a listener', lisa] as const]) expect(await send({ who, by: typeof who === 'object' && who ? who.uid : 'ed0', number: 4 }), name).toBe(false);
  expect(await at(`edits/${song}/last`)).toBe(3);
  expect(Object.values(await at(`edits/${song}/list`)).filter(Boolean)).toHaveLength(3);
  // A role that has changed counts at once.
  await server({ [`members/${song}/ed0/role`]: 'listener' });
  expect(await send({ number: 4 })).toBe(false);
  await server({ [`members/${song}/ed0`]: null });
  expect(await send({ number: 4 })).toBe(false);
});

test('numbers have no gaps, and nobody writes twice, for someone else or half', async () => {
  const client = randomUUID();
  const theirs = randomUUID();
  expect(await send({ client })).toBe(true);
  expect(await send({ who: olga, client: theirs, number: 2 })).toBe(true);
  const before = await at(`edits/${song}`);
  const good = { client, n: 2, number: 3 };
  const bad: [string, Batch, Json?][] = [
    ['skips a number', { ...good, number: 4 }], ['repeats a number', { ...good, number: 2 }], ['number zero', { ...good, number: 0 }], ['a number that isn\'t whole', { ...good, number: 2.5 }],
    ['skips an n', { ...good, n: 3 }], ['repeats an n', { ...good, n: 1 }], ['begins a new client at 2', { ...good, client: randomUUID() }],
    ['someone else\'s client', { ...good, client: theirs }], ['someone else\'s name', { ...good, by: 'olga0' }], ['someone else\'s name on the batch only', good, { [`edits/${song}/clients/${client}`]: { uid: 'ed0', n: 2 }, [`edits/${song}/list/3`]: { client, n: 2, by: 'olga0', changes: '[]' } }],
    ['takes over a client', good, { [`edits/${song}/clients/${theirs}`]: { uid: 'ed0', n: 2 } }], ['another client moves along', good, { [`edits/${song}/clients/${randomUUID()}`]: { uid: 'ed0', n: 1 } }],
    ['changes an old batch', good, { [`edits/${song}/list/1/changes`]: '[1]' }], ['removes an old batch', good, { [`edits/${song}/list/1`]: null }], ['a second batch', good, { [`edits/${song}/list/4`]: { client, n: 3, by: 'ed0', changes: '[]' } }],
    ['too large', { ...good, changes: 'x'.repeat(1_000_001) }], ['not a text', { ...good, changes: [{ at: [] }] }], ['nothing', { ...good, changes: '' }], ['more than a batch', good, { [`edits/${song}/list/3/extra`]: 1 }], ['a client with another form', { ...good, client: 'x' }],
    ['no time', good, { [`edits/${song}/at`]: 5 }], ['more about a client', good, { [`edits/${song}/clients/${client}/admin`]: true }],
  ];
  for (const [name, b, more] of bad) expect(await send(b, more), name).toBe(false);
  const all = batch({ ...good });
  for (const place of Object.keys(all)) {
    const { [place]: _, ...rest } = all;
    expect(await write(ed, rest), `without ${place}`).toBe(false);
    expect(await write(ed, { [place]: all[place] }), `only ${place}`).toBe(false);
    expect(await write(ed, { [place]: null }), `deletes ${place}`).toBe(false);
  }
  for (const place of ['last', 'at', 'list/1', 'list/2', `clients/${client}`, `clients/${client}/n`, `clients/${theirs}/uid`, 'list/1/by']) for (const value of [null, 7, 'ed0']) expect(await write(ed, { [`edits/${song}/${place}`]: value }), place).toBe(false);
  expect(await at(`edits/${song}`)).toEqual(before);
  expect(await send({ ...good, changes: 'x'.repeat(1_000_000) })).toBe(true);
});

test('of many who want the same number one gets it, and large numbers work too', async () => {
  const got = await Promise.all(Array.from({ length: 12 }, (_, i) => send({ who: i % 2 ? ed : olga })));
  expect(got.filter(Boolean)).toHaveLength(1);
  for (const last of [999, 123_456, 9_999_999, 12_345_678]) {
    await server({ [`edits/${song}`]: { last, at: 1 } });
    expect(await send({ number: last + 1 }), String(last)).toBe(true);
    expect(await send({ number: last + 1 })).toBe(false);
  }
});

test('a song that was deleted takes no more edits, messages or people', async () => {
  await server(Object.fromEntries(['songs', 'members', 'edits'].map((x) => [`${x}/${song}`, null])));
  expect(await send({})).toBe(false);
  await server({ [`members/${song}/ed0`]: { role: 'editor', name: 'Ed' } });
  expect(await send({})).toBe(false);
});

const message = (who: Who, change: Json = {}, key: string = randomUUID()): Json => ({ [`messages/${song}/${key}`]: { by: who.uid, name: { olga0: 'Olga', ed0: 'Ed', lisa0: 'Lisa' }[who.uid] ?? 'X', text: 'Hello', at: NOW, ...change } });
test('everyone in the song writes messages, each under their own name, and nobody changes one', async () => {
  const key = randomUUID();
  for (const who of [olga, ed, lisa]) expect(await write(who, message(who)), who.uid).toBe(true);
  expect(await write(ed, message(ed, {}, key))).toBe(true);
  for (const [name, who] of outsiders) expect(await write(who, message(typeof who === 'object' && who ? who : ed)), name).toBe(false);
  for (const change of [{ by: 'olga0' }, { name: 'Olga' }, { name: null }, { text: '' }, { text: '   ' }, { text: 'x'.repeat(2001) }, { text: 5 }, { at: 5 }, { at: null }, { kind: 'joined' }, { more: 1 }]) expect(await write(ed, message(ed, change)), JSON.stringify(change).slice(0, 60)).toBe(false);
  for (const value of [message(ed, { text: 'Changed' }, key), message(olga, {}, key), { [`messages/${song}/${key}`]: null }, { [`messages/${song}/${key}/text`]: 'x' }]) for (const who of [ed, olga]) expect(await write(who, value)).toBe(false);
  expect(await write(ed, message(ed, {}, 'short'))).toBe(false);
  expect(await write(ed, message(ed, { text: 'x'.repeat(2000) }))).toBe(true);
  expect(Object.keys((await request(lisa, 'GET', `messages/${song}`, undefined, { orderBy: '"at"', limitToLast: '2' })).body)).toHaveLength(2);
});

test('everyone says for themselves where they are', async () => {
  const tab = 'a';
  const here = (uid: string, value: unknown = { who: '{}', at: NOW }, t: string = tab) => ({ [`here/${song}/${uid}/${t}`]: value });
  for (const who of [olga, ed, lisa]) expect(await write(who, here(who.uid))).toBe(true);
  for (const [name, who] of outsiders) expect(await write(who, here(typeof who === 'object' && who ? who.uid : 'ed0')), name).toBe(false);
  for (const value of [undefined, null]) expect(await write(ed, here('olga0', value))).toBe(false);
  for (const value of [{ who: {}, at: NOW }, { who: 'x'.repeat(501), at: NOW }, { who: '{}', at: 5 }, { who: '{}' }, { who: '{}', at: NOW, more: 1 }, 'x']) expect(await write(ed, here('ed0', value))).toBe(false);
  expect(await write(ed, here('ed0', { who: 'x'.repeat(500), at: NOW }))).toBe(true);
  // Four tabs each, and no more: otherwise one person could fill the database.
  for (const t of ['b', 'c', 'd']) expect(await write(ed, here('ed0', undefined, t)), t).toBe(true);
  for (const t of ['e', 'aa', 'A', '0', 'x', randomUUID()]) expect(await write(ed, here('ed0', undefined, t)), t).toBe(false);
  // Whoever was removed may still take themselves away, and only themselves.
  await server({ [`members/${song}/ed0`]: null });
  expect(await write(ed, here('ed0'))).toBe(false);
  expect(await write(ed, here('ed0', null))).toBe(true);
  expect(await write(ed, here('lisa0', null))).toBe(false);
});

interface Save { number?: number; name?: string | null; by?: string; project?: unknown; key?: string; base?: boolean; at?: unknown }
const save = (who: Who, { number = 0, name = null, by = who.uid, project = '{}', key = randomUUID(), base = !name, at: when = NOW }: Save = {}): Json => ({
  [`saves/${song}/list/${key}`]: { number, by, at: when, ...(name === null ? {} : { name }) }, [`saves/${song}/songs/${key}`]: project, ...(base ? { [`saves/${song}/base`]: { key, number } } : {}),
});
test('new people start from what the owner saved, whatever an editor saves', async () => {
  const start = randomUUID();
  expect(await write(olga, save(olga, { key: start }))).toBe(true);
  expect(await send({})).toBe(true);
  const named = randomUUID();
  expect(await write(ed, save(ed, { name: 'Mine', key: named, number: 1 }))).toBe(true);
  const before = await at(`saves/${song}`);
  const bad: [string, Who, Json][] = [
    ['an editor without a name', ed, save(ed, { base: false })], ['an editor as the start', ed, save(ed)], ['an editor\'s named one as the start', ed, save(ed, { name: 'x', base: true })], ['points to their own', ed, { [`saves/${song}/base`]: { key: named, number: 1 } }],
    ['a listener', lisa, save(lisa, { name: 'x' })], ['ahead of the song', olga, save(olga, { number: 2 })], ['below zero', olga, save(olga, { number: -1 })], ['half a number', olga, save(olga, { number: 0.5 })], ['someone else\'s name', ed, save(ed, { name: 'x', by: 'olga0' })],
    ['another time', ed, save(ed, { name: 'x', at: 5 })], ['too large', olga, save(olga, { project: 'x'.repeat(5_000_001) })], ['not a text', olga, save(olga, { project: { a: 1 } })], ['a long name', ed, save(ed, { name: 'x'.repeat(257) })], ['an empty name', ed, save(ed, { name: '' })],
    ['writes over one', ed, save(ed, { name: 'x', key: named })], ['only the song', ed, { [`saves/${song}/songs/${randomUUID()}`]: '{}' }], ['only the line', ed, { [`saves/${song}/list/${randomUUID()}`]: { number: 0, by: 'ed0', at: NOW, name: 'x' } }],
    ['changes a song', olga, { [`saves/${song}/songs/${start}`]: '{"x":1}' }], ['no start', olga, { [`saves/${song}/base`]: null }], ['a start that isn\'t there', olga, { [`saves/${song}/base`]: { key: randomUUID(), number: 0 } }], ['the start with another number', olga, { [`saves/${song}/base`]: { key: start, number: 1 } }],
    ['a named one as the start', olga, { [`saves/${song}/base`]: { key: named, number: 1 } }],
  ];
  for (const [name, who, value] of bad) expect(await write(who, value), name).toBe(false);
  for (const [name, who] of outsiders) expect(await write(who, save(typeof who === 'object' && who ? who : ed, { name: 'x' })), name).toBe(false);
  expect(await at(`saves/${song}`)).toEqual(before);
  const newer = randomUUID();
  expect(await write(olga, save(olga, { number: 1, key: newer }))).toBe(true);
  expect(await write(olga, { [`saves/${song}/base`]: { key: start, number: 0 } })).toBe(false);

  const remove = (key: string) => ({ [`saves/${song}/list/${key}`]: null, [`saves/${song}/songs/${key}`]: null });
  expect(await write(ed, remove(named))).toBe(false);
  expect(await write(olga, remove(newer)), 'the one that new people start from').toBe(false);
  for (const place of Object.keys(remove(named))) expect(await write(olga, { [place]: null }), 'half').toBe(false);
  for (const key of [named, start]) expect(await write(olga, remove(key))).toBe(true);
  expect(Object.keys((await at(`saves/${song}`)).songs)).toEqual([newer]);
});

/** A band with Olga and Stan in it. The song is Olga's, and Stan is in it through the band only. */
async function band(): Promise<string> {
  const id = randomUUID();
  await server({
    [`bands/${id}`]: { name: 'Band', owner: 'olga0', created: 1 }, [`pictures/${id}`]: 'data:', [`crew/${id}`]: { olga0: { role: 'owner', name: 'Olga' }, stan0: { role: 'member', name: 'Stan' } }, [`mybands/stan0/${id}`]: 'member',
    [`bandsongs/${id}/${song}`]: 'olga0', [`songs/${song}/band`]: id, [`members/${song}/stan0`]: { role: 'editor', name: 'Stan', band: id }, [`members/${song}/lisa0`]: { role: 'editor', name: 'Lisa', own: 'listener', band: id },
  });
  return id;
}
const hello = (id: string, who: Who, change: Json = {}, key: string = randomUUID()): Json => ({ [`talk/${id}/${key}`]: { by: who.uid, name: { olga0: 'Olga', stan0: 'Stan' }[who.uid] ?? 'X', text: 'Hello', at: NOW, ...change } });

test('a band\'s people read it and write its messages, and nobody else does', async () => {
  const id = await band();
  const inside = ['bands', 'crew', 'talk', 'pictures'];
  for (const place of inside) for (const who of [olga, stan]) expect((await request(who, 'GET', `${place}/${id}`)).ok, place).toBe(true);
  const strangers = outsiders.filter(([name]) => name !== 'with a pass, but not in the song');
  for (const place of inside) for (const [name, who] of [...strangers, ['in the song only', ed] as const]) expect((await request(who, 'GET', `${place}/${id}`)).ok, `${name}: ${place}`).toBe(false);
  expect([(await request(stan, 'GET', 'mybands/stan0')).body, (await request(olga, 'GET', 'mybands/stan0')).ok, (await request(stan, 'GET', `bandsongs/${id}`)).ok]).toEqual([{ [id]: 'member' }, false, false]);
  const key = randomUUID();
  expect(await write(stan, hello(id, stan, {}, key))).toBe(true);
  expect(await write(olga, hello(id, olga))).toBe(true);
  for (const [name, who] of [...strangers, ['in the song only', ed] as const]) expect(await write(who, hello(id, typeof who === 'object' && who ? who : stan)), name).toBe(false);
  for (const change of [{ by: 'olga0' }, { name: 'Olga' }, { text: ' ' }, { text: 'x'.repeat(2001) }, { at: 5 }, { kind: 'joined' }]) expect(await write(stan, hello(id, stan, change)), JSON.stringify(change).slice(0, 40)).toBe(false);
  for (const value of [hello(id, stan, { text: 'Changed' }, key), { [`talk/${id}/${key}`]: null }, { [`talk/${id}`]: null }, { [`crew/${id}/stan0/role`]: 'owner' }, { [`crew/${id}/ed0`]: { role: 'member', name: 'Ed' } }, { [`bands/${id}/owner`]: 'stan0' }, { [`pictures/${id}`]: 'x' }]) for (const who of [stan, olga]) expect(await write(who, value)).toBe(false);
  await server({ [`crew/${id}/stan0`]: null });
  for (const place of inside) expect((await request(stan, 'GET', `${place}/${id}`)).ok, place).toBe(false);
  expect(await write(stan, hello(id, stan))).toBe(false);
});

test('a way in through a band ends with the band, whatever is left behind', async () => {
  const id = await band();
  const places = ['songs', 'members', 'sounds', 'edits', 'saves', 'messages', 'here'];
  const reads = async (who: Who) => new Set(await Promise.all(places.map(async (x) => (await request(who, 'GET', `${x}/${song}`)).ok)));
  const writes = async (who: Who, number: number) => [await send({ who, number }), await write(who, { [`messages/${song}/${randomUUID()}`]: { by: who.uid, name: who === stan ? 'Stan' : 'Lisa', text: 'Hello', at: NOW } }), await write(who, { [`here/${song}/${who.uid}/a`]: { who: '{}', at: NOW } })];
  expect([[...await reads(stan)], await writes(stan, 1)]).toEqual([[true], [true, true, true]]);
  const line = await at(`crew/${id}/stan0`);
  for (const left of [{ [`crew/${id}/stan0`]: null }, { [`songs/${song}/band`]: null }, { [`songs/${song}/band`]: randomUUID() }]) {
    await server({ [`crew/${id}/stan0`]: line, [`songs/${song}/band`]: id });
    expect([...await reads(stan)]).toEqual([true]);
    await server(left);
    expect([[...await reads(stan)], await writes(stan, 2)], JSON.stringify(left)).toEqual([[false], [false, false, false]]);
  }
  // Lisa isn't in the band, but in the song by name: to listen.
  expect([[...await reads(lisa)], await writes(lisa, 2)]).toEqual([[true], [false, true, true]]);
});

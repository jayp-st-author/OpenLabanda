import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { database, editor, listener, owner, bandmate } from './online-db.ts';
import { goLive } from '../src/online/live.ts';
import { openSong, saveVersion } from '../src/online/songs.ts';
import { pack, unpack } from '../src/online/sounds.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

let d: Awaited<ReturnType<typeof database>>;
const users = new AsyncLocalStorage<string>();
const channels = new Map<string, { status(state: string): void; events: Map<string, (message?: unknown) => void> }>();
const asked: [string, string, Record<string, unknown>][] = [];
const errors: unknown[] = [];
vi.mock('../src/online/client.ts', () => ({
  rpc: (name: string, args: Record<string, unknown>) => { asked.push([users.getStore()!, name, args]); return d.rpc(users.getStore()!, name, args); },
  client: async () => ({
    channel() {
      const handlers = { status: (_: string) => {}, events: new Map<string, (message?: unknown) => void>() };
      channels.set(users.getStore()!, handlers);
      return {
        on(_: string, { event }: { event: string }, callback: (message?: unknown) => void) { handlers.events.set(event, callback); return this; },
        subscribe(fn: (state: string) => void) { handlers.status = fn; fn('SUBSCRIBED'); },
        send: async () => {},
      };
    },
    removeChannel() {},
    auth: { getSession: async () => ({ data: { session: {} } }) },
    realtime: { setAuth: async () => {} },
  }),
}));
beforeAll(async () => { d = await database(); }, 30000);
afterAll(async () => { await d?.db.close(); });

const join = (user: string) => users.run(user, async () => {
  const live = goLive(d.s, {
  start: await openSong(d.s), uploaded: () => true, onChange() {}, onRefused: (reason) => errors.push(reason),
  onPeople() {}, onMembers() {}, onLine() {}, onGone() {}, onError: (error) => errors.push(error), onMessage() {},
  });
  await expect.poll(() => live.connected).toBe(true);
  const { close } = live;
  live.close = () => users.run(user, close);
  return live;
});

test('numbering survives duplicate delivery, a lost notice, offline edits and a pruned log', async () => {
  const { s, rpc, db } = d;
  const first = { s, c: crypto.randomUUID(), seq: 1, edits: [{ at: [], set: { name: 'First' } }] };
  expect(await rpc(owner,'send_batch',first)).toBe(1);
  expect(await rpc(owner,'send_batch',first)).toBe(1);
  const a = await join(owner);
  const b = await join(editor);
  const later = channels.get(editor)!;
  const all = [a,b];
  try {
    later.status('CHANNEL_ERROR');
    a.song.edit({ ...a.song.project, notes: 'Changed online' });
    b.song.edit({ ...b.song.project, name: 'Changed offline' });
    await expect.poll(() => a.song.confirmed.number).toBe(2);
    await db.exec("update batches set at=now()-interval '2 days'");
    await users.run(owner, () => saveVersion(s, a.song.confirmed));
    expect((await db.query('select * from batches')).rows).toHaveLength(0);
    expect(await rpc(owner,'send_batch',first)).toBe(1);
    users.run(editor, () => later.status('SUBSCRIBED'));
    await expect.poll(() => b.song.confirmed.number).toBe(3);
    await users.run(owner, () => a.refresh());
    const c = await join(bandmate);
    all.push(c);
    users.run(editor, () => { later.events.get('batches')!(); later.events.get('batches')!(); });
    expect(c.song.project).toMatchObject({ name: 'Changed offline', notes: 'Changed online' });
    for (const peer of all) expect(peer.song.confirmed).toEqual(c.song.confirmed);
    expect(errors).toEqual([]);
  } finally { for (const peer of all) await peer.close(); }
});

test('others never learn a client id, and one that was used up all the same is replaced', async () => {
  const a = await join(owner);
  try {
    const { client } = a.song.kept;
    a.people.show({ person: owner, name: 'Me', color: '#ffffff', trackId: null, regionIds: [], playhead: 1, playing: false, recording: false });
    const told = () => asked.filter(([who, name]) => who === owner && name === 'tell');
    await expect.poll(() => told().length).toBeGreaterThan(0);
    expect(JSON.stringify(told())).not.toContain(client);

    const theirs = await d.rpc<number>(editor, 'send_batch', { s: d.s, c: client, seq: 1, edits: [{ at: [], set: { name: 'Taken' } }] });
    a.song.edit({ ...a.song.project, notes: 'Mine all the same' });
    await expect.poll(() => a.song.confirmed.number, { timeout: 5000 }).toBe(theirs + 1);
    expect(a.song.confirmed.project).toMatchObject({ name: 'Taken', notes: 'Mine all the same' });
    expect([a.song.settled, a.song.kept.client === client, errors]).toEqual([true, false, []]);
  } finally { await a.close(); }
});

test('only the database says who a message about someone is from', async () => {
  const a = await join(owner);
  try {
    const hear = (payload: unknown) => channels.get(owner)!.events.get('person')!({ payload });
    const who = { person: editor, name: 'Ed', color: '#ffffff', trackId: null, regionIds: [], playhead: 1, playing: false, recording: false };
    hear({ tab: 't', person: listener, who });
    hear({ tab: 't', who });
    expect([...a.people.others.values()]).toEqual([]);
    hear({ tab: 't', person: editor, who });
    // Nobody else can send that tab away.
    hear({ tab: 't', person: listener, who: null });
    expect([...a.people.others.values()]).toMatchObject([{ who }]);
    hear({ tab: 't', person: editor, who: null });
    expect([...a.people.others.values()]).toEqual([]);
  } finally { await a.close(); }
});

test('after many edits the owner\'s app saves the song for new people, and nobody else\'s does', async () => {
  const { s, db } = d;
  const [a, b] = [await join(owner), await join(editor)];
  try {
    await db.query(`insert into batches(song,number,client,n,changes,author)
      select id,number+i,gen_random_uuid(),1,'[{"at":[],"set":{"key":"D"}}]',$2 from songs,generate_series(1,200) i where id=$1`, [s, editor]);
    await db.query('update songs set number=number+200 where id=$1', [s]);
    const saved = async () => (await db.query<{ author: string; behind: number }>('select v.author,(s.number-v.number)::int behind from versions v join songs s on s.id=v.song order by v.number desc,v.at desc limit 1')).rows[0]!;
    await users.run(editor, () => b.refresh());
    await expect.poll(() => b.song.project.key).toBe('D');
    expect((await saved()).behind).toBeGreaterThanOrEqual(200);
    await users.run(owner, () => a.refresh());
    await expect.poll(saved).toEqual({ author: owner, behind: 0 });
    expect(asked.filter(([who, name]) => who === editor && name === 'save_version')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await a.close(); await b.close(); }
}, 15000);

test('lossless WAV packing preserves headers and every byte, and leaves other formats alone', async () => {
  for (const bits of [16,24,32]) for (const channels of [1,2]) {
    const bytes = new Uint8Array(44 + channels * 12345 * bits / 8);
    bytes.set(new TextEncoder().encode('RIFF....WAVE'));
    bytes[22] = channels;
    bytes[34] = bits;
    for (let i=44; i<bytes.length; i+=5) bytes[i]=i;
    const file = new Blob([bytes], { type: 'audio/wav' });
    const small = await pack(file);
    expect(small.size).toBeLessThan(file.size);
    const restored = await unpack(small, file.type);
    expect(Buffer.from(await restored.arrayBuffer()).equals(bytes)).toBe(true);
  }
  const other = new Blob(['another format']);
  expect(await pack(other)).toBe(other);
});

import type { DataSnapshot, Query } from 'firebase/database';
import { type Heard, People, type Presence } from '../share/presence.ts';
import { type Batch, SharedSong, type Numbered, type Options, type Transport } from '../share/session.ts';
import { type Message, messagesOf, type Row } from './chat.ts';
import { type Client, client, DENIED, person, read, Refused } from './client.ts';
import { batchOf, type BatchRow, dropOldVersions, peopleOf, saveVersion, savedNumber, setTitle, type SongPerson } from './songs.ts';

/** After this many edits the owner's app saves the song as it is, so that new people needn't go through all of them. */
const SAVE_EVERY = 200;
/** The newest messages someone gets who opens a song. */
export const MESSAGES = 500;
/** Where the tabs of one person say where they are. The rules allow no others, so nobody can fill the database with them. */
const PLACES = ['a', 'b', 'c', 'd'];
/** As long as that may be. */
const WHO = 500;

interface Hooks extends Omit<Options, 'transport' | 'client'> {
  uploaded: Transport['uploaded'];
  onPeople(others: ReadonlyMap<string, Heard>): void;
  /** The time of the last message that is known here. */
  lastMessage(): number;
  /** Everything said since then, oldest first; some of it may be known. */
  onMessages(messages: Message[]): void;
  /** Everyone in the song, each time someone joined, left or got another role. */
  onMembers(people: SongPerson[]): void;
  /** The line is up, or down. It comes back by itself. */
  onLine(up: boolean): void;
  /** This account may no longer open the song, or it isn't online any more. */
  onGone(): void;
  onError(error: unknown): void;
}

const isPerson = (who: Presence): boolean => (
  typeof who === 'object' && who !== null && /^#[0-9a-f]{6}$/i.test(who.color)
  && (who.trackId === null || typeof who.trackId === 'string') && Array.isArray(who.regionIds) && who.regionIds.length <= 200
  && who.regionIds.every((id) => typeof id === 'string') && Number.isFinite(who.playhead) && typeof who.playing === 'boolean' && typeof who.recording === 'boolean'
);
/** Without what the others know anyway, and with as many of the selected clips as there is room for. */
function inShort({ color, trackId, regionIds, playhead, playing, recording }: Presence, tab: string): string {
  const who = { tab, color, trackId, regionIds: [] as string[], playhead: Math.round(playhead * 1000) / 1000, playing, recording };
  // Imported songs can have ids of any length.
  if (JSON.stringify(who).length > WHO) who.trackId = null;
  for (const id of regionIds) {
    who.regionIds.push(id);
    if (JSON.stringify(who).length > WHO) { who.regionIds.pop(); break; }
  }
  return JSON.stringify(who);
}
const isDenied = (e: unknown): boolean => /permission.denied/i.test(`${(e as { code?: string }).code} ${(e as Error).message}`);

/**
 * The database rules give every edit its number: a batch is only taken when it is exactly the next one. So two people
 * can want the same number, and whoever was slower is refused, finds out why, and asks for the next.
 * Returns at once, also without a connection: the song can be edited and the line comes up when it can.
 */
export function goLive(s: string, hooks: Hooks) {
  /** Tells my tabs apart. Never the client id: whoever knows that one can use it up before me. */
  const tab = crypto.randomUUID().slice(0, 8);
  let on: (Client & { me: string }) | null = null;
  let closed = false;
  let connected = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** What ends with this connection, and what ends with the song. */
  let listeners: (() => void)[] = [];
  let watching = () => {};

  // --- Edits -----------------------------------------------------------------------------------

  /** The batches since this connection began, as the library shows them: with my own already in, before anyone took it. */
  let list: DataSnapshot | null = null;
  /** The highest number that is taken, as far as is known here. */
  let top = 0;
  let sending: Batch | null = null;

  const take = () => {
    if (closed || !list) return;
    const batches: Numbered[] = [];
    list.forEach((x) => {
      const number = Number(x.key);
      if (number <= song.confirmed.number) return;
      const row = x.val() as BatchRow;
      if (row.client === sending?.client && row.n === sending.n) return;
      top = Math.max(top, number);
      batches.push(batchOf(number, row));
    });
    song.hear({ type: 'batches', batches, answer: true });
    void keepUp();
  };

  const send = async (batch: Batch): Promise<void> => {
    // The library itself sends it again when the line was down.
    if (!on || sending) return;
    const { fb, db, me } = on;
    let odd = 0;
    for (let tries = 1; !closed; tries++) {
      const number = Math.max(top, song.confirmed.number) + 1;
      sending = batch;
      try {
        await fb.update(fb.ref(db, `edits/${s}`), {
          last: number, at: fb.serverTimestamp(), [`list/${number}`]: { client: batch.client, n: batch.n, by: me, changes: JSON.stringify(batch.changes) }, [`clients/${batch.client}`]: { uid: me, n: batch.n },
        });
        sending = null;
        top = Math.max(top, number);
        if (closed) return;
        song.hear({ type: 'batches', batches: [{ ...batch, number }] });
        const name = batch.changes.findLast((c) => 'set' in c && !c.at.length && 'name' in c.set);
        if (name && 'set' in name) setTitle(s, String(name.set.name)).catch(hooks.onError);
        void keepUp();
        return;
      } catch (e) {
        sending = null;
        if (closed) return;
        if (!isDenied(e)) { hooks.onError(e); return; }
      }
      try {
        const [role, last, known] = await Promise.all([read<string>(`members/${s}/${me}/role`), read<number>(`edits/${s}/last`), read<{ uid: string; n: number }>(`edits/${s}/clients/${batch.client}`)]);
        if (closed) return;
        if (known && known.uid !== me) { song.hear({ type: 'taken', client: batch.client }); return; }
        // It got there the first time, and only the answer was lost.
        if (known && known.n >= batch.n) { take(); return; }
        if (role === 'listener') { song.hear({ type: 'refused', n: batch.n, reason: 'You can only listen to this song.' }); return; }
        // Nothing is in the way any more, as when a role was changed and changed back. If it still isn't taken after that, it never will be.
        if ((last ?? 0) < number && ++odd > 2) { song.hear({ type: 'refused', n: batch.n, reason: 'The online studio didn\'t take your last change. Make it again, and if that doesn\'t help, reload the page.' }); return; }
        top = Math.max(top, last ?? 0);
      } catch (e) {
        if (closed) return;
        if (e instanceof Refused && e.message === DENIED) void shutOut(); else hooks.onError(e);
        return;
      }
      // Someone was faster. With many at once, not everybody should come back at the same moment.
      if (tries > 1) await new Promise((done) => { setTimeout(done, Math.random() * 40 * Math.min(tries, 10)); });
    }
  };

  let role: string | undefined;
  let saved: number | null = null;
  let saveAfter = 0;
  const keepUp = async () => {
    const state = song.confirmed;
    if (role !== 'owner' || !state.number || Date.now() < saveAfter) return;
    saveAfter = Date.now() + 60_000;
    try {
      saved ??= await savedNumber(s);
      if (!closed && state.number - saved >= SAVE_EVERY) {
        await saveVersion(s, state);
        saved = state.number;
        await dropOldVersions(s);
      }
      saveAfter = 0;
    } catch (e) { hooks.onError(e); }
  };

  // --- People ----------------------------------------------------------------------------------

  let names = new Map<string, string>();
  let here: Record<string, Record<string, { who: string; at: number }>> = {};
  /** What was heard last from each tab. */
  const heard = new Map<string, number>();
  /** Which of my places this tab has. Null: none yet, or all are taken, and then the others don't see this tab. */
  let mine: string | null = null;
  let looked = false;
  const look = () => {
    const now = new Set<string>();
    for (const [id, tabs] of Object.entries(here)) for (const [t, x] of Object.entries(tabs)) {
      // Where in the database it is says whose it is; what they say about that doesn't count.
      const name = names.get(id);
      if (name === undefined || typeof x?.who !== 'string') continue;
      let who: Presence & { tab?: unknown };
      try { who = JSON.parse(x.who) as Presence; } catch { continue; }
      if (id === on?.me && who?.tab === tab) continue;
      // Two of my tabs took the same place, and the other one was later.
      if (id === on?.me && t === mine) { on.fb.onDisconnect(placeOf(t)).cancel().catch(hooks.onError); mine = null; people.again(); }
      const key = `${id} ${t}`;
      now.add(key);
      if (heard.get(key) === x.at) continue;
      heard.set(key, x.at);
      if (isPerson(who)) people.hear(key, { ...who, person: id, name });
    }
    for (const key of [...heard.keys()]) if (!now.has(key)) { heard.delete(key); people.hear(key, null); }
  };
  const placeOf = (t: string) => on!.fb.ref(on!.db, `here/${s}/${on!.me}/${t}`);
  const tell = (who: Presence | null) => {
    if (!on || !connected || !looked) return;
    const { fb, db, me } = on;
    if (who && !mine) {
      // One whose tab is long silent is free too.
      mine = PLACES.find((t) => !people.others.has(`${me} ${t}`)) ?? null;
      // The database does this by itself as soon as the line is gone, however it went.
      if (mine) fb.onDisconnect(placeOf(mine)).remove().catch(hooks.onError);
    }
    if (!mine) return;
    fb.update(fb.ref(db, `here/${s}/${me}`), { [mine]: who && { who: inShort(who, tab), at: fb.serverTimestamp() } }).catch(hooks.onError);
  };

  const song = new SharedSong({
    ...hooks, client: 'client' in hooks.start ? hooks.start.client : crypto.randomUUID(), transport: { uploaded: hooks.uploaded, ask: take, send: (batch) => void send(batch), tell },
  });
  const people = new People(tell, hooks.onPeople);

  // --- The line --------------------------------------------------------------------------------

  const down = () => {
    for (const stop of listeners) stop();
    listeners = [];
    list = null;
    looked = false;
    mine = null;
    if (!connected) return;
    connected = false;
    song.disconnect();
    hooks.onLine(false);
  };
  const up = () => {
    if (!on || connected || closed) return;
    const { fb, db, me } = on;
    connected = true;
    const listen = (q: Query, change: (x: DataSnapshot) => void) => { listeners.push(fb.onValue(q, (x) => { if (!closed) change(x); }, () => void shutOut())); };
    const place = (what: string) => fb.ref(db, `${what}/${s}`);
    listen(place('members'), (x) => {
      const all = peopleOf(x.val());
      names = new Map(all.map((p) => [p.id, p.name]));
      role = all.find((p) => p.id === me)?.role;
      if (!role) { void shutOut(); return; }
      hooks.onMembers(all);
      look();
    });
    // From the first one that isn't here, so that a line that comes and goes doesn't bring everything again.
    listen(fb.query(fb.ref(db, `edits/${s}/list`), fb.orderByKey(), fb.startAt(String(song.confirmed.number + 1))), (x) => { list = x; take(); });
    listen(fb.query(place('messages'), fb.orderByChild('at'), fb.startAt(hooks.lastMessage()), fb.limitToLast(MESSAGES)), (x) => hooks.onMessages(messagesOf(x.val() as Record<string, Row> | null)));
    listen(place('here'), (x) => {
      here = x.val() ?? {};
      look();
      if (!looked) { looked = true; people.again(); }
    });
    song.connect();
    hooks.onLine(true);
  };

  let looking = false;
  /** The database no longer lets this person listen. That can also be a sign-in that ran out, so ask again with a new one. */
  const shutOut = async (): Promise<void> => {
    if (closed || looking) return;
    looking = true;
    down();
    try {
      await read(`members/${s}/${on!.me}/role`, {}, true);
      looking = false;
      // Only a moment later, so that this can't go round and round.
      retry = setTimeout(up, 2000);
    } catch (e) {
      looking = false;
      if (closed) return;
      if (e instanceof Refused && e.message === DENIED) { hooks.onGone(); return; }
      hooks.onError(e);
      retry = setTimeout(() => void shutOut(), 5000);
    }
  };

  const join = async () => {
    try {
      const [lib, { uid }] = [await client(), await person()];
      if (closed) return;
      on = { ...lib, me: uid };
      const { fb, db } = lib;
      fb.goOnline(db);
      watching = fb.onValue(fb.ref(db, '.info/connected'), (x) => { if (x.val()) up(); else down(); });
    } catch (e) {
      hooks.onError(e);
      if (!closed) retry = setTimeout(() => void join(), 5000);
    }
  };
  // The browser notices a lost network long before the line does.
  const onOffline = () => on?.fb.goOffline(on.db);
  const onOnline = () => on?.fb.goOnline(on.db);
  globalThis.addEventListener?.('offline', onOffline);
  globalThis.addEventListener?.('online', onOnline);
  void join();

  const timer = setInterval(() => { song.tick(); people.tick(); }, 50);
  return {
    song, people,
    get connected() { return connected; },
    close() {
      if (closed) return;
      people.leave();
      closed = true;
      clearInterval(timer);
      clearTimeout(retry);
      globalThis.removeEventListener?.('offline', onOffline);
      globalThis.removeEventListener?.('online', onOnline);
      for (const stop of listeners) stop();
      watching();
      connected = false;
      song.disconnect();
      // Only a hundred lines may be open at a time, so none stays open without a song.
      on?.fb.goOffline(on.db);
    },
  };
}
export type Live = ReturnType<typeof goLive>;

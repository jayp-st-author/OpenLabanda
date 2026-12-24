import { type Heard, People, type Presence } from '../share/presence.ts';
import { SharedSong, type Options, type Transport } from '../share/session.ts';
import { client, rpc } from './client.ts';
import { catchUp, saveVersion } from './songs.ts';

/** After this many edits the owner's app saves the song as it is, so that new people needn't go through all of them. */
const SAVE_EVERY = 200;

interface Hooks extends Omit<Options, 'transport' | 'client'> {
  uploaded: Transport['uploaded'];
  onPeople(others: ReadonlyMap<string, Heard>): void;
  onMessage(): void;
  /** Someone joined, left or got another role. */
  onMembers(): void;
  /** The line is up, or down. It comes back by itself. */
  onLine(up: boolean): void;
  /** This account may no longer open the song, or it isn't online any more. */
  onGone(): void;
  onError(error: unknown): void;
}

const isPerson = (who: Presence): boolean => (
  typeof who.person === 'string' && typeof who.name === 'string' && who.name.length <= 80 && /^#[0-9a-f]{6}$/i.test(who.color)
  && (who.trackId === null || typeof who.trackId === 'string') && Array.isArray(who.regionIds) && who.regionIds.length <= 200
  && who.regionIds.every((id) => typeof id === 'string') && Number.isFinite(who.playhead) && typeof who.playing === 'boolean' && typeof who.recording === 'boolean'
);

/**
 * Broadcast is a wake-up call. Only the database can confirm edits or speak for a chat author.
 * Returns at once, also without a connection: the song can be edited and the line comes up when it can.
 */
export function goLive(s: string, hooks: Hooks) {
  /** What others know this tab by. Never the client id: whoever knows that one can use it up before me. */
  const tab = crypto.randomUUID();
  let line: { drop(): void } | null = null;
  let closed = false;
  let connected = false;
  /** Which connection is being read on. An answer that never comes must not hold up the next one. */
  let reading = 0;
  let connection = 0;
  let again = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const failed = (error: unknown) => {
    if ((error as Error | null)?.message === 'This song is private.') hooks.onGone(); else hooks.onError(error);
  };
  const refresh = async () => {
    if (closed || !connected) return;
    if (reading === connection) { again = true; return; }
    const mine = reading = connection;
    try {
      do {
        again = false;
        const response = await catchUp(s, song.kept.client, song.confirmed.number);
        if (closed || mine !== connection) continue;
        song.hear(response);
        void keepUp(response.saved);
      } while (again && connected && !closed && mine === connection);
    } catch (error) { if (!closed && mine === connection) failed(error); }
    finally { if (reading === mine) reading = 0; }
  };
  let saveAfter = 0;
  const keepUp = async (saved: number | null) => {
    const state = song.confirmed;
    if (saved === null || state.number - saved < SAVE_EVERY || Date.now() < saveAfter) return;
    saveAfter = Date.now() + 60_000;
    try { await saveVersion(s, state); saveAfter = 0; } catch (e) { hooks.onError(e); }
  };
  const transport: Transport = {
    uploaded: hooks.uploaded,
    ask: () => void refresh(),
    send(batch) {
      void rpc<number>('send_batch', { s, c: batch.client, seq: batch.n, edits: batch.changes }).then((number) => {
        if (!closed) song.hear({ type: 'batches', batches: [{ ...batch, number }] });
      }, (e) => {
        if (closed) return;
        if (e.message === 'Choose another client id.') { song.hear({ type: 'taken', client: batch.client }); return; }
        // Keep pending edits on connection failures. The same sequence number is retried.
        if ([400, 403, 409].includes(e.status)) song.hear({ type: 'refused', n: batch.n, reason: e.message });
        else hooks.onError(e);
      });
    },
    tell(who) { if (connected) void rpc('tell', { s, tab, who }).catch(hooks.onError); },
  };
  const song = new SharedSong({ ...hooks, client: 'client' in hooks.start ? hooks.start.client : crypto.randomUUID(), transport });
  const people = new People(transport.tell, hooks.onPeople);

  const down = () => {
    if (!connected) return;
    connected = false;
    song.disconnect();
    hooks.onLine(false);
  };
  const join = async () => {
    clearTimeout(retry);
    try {
      const db = await client();
      if (!(await db.auth.getSession()).data.session) throw new Error('Not signed in.');
      // Without it the first request to join goes out before the sign-in is known, and is turned away.
      await db.realtime.setAuth();
      if (closed || line) return;
      const channel = db.channel('song:' + s, { config: { private: true } });
      const mine = { drop: () => { void db.removeChannel(channel); } };
      line = mine;
      channel.on('broadcast', { event: 'batches' }, () => void refresh())
        .on('broadcast', { event: 'messages' }, () => hooks.onMessage())
        .on('broadcast', { event: 'members' }, () => { hooks.onMembers(); void refresh(); })
        .on('broadcast', { event: 'person' }, ({ payload }) => {
          // The database says whose message this is, so nobody can speak for someone else's tab.
          if (typeof payload?.tab !== 'string' || typeof payload.person !== 'string' || payload.tab === tab) return;
          const who = payload.who as Presence | null;
          if (who === null || (who && isPerson(who) && who.person === payload.person)) people.hear(`${payload.person} ${payload.tab}`, who);
        })
        .subscribe((status) => {
          if (closed || line !== mine) return;
          if (status === 'SUBSCRIBED') {
            connected = true;
            connection++;
            people.again();
            song.connect();
            hooks.onLine(true);
            hooks.onMessage();
            return;
          }
          down();
          // The library joins again after errors, but not when the server has closed the channel, as it does when a sign-in runs out.
          if (status === 'CLOSED') {
            line = null;
            mine.drop();
            retry = setTimeout(() => void join(), 1000);
          }
        });
    } catch (e) {
      hooks.onError(e);
      if (!closed) retry = setTimeout(() => void join(), 5000);
    }
  };
  // The browser notices a lost network long before the line does.
  const onOffline = () => down();
  const onOnline = () => {
    if (closed || connected) return;
    line?.drop();
    line = null;
    void join();
  };
  globalThis.addEventListener?.('offline', onOffline);
  globalThis.addEventListener?.('online', onOnline);
  void join();

  const timer = setInterval(() => { song.tick(); people.tick(); }, 50);
  // The last notification can be lost without another one to reveal the gap.
  const check = setInterval(() => void refresh(), 30_000);
  return {
    song, people, refresh,
    get connected() { return connected; },
    close() {
      if (closed) return;
      people.leave();
      closed = true;
      connected = false;
      clearInterval(timer);
      clearInterval(check);
      clearTimeout(retry);
      globalThis.removeEventListener?.('offline', onOffline);
      globalThis.removeEventListener?.('online', onOnline);
      song.disconnect();
      line?.drop();
      line = null;
    },
  };
}
export type Live = ReturnType<typeof goLive>;

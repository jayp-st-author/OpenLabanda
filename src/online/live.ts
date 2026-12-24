import { People, type Presence } from '../share/presence.ts';
import { SharedSong, type Options, type Transport } from '../share/session.ts';
import { client, rpc } from './client.ts';
import { catchUp, saveVersion } from './songs.ts';

interface Hooks extends Omit<Options, 'transport' | 'client'> {
  uploaded: Transport['uploaded'];
  onPeople(others: ReadonlyMap<string, Presence>): void;
  onMessage(): void;
  onError(error: unknown): void;
}

/** Broadcast is a wake-up call. Only the database can confirm edits or speak for a chat author. */
export async function goLive(s: string, hooks: Hooks) {
  const db = await client();
  const id = crypto.randomUUID();
  const channel = db.channel('song:' + s, { config: { private: true } });
  let closed = false;
  let connected = false;
  let reading = false;
  let again = false;
  const refresh = async () => {
    if (closed || !connected) return;
    if (reading) { again = true; return; }
    reading = true;
    try {
      do {
        again = false;
        const response = await catchUp(s, id, song.confirmed.number);
        if (!closed) song.hear(response);
      } while (again && connected && !closed);
    } catch (error) { hooks.onError(error); }
    finally { reading = false; }
  };
  const transport: Transport = {
    uploaded: hooks.uploaded,
    ask: () => void refresh(),
    send(batch) {
      void rpc<number>('send_batch', { s, c: id, seq: batch.n, edits: batch.changes }).then((number) => {
        if (closed) return;
        song.hear({ type: 'batches', batches: [{ ...batch, number }] });
        if (number % 200 === 0 && song.confirmed.number === number) void saveVersion(s, song.confirmed).catch(hooks.onError);
      }, (e) => {
        if (closed) return;
        // Keep pending edits on connection failures. The same sequence number is retried.
        if ([400, 403, 409].includes(e.status)) song.hear({ type: 'refused', n: batch.n, reason: e.message });
        else hooks.onError(e);
      });
    },
    tell(who) {
      if (connected) void channel.send({ type: 'broadcast', event: 'person', payload: { client: id, who } }).catch(hooks.onError);
    },
  };
  const song = new SharedSong({ ...hooks, client: id, transport });
  const people = new People(transport.tell, hooks.onPeople);
  channel.on('broadcast', { event: 'batches' }, () => void refresh())
    .on('broadcast', { event: 'messages' }, hooks.onMessage)
    .on('broadcast', { event: 'person' }, ({ payload }) => {
      if (!payload || typeof payload.client !== 'string' || payload.client === id) return;
      const who = payload.who;
      if (who !== null && !(who && typeof who.name === 'string' && who.name.length <= 80 && /^#[0-9a-f]{6}$/i.test(who.color)
        && (who.trackId === null || typeof who.trackId === 'string') && Number.isFinite(who.playhead) && typeof who.recording === 'boolean')) return;
      people.hear(payload.client, who);
    })
    .subscribe((status) => {
      if (closed) return;
      connected = status === 'SUBSCRIBED';
      if (connected) { song.connect(); hooks.onMessage(); }
      else song.disconnect();
    });
  const timer = setInterval(() => { song.tick(); people.tick(); }, 50);
  // The last notification can be lost without another one to reveal the gap.
  const check = setInterval(() => void refresh(), 30000);
  return {
    song, people, refresh,
    close() {
      closed = true;
      clearInterval(timer);
      clearInterval(check);
      people.leave();
      song.disconnect();
      return db.removeChannel(channel);
    },
  };
}

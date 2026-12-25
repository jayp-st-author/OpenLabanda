import type { DataSnapshot, Query } from 'firebase/database';
import { type Message, messagesOf, type Row } from './chat.ts';
import { ask, client, DENIED, holdLine, person, read, Refused } from './client.ts';
import type { Person } from './people.ts';

/** A fixed group that shares songs. `pictured`: when its picture was changed, if it has one. */
export interface Band { id: string; name: string; role: 'owner' | 'member'; pictured?: number }
export type Mate = Person & { role: Band['role'] };

export async function bands(): Promise<Band[]> {
  const mine = Object.entries(await read<Record<string, Band['role']>>(`mybands/${(await person()).uid}`) ?? {});
  const all = await Promise.all(mine.map(async ([id, role]): Promise<Band[]> => {
    try {
      const band = await read<{ name: string; pictured?: number }>(`bands/${id}`);
      return band ? [{ id, role, name: band.name, pictured: band.pictured }] : [];
    } catch (e) {
      // Taken out of it just now.
      if (e instanceof Refused && e.status === 403) return [];
      throw e;
    }
  }));
  return all.flat().sort((a, b) => a.name.localeCompare(b.name));
}
const pictures = new Map<string, Promise<string | null>>();
/** Fetched once for each change of it, because every look costs from what may be downloaded in a month. */
export function bandPicture({ id, pictured }: Band): Promise<string | null> {
  if (!pictured) return Promise.resolve(null);
  const key = `${id} ${pictured}`;
  let job = pictures.get(key);
  if (!job) {
    job = read<string>(`pictures/${id}`);
    job.catch(() => pictures.delete(key));
    pictures.set(key, job);
  }
  return job;
}

export const makeBand = async (name: string, picture: string | null) => (await ask<{ band: string }>('bandNew', { name, picture })).band;
export const changeBand = (band: string, change: { name?: string; picture?: string | null }) => ask('bandEdit', { band, ...change });
/** Also how someone leaves by themselves. `links`: how many open invitation links could let them in again. */
export const leaveBand = (band: string, who: string) => ask<{ links?: number }>('bandOut', { band, person: who });
export const deleteBand = (band: string) => ask('bandEnd', { band });
/** Null takes the song out of its band. */
export const moveToBand = (song: string, band: string | null) => ask('bandSong', { song, band });

/** The newest messages of a band that are shown. */
const MESSAGES = 100;
interface Hooks { people(people: Mate[]): void; messages(messages: Message[]): void; /** This account is no longer in the band. */ gone(): void }
/** Who is in a band and what they say, as it happens. Returns what ends it. */
export function watchBand(band: string, hooks: Hooks): () => void {
  let closed = false;
  let stops: (() => void)[] = [];
  let letGo = () => {};
  let again: ReturnType<typeof setTimeout> | undefined;
  const later = (e: unknown, ms: number) => { console.debug('Online:', e); if (!closed) again = setTimeout(() => void listen(), ms); };
  /** The database no longer lets this person listen. That can also be a sign-in that ran out, so ask again with a new one. */
  const shutOut = async (): Promise<void> => {
    if (!stops.length) return;
    for (const stop of stops) stop();
    stops = [];
    try {
      const { uid } = await person();
      if (!await read(`crew/${band}/${uid}`, {}, true)) throw new Refused(DENIED, 403);
      later('listens again', 2000);
    } catch (e) {
      if (closed) return;
      if (e instanceof Refused && e.message === DENIED) hooks.gone(); else later(e, 5000);
    }
  };
  const listen = async (): Promise<void> => {
    try {
      const [lib, { uid }] = [await client(), await person()];
      if (closed) return;
      const { fb, db } = lib;
      letGo();
      letGo = holdLine(lib);
      const on = (q: Query, change: (x: DataSnapshot) => void) => { stops.push(fb.onValue(q, (x) => { if (!closed) change(x); }, () => void shutOut())); };
      on(fb.ref(db, `crew/${band}`), (x) => {
        const crew = Object.entries(x.val() as Record<string, { role: Band['role']; name: string }> | null ?? {});
        if (!crew.some(([id]) => id === uid)) { void shutOut(); return; }
        hooks.people(crew.map(([id, { role, name }]) => ({ id, role, name: String(name) })).sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.name.localeCompare(b.name)));
      });
      on(fb.query(fb.ref(db, `talk/${band}`), fb.orderByChild('at'), fb.limitToLast(MESSAGES)), (x) => hooks.messages(messagesOf(x.val() as Record<string, Row> | null)));
    } catch (e) { later(e, 5000); }
  };
  void listen();
  return () => {
    closed = true;
    clearTimeout(again);
    for (const stop of stops) stop();
    letGo();
  };
}

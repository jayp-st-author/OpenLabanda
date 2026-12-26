/**
 * What this browser remembers about songs that are also online: which one belongs to which, the messages, and
 * edits the server hasn't got yet. Beside the songs' own storage, because it is written while you work.
 *
 *   links   small, one per song
 *   outbox  messages that aren't sent yet, each on its own: two tabs with the same song each add theirs
 *   states  the shared song with its unsent edits, one for each tab that had it open. A tab only writes its own, so
 *           two tabs with the same song can't write over each other's edits
 */
import type { Id } from '../../model/types.ts';
import type { Message } from '../../online/chat.ts';
import type { Role } from '../../online/songs.ts';
import type { Kept } from '../../share/session.ts';

/** `key` is a UUID, the one the message gets online. */
export interface Outgoing { key: string; text: string; at: string }
export interface Link {
  /** The song in this browser. */
  id: Id;
  /** The song online. */
  song: string;
  /** Whose account it was opened with. */
  person: string;
  name: string;
  role: Role;
  messages: Message[];
  /** The time of the last message that was read. */
  seen: number;
  /** A new name from the Library, for when the song is opened. */
  renamed?: string;
  /** It went online from this browser, and not all of its sounds are known to be there. */
  unsent?: boolean;
  /** Nobody has opened it since, so the song's own storage has the newest of it. */
  unopened?: boolean;
}

let opening: Promise<IDBDatabase> | null = null;
const open = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('openlab-online', 2);
  request.onupgradeneeded = ({ oldVersion }) => {
    if (!oldVersion) for (const name of ['links', 'states']) request.result.createObjectStore(name);
    request.result.createObjectStore('outbox');
  };
  request.onsuccess = () => {
    request.result.onversionchange = () => { request.result.close(); opening = null; };
    resolve(request.result);
  };
  request.onerror = () => { opening = null; reject(request.error); };
});

/** Everything `work` does is stored together or not at all. */
async function transact<T>(mode: IDBTransactionMode, work: (links: IDBObjectStore, states: IDBObjectStore, outbox: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const tx = (await open()).transaction(['links', 'states', 'outbox'], mode);
  return new Promise((resolve, reject) => {
    const request = work(tx.objectStore('links'), tx.objectStore('states'), tx.objectStore('outbox'));
    tx.oncomplete = () => resolve(request?.result as T);
    tx.onabort = () => reject(tx.error);
  });
}

/** Slots and messages have UUIDs, always this long. */
const SLOT = 36;
const keyOf = (id: Id, slot: string): string => `${slot} ${id}`;
const isOf = (id: Id) => (key: IDBValidKey): boolean => String(key).slice(SLOT + 1) === id;

export const keep = {
  links: () => transact<Link[]>('readonly', (links) => links.getAll()),
  slots: async (id: Id): Promise<string[]> => (await transact<IDBValidKey[]>('readonly', (_, states) => states.getAllKeys())).filter(isOf(id)).map((key) => String(key).slice(0, SLOT)),
  state: (id: Id, slot: string) => transact<Kept | undefined>('readonly', (_, states) => states.get(keyOf(id, slot))),
  put: (link: Link, slot?: string, state?: Kept) => transact<void>('readwrite', (links, states) => { links.put(link, link.id); if (slot && state) states.put(state, keyOf(link.id, slot)); }),
  rename: (id: Id, renamed: string) => transact<void>('readwrite', (links) => {
    const link = links.get(id);
    link.onsuccess = () => { if (link.result) links.put({ ...link.result, renamed }, id); };
  }),
  /** All of its sounds are online. */
  sent: (id: Id) => transact<void>('readwrite', (links) => {
    const link = links.get(id);
    link.onsuccess = () => { if (link.result) links.put({ ...link.result, unsent: undefined }, id); };
  }),
  drop: (id: Id, slot: string) => transact<void>('readwrite', (_, states) => { states.delete(keyOf(id, slot)); }),
  outbox: async (id: Id): Promise<Outgoing[]> => (await transact<(Outgoing & { id: Id })[]>('readonly', (_, _states, outbox) => outbox.getAll()))
    .filter((m) => m.id === id).map(({ id: _, ...m }) => m).sort((a, b) => (a.at < b.at ? -1 : 1)),
  say: (id: Id, message: Outgoing) => transact<void>('readwrite', (_, _states, outbox) => { outbox.put({ ...message, id }, keyOf(id, message.key)); }),
  said: (id: Id, key: string) => transact<void>('readwrite', (_, _states, outbox) => { outbox.delete(keyOf(id, key)); }),
  remove: (id: Id) => transact<void>('readwrite', (links, states, outbox) => {
    links.delete(id);
    for (const store of [states, outbox]) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => { for (const key of keys.result.filter(isOf(id))) store.delete(key); };
    }
  }),
};

// --- Songs from BandLab that go online by themselves -------------------------------------------

const BANDLAB = 'openlab:bandlab-online';
/** What somebody chose in this browser. `told`: they know of it, and nothing is sent before. `making`: with which key a song was last asked for, until the answer is known. */
export interface Choice { on: boolean; told: boolean; paused: boolean; making?: { id: Id; key: string } }
/** `songs`: whose each is, so that it never goes up under another account. Empty: it was taken offline, or is somebody else's, and stays here. */
interface Bandlab { people: Record<string, Partial<Choice>>; songs: Record<Id, string> }
const bandlab = (): Bandlab => {
  const none: Bandlab = { people: {}, songs: {} };
  try { return { ...none, ...JSON.parse(globalThis.localStorage?.getItem(BANDLAB) ?? '{}') as Partial<Bandlab> }; } catch { return none; }
};
const write = (all: Bandlab): void => globalThis.localStorage?.setItem(BANDLAB, JSON.stringify(all));
export const isChoice = (key: string | null): boolean => key === BANDLAB;
export const choiceOf = (person: string | undefined): Choice => ({ on: true, told: false, paused: false, ...(person ? bandlab().people[person] : {}) });
export function choose(person: string, change: Partial<Choice>): void {
  const all = bandlab();
  write({ ...all, people: { ...all.people, [person]: { ...all.people[person], ...change } } });
}
/** Those that are nobody's yet are now this person's. Returns whose each is. */
export function claim(ids: Id[], person: string): Record<Id, string> {
  const all = bandlab();
  const free = ids.filter((id) => all.songs[id] === undefined);
  if (!free.length) return all.songs;
  const songs = { ...all.songs, ...Object.fromEntries(free.map((id) => [id, person])) };
  write({ ...all, songs });
  return songs;
}
export const stayOffline = (id: Id): void => { const all = bandlab(); write({ ...all, songs: { ...all.songs, [id]: '' } }); };

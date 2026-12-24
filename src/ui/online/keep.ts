/**
 * What this browser remembers about songs that are also online: which one belongs to which, the messages, and
 * edits the server hasn't got yet. Beside the songs' own storage, because it is written while you work.
 *
 *   links   small, one per song
 *   states  the shared song with its unsent edits, under the same id
 */
import type { Id } from '../../model/types.ts';
import type { Message } from '../../online/chat.ts';
import type { Role } from '../../online/songs.ts';
import type { Kept } from '../../share/session.ts';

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
  outbox: Outgoing[];
  /** The last message that was read. */
  seen: number;
}

let opening: Promise<IDBDatabase> | null = null;
const open = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('openlab-online', 1);
  request.onupgradeneeded = () => { for (const name of ['links', 'states']) request.result.createObjectStore(name); };
  request.onsuccess = () => {
    request.result.onversionchange = () => { request.result.close(); opening = null; };
    resolve(request.result);
  };
  request.onerror = () => { opening = null; reject(request.error); };
});

/** Everything `work` does is stored together or not at all. */
async function transact<T>(mode: IDBTransactionMode, work: (links: IDBObjectStore, states: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const tx = (await open()).transaction(['links', 'states'], mode);
  return new Promise((resolve, reject) => {
    const request = work(tx.objectStore('links'), tx.objectStore('states'));
    tx.oncomplete = () => resolve(request?.result as T);
    tx.onabort = () => reject(tx.error);
  });
}

export const keep = {
  links: () => transact<Link[]>('readonly', (links) => links.getAll()),
  state: (id: Id) => transact<Kept | undefined>('readonly', (_, states) => states.get(id)),
  put: (link: Link, state?: Kept) => transact<void>('readwrite', (links, states) => { links.put(link, link.id); if (state) states.put(state, link.id); }),
  remove: (id: Id) => transact<void>('readwrite', (links, states) => { links.delete(id); states.delete(id); }),
};

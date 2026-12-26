import type { Auth, User } from 'firebase/auth';
import type { Database } from 'firebase/database';
import { config, onlineAvailable } from './config.ts';

type Library = typeof import('./firebase.ts');
export interface Client { fb: Library; auth: Auth; db: Database }
let loading: Promise<Client> | undefined;
/** The library, connected to the online studio. The line to the database only comes up with the first thing that needs it. */
export async function client(): Promise<Client> {
  if (!onlineAvailable) throw new Error('Online songs are not set up here.');
  return loading ??= import('./firebase.ts').then((fb) => {
    const { apiKey, authDomain, databaseURL, projectId, authEmulator } = config;
    const app = fb.initializeApp({ apiKey, authDomain, databaseURL, projectId });
    const auth = fb.initializeAuth(app, { persistence: fb.browserLocalPersistence, popupRedirectResolver: fb.browserPopupRedirectResolver });
    if (authEmulator) fb.connectAuthEmulator(auth, authEmulator, { disableWarnings: true });
    return { fb, auth, db: fb.getDatabase(app) };
  }).catch((e) => { loading = undefined; throw e; });
}

/** With `id` only that one: what was begun under one account must not go on under the next. */
export async function person(id?: string | null): Promise<User> {
  const { auth } = await client();
  await auth.authStateReady();
  if (!auth.currentUser) throw new Error('Sign in first.');
  if (id !== undefined && auth.currentUser.uid !== id) throw new Error('Somebody else is signed in now.');
  return auth.currentUser;
}

let lines = 0;
/** Only a hundred lines may be open at a time, so none stays open when neither a song nor a band needs it. Returns what lets go of it. */
export function holdLine({ fb, db }: Client): () => void {
  lines++;
  fb.goOnline(db);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (!--lines) fb.goOffline(db);
  };
}

/** What a request came back with when it wasn't what was asked for. */
export class Refused extends Error {
  /** `again`: when it may be asked for once more, in ms. */
  constructor(message: string, readonly status: number, readonly again?: number) { super(message); }
}
export const DENIED = 'This song is private.';

/** Asks the doorman, who decides everything about who may do what. `as`: only while that person is signed in. */
export async function ask<T = void>(what: string, about: Record<string, unknown> = {}, { as, signal }: { as?: string | null; signal?: AbortSignal } = {}): Promise<T> {
  const token = await (await person(as)).getIdToken();
  signal?.throwIfAborted();
  const got = await fetch(config.doorman, { signal, method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ do: what, ...about }) });
  const answer = await got.json().catch(() => ({})) as T & { error?: string; again?: number };
  if (!got.ok) throw new Refused(answer.error ?? 'The online studio doesn\'t answer. Try again in a moment.', got.status, answer.again);
  return answer;
}

/**
 * Reads one place in the database, by an ordinary request: unlike the library's own line that isn't one of the
 * 100 connections the free plan allows at a time.
 */
export async function read<T>(path: string, query: Record<string, string> = {}, renew = false): Promise<T | null> {
  const url = new URL(config.databaseURL);
  url.pathname = `/${path}.json`;
  for (const [k, v] of Object.entries({ ...query, auth: await (await person()).getIdToken(renew) })) url.searchParams.set(k, v);
  const got = await fetch(url);
  // It says 401 for both: what the rules don't allow, and a sign-in that ran out.
  if (got.status === 403 || (got.status === 401 && (await got.json().catch(() => null) as { error?: string } | null)?.error === 'Permission denied')) throw new Refused(DENIED, 403);
  if (!got.ok) throw new Refused('The online studio doesn\'t answer. Try again in a moment.', got.status);
  return got.json() as Promise<T | null>;
}

/** Writes several places in the database, all or nothing. The rules in firebase/database.rules.json decide whether it may. */
export async function write(values: Record<string, unknown>): Promise<void> {
  const { fb, db } = await client();
  await person();
  fb.goOnline(db);
  await fb.update(fb.ref(db), values);
}

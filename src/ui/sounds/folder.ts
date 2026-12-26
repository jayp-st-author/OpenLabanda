/** The folder where Splice keeps its sounds on this computer. It is only ever read, and nothing of it is copied until a sound is used. */
import { create } from 'zustand';
import { inWords, isNoMemory } from '../../engine/memory.ts';
import { audioDuration, wavDuration } from '../../import/audio.ts';
import { fromName } from '../../sounds/names.ts';
import type { Recording } from '../../sounds/types.ts';
import { chooseFiles, SOUND } from '../files.ts';
import { audio } from '../session.ts';
import { HAS_TEMPO } from './mine.ts';

type Allowed = (how: { mode: 'read' }) => Promise<PermissionState>;
/** Chrome and Edge have more than the standard that TypeScript knows. */
type Dir = FileSystemDirectoryHandle & { queryPermission: Allowed; requestPermission: Allowed };
declare global { interface Window { showDirectoryPicker?(how: { id: string; mode: 'read' }): Promise<FileSystemDirectoryHandle> } }

interface State {
  /** `new` until the browser's storage was asked, `ask` when the browser wants a click before the folder can be read again. */
  state: 'new' | 'none' | 'ask' | 'here';
  name: string;
  sounds: Recording[];
  looking: boolean;
  problem: string;
  /** Whether the folder is there again on the next visit. */
  stays: boolean;
}
const NONE: State = { state: 'none', name: '', sounds: [], looking: false, problem: '', stays: false };
export const useSplice = create<State>(() => ({ ...NONE, state: 'new' }));

// --- What the browser keeps -----------------------------------------------------------------

/** By itself: a new store in the songs' database would need a new version of it, which waits for every other tab. */
async function stored<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('openlab-splice', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('folder'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const tx = db.transaction(['folder'], mode);
    return await new Promise<T>((resolve, reject) => {
      const request = work(tx.objectStore('folder'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

// --- The files ------------------------------------------------------------------------------

/** `path` begins with the name of the chosen folder. */
interface Found { path: string[]; get(): Promise<File> }
interface Item {
  sound: Recording;
  get(): Promise<File>;
  /** Size and date of the file when its length was looked up. Empty before that. */
  stamp: string;
  /** What the name says. A sound that turns out to be a single hit has none. */
  bpm: number | null;
}

/** Directly in the chosen folder: files of a plug-in, and settings. */
const SKIPPED = /^(instrument|presets)$/i;
const nameOf = (e: unknown): string => (e as Error | null)?.name ?? '';
const isGone = (e: unknown): boolean => nameOf(e) === 'NotFoundError';
const isDenied = (e: unknown): boolean => nameOf(e) === 'NotAllowedError' || nameOf(e) === 'SecurityError';

async function filesIn(dir: FileSystemDirectoryHandle, path: string[]): Promise<Found[]> {
  const found: Found[] = [], deeper: FileSystemDirectoryHandle[] = [];
  try {
    for await (const entry of dir.values()) {
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'directory') { if (path.length > 1 || !SKIPPED.test(entry.name)) deeper.push(entry); }
      else if (SOUND.test(entry.name)) found.push({ path: [...path, entry.name], get: () => entry.getFile() });
    }
  } catch (e) {
    // A folder inside it was deleted just now.
    if (path.length === 1 || !isGone(e)) throw e;
  }
  return [found, ...await Promise.all(deeper.map((d) => filesIn(d, [...path, d.name])))].flat();
}
/** The same from the list that other browsers give. */
const listed = (files: File[]): Found[] => files.flatMap((file) => {
  const path = file.webkitRelativePath.split('/');
  const skip = path.slice(1).some((p) => p.startsWith('.')) || (path.length > 2 && SKIPPED.test(path[1]!)) || !SOUND.test(file.name);
  return skip ? [] : [{ path, get: async () => file }];
});

/** From the pack on, so that it stays the same when the folder above or below is chosen, or Splice's folder moves. */
function placeOf(path: string[]): { key: string; folders: string[] } {
  const packs = path.slice(0, -1).findIndex((p) => /^packs$/i.test(p));
  const inPacks = path.slice(packs + 1);
  const folders = packs >= 0 ? inPacks.slice(0, -1) : path.slice(1, -1);
  return { key: inPacks.join('/').normalize('NFC'), folders: folders.length ? folders : [path[0]!] };
}
/** Shaped like the ids of all other sounds. */
export async function idFor(key: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`splice/${key}`))).slice(0, 16);
  // Version 8 is for ids made in a way of one's own.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

async function itemFor(key: string, { path, get }: Found): Promise<Item> {
  const file = path.at(-1)!, { folders } = placeOf(path);
  const { name, bpm, key: tone, kind, follows } = fromName(file, folders);
  const item: Item = {
    get, stamp: '', bpm,
    sound: {
      type: 'audio', id: await idFor(key), name, pack: folders[0]!, kind, genres: [], moods: [], bpm, key: tone, follows, given: true, seconds: 0, ext: file.split('.').pop()!.toLowerCase(),
      measure: async (glance = false) => { await lengthOf(item, glance); },
      async file() {
        const now = await lengthOf(item, false);
        // A copy, because the song needs it also when Splice deletes the file before the song is saved.
        try { return new File([await now.arrayBuffer()], now.name, { type: now.type }); } catch (e) { throw said(e, item.sound); }
      },
    },
  };
  return item;
}

class Unreadable extends Error {}
function said(e: unknown, { name }: Recording): unknown {
  if (e instanceof Unreadable) return e;
  if (isNoMemory(e)) return inWords(e, `There isn't enough free memory to open “${name}”.`);
  if (isGone(e)) return new Unreadable(`“${name}” is no longer in your Splice folder. Download it again in Splice, then try again.`);
  if (isDenied(e)) {
    disconnect();
    return new Unreadable(`“${name}” can't be read, because your Splice folder isn't connected any more. Connect it again in Sounds, under Splice.`);
  }
  console.error(e);
  return new Unreadable(`“${name}” can't be read. The file may be damaged or still downloading.`);
}

/** Finds out the length if it isn't known, or the file is another one by now. A glance only looks at the beginning of the file. */
async function lookAt(item: Item, glance: boolean): Promise<File> {
  const { sound } = item;
  try {
    const file = await item.get(), stamp = `${file.size} ${file.lastModified}`;
    if (stamp === item.stamp && (glance || sound.seconds)) return file;
    let seconds: number | undefined;
    if (glance) seconds = await wavDuration(file) ?? 0;
    else try { seconds = await audioDuration(file, audio, crypto.randomUUID()); } finally { audio.tidy(); }
    if (seconds === undefined) throw new Error('No sound in it.');
    // The object stays the same one: the Looper and a sound that is being dragged hold on to it.
    item.stamp = stamp;
    sound.seconds = seconds;
    sound.bpm = seconds && seconds < HAS_TEMPO ? null : item.bpm;
    return file;
  } catch (e) { throw said(e, sound); }
}
async function lengthOf(item: Item, glance: boolean): Promise<File> {
  const before = item.sound.seconds;
  const file = await lookAt(item, glance);
  if (item.sound.seconds !== before) tell();
  return file;
}
const tell = (): void => useSplice.setState((s) => ({ sounds: [...s.sounds] }));

// --- Looking through the folder -------------------------------------------------------------

let root: Dir | null = null;
let known = new Map<string, Item>();
/** Goes up with every other folder: what still runs for the one before gives up. */
let round = 0;
let measuring = 0;
let running: Promise<number> | null = null;
let lookedAt = 0;

function reset(to: Partial<State>): void {
  round++;
  measuring++;
  running = null;
  known = new Map();
  useSplice.setState({ ...NONE, ...to });
}
function disconnect(): void {
  const { state, name, stays } = useSplice.getState();
  if (state === 'here') reset({ state: 'ask', name, stays });
}

const order = new Intl.Collator('en', { numeric: true });
/** What was known stays as it is. Returns how many are new. */
async function take(found: Found[], mine: number): Promise<number> {
  const all = new Map<string, Found>();
  // Splice's older and newer folder can both have the same sound.
  for (const f of found) { const { key } = placeOf(f.path); if (!all.has(key)) all.set(key, f); }
  const next = await Promise.all([...all].map(async ([key, f]) => {
    const old = known.get(key);
    if (old) old.get = f.get;
    return [key, old ?? await itemFor(key, f)] as const;
  }));
  if (mine !== round) return 0;
  const fresh = next.filter(([key]) => !known.has(key)).length;
  if (fresh || next.length !== known.size) {
    known = new Map(next.sort(([a], [b]) => order.compare(a, b)));
    useSplice.setState({ sounds: [...known.values()].map((x) => x.sound) });
  }
  void measureAll();
  return fresh;
}

/** Files at a time. */
const SOME = 16;
/** The lengths, a few at a time, so that the page stays quick. The list shows them about once a second. */
async function measureAll(): Promise<void> {
  const mine = ++measuring;
  const left = [...known.values()].filter((x) => !x.stamp && /^wave?$/.test(x.sound.ext));
  let told = Date.now();
  for (let i = 0; i < left.length; i += SOME) {
    // One that can't be read says so when somebody wants it.
    await Promise.all(left.slice(i, i + SOME).map((x) => lookAt(x, true).catch(() => {})));
    await new Promise((resolve) => { setTimeout(resolve); });
    if (mine !== measuring) return;
    if (Date.now() - told > 1000) { tell(); told = Date.now(); }
  }
  if (left.length) tell();
}

async function lookThrough(dir: Dir, mine: number): Promise<number> {
  useSplice.setState({ looking: true });
  try {
    const fresh = await take(await filesIn(dir, [dir.name]), mine);
    if (mine === round) useSplice.setState({ problem: '' });
    return fresh;
  } catch (e) {
    if (mine !== round) return 0;
    if (isDenied(e)) { disconnect(); return 0; }
    console.error(e);
    useSplice.setState({ problem: isGone(e)
      ? `The folder “${dir.name}” can't be found. If it is on a drive that isn't connected, connect it and look again. If it was moved, choose it again.`
      : `The folder “${dir.name}” can't be read right now. Look again in a moment.` });
    return 0;
  } finally {
    if (mine === round) { useSplice.setState({ looking: false }); lookedAt = Date.now(); }
  }
}
/** Returns how many sounds are new. */
export function look(): Promise<number> {
  if (running || !root || useSplice.getState().state !== 'here') return running ?? Promise.resolve(0);
  const now = lookThrough(root, round).finally(() => { if (running === now) running = null; });
  return running = now;
}
const REST_MS = 3000;
/** For when somebody comes back from Splice. */
export function lookSoon(): void { if (Date.now() - lookedAt > REST_MS) void look(); }

// --- What the buttons do --------------------------------------------------------------------

let starting: Promise<void> | null = null;
/** The folder of the last visit. */
export const start = (): Promise<void> => starting ??= (async () => {
  const dir = await stored<Dir | undefined>('readonly', (s) => s.get('splice')).catch((e: unknown) => { console.error(e); return undefined; });
  // Somebody was quicker and chose one.
  if (useSplice.getState().state !== 'new') return;
  if (!dir) { reset({}); return; }
  // Asking again is always possible.
  const allowed = await dir.queryPermission({ mode: 'read' }).catch(() => 'prompt');
  if (useSplice.getState().state !== 'new') return;
  root = dir;
  reset({ state: allowed === 'granted' ? 'here' : 'ask', name: dir.name, stays: true });
  await look();
})();

/** Has to come straight from a click, or the browser doesn't ask. */
export async function connect(): Promise<void> {
  if (!root) return;
  const dir = root, mine = round;
  const allowed = await dir.requestPermission({ mode: 'read' });
  if (mine !== round) return;
  if (allowed !== 'granted') { useSplice.setState({ problem: 'The browser wasn\'t allowed to read the folder. Press the button again and allow it.' }); return; }
  reset({ state: 'here', name: dir.name, stays: true });
  await look();
}

/** Phones and tablets have no folder of Splice, even where their browser can choose one. */
export const canChoose = (): boolean => !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches)
  && (!!window.showDirectoryPicker || (typeof HTMLInputElement === 'function' && 'webkitdirectory' in HTMLInputElement.prototype));

export async function chooseFolder(): Promise<void> {
  if (!window.showDirectoryPicker) {
    const files = await chooseFiles('audio/*', true, true);
    if (!files.length) return;
    root = null;
    reset({ state: 'here', name: files[0]!.webkitRelativePath.split('/')[0]! });
    await take(listed(files), round);
    return;
  }
  let dir: Dir;
  try { dir = await window.showDirectoryPicker({ id: 'splice', mode: 'read' }) as Dir; } catch (e) {
    if (nameOf(e) === 'AbortError') return;
    throw new Error('That folder can\'t be opened. Try again, or choose another one.', { cause: e });
  }
  root = dir;
  reset({ state: 'here', name: dir.name, stays: true });
  const mine = round;
  await Promise.all([look(), stored('readwrite', (s) => s.put(dir, 'splice')).catch((e: unknown) => {
    console.error(e);
    if (mine === round) useSplice.setState({ stays: false });
  })]);
}

export async function forget(): Promise<void> {
  await stored('readwrite', (s) => s.delete('splice'));
  root = null;
  reset({});
}

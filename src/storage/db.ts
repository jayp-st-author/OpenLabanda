/**
 * Projects on this computer, in the browser's IndexedDB.
 *
 *   info      small facts about each project and version, enough to show a list
 *   projects  the projects themselves; versions are stored the same way under their own id
 *   assets    audio files, shared by every project and version that mentions them
 *   takes     recordings that aren't part of a saved song yet: where they belong
 *   pieces    their sound, a few seconds each, under `<take>/<number>`
 *   kits      the user's own sampler kits, each with its sounds, so that they don't depend on any song
 *   originals BandLab's own version of songs that came with a whole library, under its revision id
 *   sounds    audio files the user added to the Sounds panel, for all songs
 */
import type { Asset, Id, InstrumentRef, Project, SamplerPad } from '../model/types.ts';
import { isAsImported } from '../model/ops.ts';
import { aboutOf, type SongAbout } from './about.ts';
import { usedAssets } from './validate.ts';

export interface ProjectInfo {
  id: Id;
  name: string;
  /** Milliseconds since 1970. */
  savedAt: number;
  /** When it first was in this browser. Like `about`, songs from before the Library had them get theirs from `fillAbout`. */
  createdAt?: number;
  about?: SongAbout;
  /** Somebody made it with Duplicate. */
  copy?: true;
  /** From BandLab: whose account it goes online into by itself. Empty: it stays here. Absent: nobody was signed in when it came. */
  whose?: string;
}

export interface VersionInfo extends ProjectInfo {
  /** What the version was kept for, e.g. "Before mixing". */
  label: string;
}

export interface DeletedInfo extends ProjectInfo {
  deletedAt: number;
}

interface Info extends ProjectInfo {
  /** Set while the song is under "Deleted songs". Its versions have nothing: they follow it. */
  deletedAt?: number;
  /** When the studio first found that its time under "Deleted songs" is over. */
  expiredAt?: number;
  /** The project this is a version of; null for a project itself. */
  of: Id | null;
  label: string;
  assets: Id[];
}

/** Where a recording belongs, so it can be put there after a crash. */
export interface TakeInfo {
  projectId: Id;
  trackId: Id;
  trackName: string;
  /** Seconds the performance comes in late; see `Take` in src/engine/recorder.ts. */
  latency: number;
  /** For a sampler pad: its note. */
  pad?: number;
  /** For the timeline: where the song was, at which second of the audio clock, and the loop that was on. */
  from?: number;
  began?: number;
  loop?: { start: number; end: number } | null;
}

/** A recording that was cut off by a crash. */
export interface LostTake extends TakeInfo {
  id: Id;
  /** When it was started, in milliseconds since 1970. */
  startedAt: number;
}

/** A song as BandLab had it. Its files are in `assets`, where the song made from it uses the same ones. */
export interface Original {
  revisionId: string;
  title: string;
  /** Its JSON. As a file it stays on the disk while all originals are looked through. */
  revision: Blob;
  manifest: Record<string, unknown>;
  /** Asset ids by path, as in the exporter's ZIP. */
  files: Record<string, Id>;
  /** When what is here last became more, as an ISO date. */
  received: string;
  /** What is here without a gap: nothing yet, all but BandLab's renders of the tracks, or everything. */
  done: 'no' | 'project' | 'all';
  /** Whether there is more here than in the song made from it, or no song yet. */
  due: boolean;
  /** The song made from it, and that song's `savedAt` then. */
  project: Id | null;
  madeAt: number | null;
  /** When BandLab's list said that the song last changed, as it said it, when this version was found to be the newest. An older exporter doesn't tell. */
  modifiedOn?: string;
  /** BandLab's id of its song, from the same look, when it came with an exporter that didn't say it. */
  song?: Id;
  /** Who was signed in when it began to come over. */
  whose?: string;
}

/** A sampler kit of the user's own, for all songs. */
export interface MyKit {
  id: Id;
  name: string;
  /** What the sampler has for all its pads. */
  params: InstrumentRef['params'];
  pads: SamplerPad[];
  sounds: { asset: Asset; file: Blob }[];
}

/** An audio file of the user's own in the Sounds panel. */
export interface MySound {
  id: Id;
  name: string;
  tags: string[];
  /** Quarter notes a minute; null when it has none, or nobody knows. */
  bpm: number | null;
  /** Such as "F#m". */
  key: string | null;
  /** Whether it is moved to the key of the song. Absent means yes, as soon as its own is known. */
  follows?: boolean;
  /** Seconds. */
  duration: number;
  /** File extension without the dot. */
  ext: string;
  /** Milliseconds since 1970. */
  addedAt: number;
  /** When something of the above was changed last. Absent: not since it was added. */
  changedAt?: number;
  /** Whose it is online: the account it came from or was sent to. Absent: never sent. */
  account?: string;
  file: Blob;
}

/** A piece of a recording, in whatever form the recorder hands it out. */
type Piece = object;

/** The stored copy of a recording that is going on. All of it returns at once; a failing storage only costs the copy. */
export interface TakeCopy {
  /** Use it in the ids of the assets made from the recording: once those are saved, the copy goes by itself. */
  id: Id;
  write(piece: Piece): void;
  /** Add what wasn't known at the start. */
  note(more: Partial<TakeInfo>): void;
  /** The recording was given up. */
  drop(): void;
}

type StoreName = 'info' | 'projects' | 'assets' | 'takes' | 'pieces' | 'kits' | 'originals' | 'sounds';
type Stores = (name: StoreName) => IDBObjectStore;
const SONGS: StoreName[] = ['info', 'projects', 'assets', 'originals'];
const TAKES: StoreName[] = ['takes', 'pieces'];
const KITS: StoreName[] = ['kits'];
const SOUNDS: StoreName[] = ['sounds'];
/** For what the Library shows of old songs. Every tab fills that in for itself, so the others needn't hear of it. */
const ABOUT: StoreName[] = ['info', 'projects'];
/** What each version of the storage added. */
const ADDED: StoreName[][] = [['info', 'projects', 'assets'], TAKES, KITS, ['originals'], SOUNDS];
const DAY = 86_400_000;

/** BandLab's ids of songs deleted for good, and of their versions, so that a library that comes over again leaves them out. */
const DELETED = 'openlab:deleted';
/** How many of them are remembered, two for most songs. The oldest go first. */
const MOST_DELETED = 10_000;
function deletedIds(): string[] {
  try { return JSON.parse(globalThis.localStorage?.getItem(DELETED) ?? '[]') as string[]; } catch { return []; }
}
function rememberDeleted(ids: Iterable<string>): void {
  // Without room for it nothing is lost but this.
  try { globalThis.localStorage?.setItem(DELETED, JSON.stringify([...new Set(ids)].slice(-MOST_DELETED))); } catch (e) { console.warn(e); }
}

const newId = (): Id => crypto.randomUUID();
const result = <T>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

function explain(error: unknown): Error {
  if ((error as Error | null)?.name === 'QuotaExceededError') {
    return new Error('There is no room left to save. Delete songs you don\'t need for good or free up disk space, then save again. Until then, export this song as a project file so nothing is lost.', { cause: error });
  }
  return new Error('Saving in this browser failed. Export the song as a project file so nothing is lost, then reload the page.', { cause: error });
}

/** Whether saving failed because the storage is full. */
export const isFull = (error: unknown): boolean => ((error as Error | null)?.cause as Error | undefined)?.name === 'QuotaExceededError';

/** Every tab holds the lock of this name while it has the song open, and `saveMade` while it replaces the song. */
export const songLock = (id: Id): string => `openlab-song-${id}`;

/** A tab holds it while a recording isn't safe in a saved song. It goes with the tab, also in a crash. */
const takeLock = (id: Id): string => `openlab-take-${id}`;

/** What locks with this prefix are for, held or waited for: by other tabs, or also by this one. */
async function locked(prefix: string, ours = false): Promise<Set<Id>> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return new Set();
  // A lock of our own shows which entries are ours.
  const probe = `openlab-probe-${newId()}`;
  const { held = [], pending = [] } = await locks.request(probe, () => locks.query());
  const me = held.find((l) => l.name === probe)?.clientId;
  return new Set([...held, ...pending].flatMap(({ name, clientId }) => ((ours || clientId !== me) && name?.startsWith(prefix) ? [name.slice(prefix.length)] : [])));
}
/** Songs that are open in any tab, this one included. */
export const openAnywhere = (): Promise<Set<Id>> => locked(songLock(''), true);
const openingLock = (id: Id): string => `openlab-opening-${id}`;
/** Around opening a stored song, from looking up whether it is online until its `songLock` is asked for. */
export const whileOpening = <T>(id: Id, work: () => Promise<T>): Promise<T> => (
  globalThis.navigator?.locks ? navigator.locks.request(openingLock(id), { mode: 'shared' }, work) as Promise<T> : work()
);
/** Does `work` only if no tab has the song open or is opening it, and none can begin to before it is done. */
export const whileClosed = <T>(id: Id, work: () => Promise<T>): Promise<T> => navigator.locks.request(openingLock(id), { ifAvailable: true }, async (got) => {
  if (!got || (await openAnywhere()).has(id)) throw new DOMException('The song was opened.', 'AbortError');
  return work();
}) as Promise<T>;
/** Songs that other tabs have open, or are waiting to have for themselves. */
const openElsewhere = () => locked(songLock(''));

/** Whether one of these assets was made from the recording. */
const madeInto = (take: Id, assets: Id[]): boolean => (
  // Its own takes begin with its id; one recorded over an earlier recording has it at the end.
  assets.some((id) => id === take || id.startsWith(`take-${take}-`) || (id.startsWith('take-') && id.endsWith(`-${take}`)))
);

/** BandLab's id of an original's song in all its versions, if the exporter said which that is. */
export const bandlabSong = ({ manifest, song }: Original): string | undefined => {
  const id = (manifest.song as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' ? id : song;
};
/** BandLab's ids of an original: its version, and its song. */
const bandlabIds = (o: Original): string[] => [o.revisionId, bandlabSong(o) ?? []].flat();

const gone = () => new Error('This project is no longer stored in this browser.');

const versions = new WeakMap<Project, number>();
/** Which saved state of its song this is, if it was loaded or saved here: its `savedAt`, which no other state of the song has. */
export const versionOf = (project: Project): number | undefined => versions.get(project);
/** Another tab saved the song since, so nothing was written. */
export class Replaced extends Error {
  constructor() { super('This song was changed in another tab, so it was not saved over that.'); }
}

export class ProjectDb {
  private readonly name: string;
  private db: Promise<IDBDatabase> | null = null;
  private asked = false;
  /** Copies of recordings made in this tab that aren't saved in a song yet. */
  private readonly copies = new Map<Id, TakeCopy>();
  /** Tells other tabs that the stored songs, kits or sounds changed. */
  private readonly channel: BroadcastChannel | null;

  /** Who is signed in. Filled in by src/ui/online. */
  person = (): string | undefined => undefined;

  constructor(name = 'openlab-studio') {
    this.name = name;
    this.channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name);
  }

  /** Calls `changed` when another tab changed the stored songs, kits or sounds. Returns a function that stops it. */
  watch(changed: () => void): () => void {
    this.channel?.addEventListener('message', changed);
    return () => this.channel?.removeEventListener('message', changed);
  }

  private open(): Promise<IDBDatabase> {
    return this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.name, ADDED.length);
      // Whatever is missing: two versions were called 3 for a while, one with kits and one with originals.
      request.onupgradeneeded = () => {
        for (const store of ADDED.flat()) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      };
      request.onsuccess = () => {
        // Let another tab with a newer version of the app upgrade the storage.
        request.result.onversionchange = () => {
          request.result.close();
          this.db = null;
        };
        resolve(request.result);
      };
      request.onerror = () => {
        this.db = null;
        if (request.error?.name === 'VersionError') reject(new Error('The studio was updated in another tab. Reload this page to go on.'));
        else reject(new Error('This browser doesn\'t allow storing projects here. Private windows often don\'t; use a normal window, or save project files instead.', { cause: request.error }));
      };
    });
  }

  /** Everything in `work` is saved together or not at all. */
  private async transact<T>(mode: IDBTransactionMode, work: (store: Stores) => Promise<T>, stores = SONGS, options?: IDBTransactionOptions): Promise<T> {
    const tx = (await this.open()).transaction(stores, mode, options);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    done.catch(() => {});
    let value: T;
    try {
      value = await work((name) => tx.objectStore(name));
    } catch (e) {
      try { tx.abort(); } catch { /* It already ended. */ }
      // What was still being read when it ended only knows that it did. The transaction knows why.
      throw e instanceof DOMException || !(e instanceof Error) ? explain(tx.error ?? e) : e;
    }
    await done.catch((e) => { throw explain(e); });
    if (mode === 'readwrite' && stores !== TAKES && stores !== ABOUT) this.channel?.postMessage(null);
    return value;
  }

  private async infos(store: Stores): Promise<Info[]> {
    return await result(store('info').getAll()) as Info[];
  }

  /** Projects, the last saved first. */
  async list(): Promise<ProjectInfo[]> {
    const all = await this.transact('readonly', (s) => this.infos(s));
    return all.filter((i) => i.of === null && !i.deletedAt).sort((a, b) => b.savedAt - a.savedAt).map(({ id, name, savedAt, createdAt, about, copy, whose }) => ({ id, name, savedAt, createdAt, about, ...(copy && { copy }), ...(whose !== undefined && { whose }) }));
  }

  /** Deleted songs that can still come back, the last deleted first, and the bytes of audio only they use. */
  async deleted(): Promise<{ songs: DeletedInfo[]; size: number }> {
    return this.transact('readonly', async (s) => {
      const all = await this.infos(s);
      const songs = all.flatMap(({ id, name, savedAt, deletedAt }) => (deletedAt ? [{ id, name, savedAt, deletedAt }] : []));
      const gone = new Set(songs.map((i) => i.id));
      const kept = new Set<Id>();
      const theirs = new Set<Id>();
      for (const i of all) for (const id of i.assets) (gone.has(i.of ?? i.id) ? theirs : kept).add(id);
      const files = await Promise.all([...theirs].filter((id) => !kept.has(id)).map((id) => result(s('assets').get(id)))) as (Blob | undefined)[];
      return { songs: songs.sort((a, b) => b.deletedAt - a.deletedAt), size: files.reduce((sum, f) => sum + (f?.size ?? 0), 0) };
    });
  }

  async load(id: Id): Promise<Project> {
    const [info, project] = await this.transact('readonly', (s) => Promise.all([result(s('info').get(id)), result(s('projects').get(id))])) as [Info?, Project?];
    if (!project) throw gone();
    if (info?.savedAt !== undefined) versions.set(project, info.savedAt);
    return project;
  }

  /** The audio file of an asset. */
  asset(id: Id): Promise<Blob | undefined> {
    return this.transact('readonly', (s) => result(s('assets').get(id))) as Promise<Blob | undefined>;
  }

  /** Without this, the browser may throw projects away when the disk fills up. */
  private askToStay(): void {
    if (this.asked) return;
    this.asked = true;
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
  }

  /**
   * Save a project with any audio that isn't stored yet. Returns what its clips, pads and renders play that
   * is neither stored nor given; the project keeps its place for them. With `after`, see `versionOf`, it fails with
   * `Replaced` when the stored song is another state than that.
   */
  async save(project: Project, assets: ReadonlyMap<Id, Blob> = new Map(), after?: number): Promise<Asset[]> {
    this.askToStay();
    const lost = await this.transact('readwrite', async (s) => {
      if (after !== undefined) {
        const now = await result(s('info').get(project.id)) as Info | undefined;
        // One that was deleted meanwhile comes back.
        if (now?.savedAt !== undefined && now.savedAt !== after) throw new Replaced();
      }
      const stored = new Set(await result(s('assets').getAllKeys()));
      await this.write(s, project, null, '');
      for (const [id, blob] of assets) s('assets').put(blob, id);
      return [...usedAssets(project)].filter((id) => !stored.has(id) && !assets.has(id)).flatMap((id) => project.assets[id] ?? []);
    });
    // Recordings that are now part of the song need no copy any more.
    if (assets.size || this.copies.size) {
      const saved = Object.keys(project.assets);
      await this.dropTakes((id, take) => take.projectId === project.id && madeInto(id, saved)).catch(console.warn);
    }
    return lost;
  }

  /** Returns when it was saved, as the lists show it. `made`: from this original, just as it came. */
  private async write(s: Stores, project: Project, of: Id | null, label: string, id = project.id, made?: Original): Promise<number> {
    const savedAt = Date.now();
    const info: Info = { id, name: project.name, savedAt, of, label, assets: Object.keys(project.assets) };
    if (of === null) {
      const old = await result(s('info').get(id)) as Info | undefined;
      // Each state has a time of its own, also several in the same millisecond. Further ahead than that, the clock was wrong.
      if (old && old.savedAt >= savedAt && old.savedAt < savedAt + 1000) info.savedAt = old.savedAt + 1;
      versions.set(project, info.savedAt);
      // Somebody else may have signed in since an original came, so that says whose it is.
      // Of a song from before that was noted, when it was saved last is the oldest that is known here.
      Object.assign(info, { createdAt: old ? old.createdAt ?? old.savedAt : savedAt, about: aboutOf(project, made && true), ...(old?.copy && { copy: true }), whose: (old ?? made ?? { whose: this.person() }).whose } satisfies Partial<Info>);
    }
    s('info').put(info, id);
    s('projects').put(project, id);
    return info.savedAt;
  }

  async rename(id: Id, name: string): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const [info, project] = await Promise.all([result(s('info').get(id)), result(s('projects').get(id))]) as [Info?, Project?];
      if (!info || !project) throw gone();
      s('info').put({ ...info, name }, id);
      s('projects').put({ ...project, name }, id);
    });
  }

  /** Give a song a picture, or none. As with its name, that isn't a change of the song that would move it up in the list. */
  async setCover(id: Id, cover: string | undefined): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const [info, old] = await Promise.all([result(s('info').get(id)), result(s('projects').get(id))]) as [Info?, Project?];
      if (!info || !old) throw gone();
      const { cover: _, ...bare } = old;
      const project: Project = cover ? { ...bare, cover } : bare;
      s('info').put({ ...info, about: aboutOf(project, info.about && info.about.cameAt !== undefined) }, id);
      s('projects').put(project, id);
    });
  }

  /**
   * Look into songs saved before the list knew more than their names, one at a time, and keep what it shows of them.
   * `filled` hears of each. When they were saved stays as it is.
   */
  async fillAbout(filled: () => void, signal?: AbortSignal): Promise<void> {
    const all = await this.transact('readonly', (s) => this.infos(s), ABOUT);
    for (const { id } of all.filter((i) => i.of === null && !i.deletedAt && !i.about)) {
      if (signal?.aborted) return;
      try {
        await this.transact('readwrite', async (s) => {
          const [info, project] = await Promise.all([result(s('info').get(id)), result(s('projects').get(id))]) as [Info?, Project?];
          if (!info || !project || info.about) return;
          const traces = [info.savedAt, Date.parse(project.origin?.importedAt ?? ''), ...all.filter((i) => i.of === id).map((i) => i.savedAt)];
          s('info').put({ ...info, createdAt: Math.min(...traces.filter((t) => !Number.isNaN(t))), about: aboutOf(project) }, id);
        }, ABOUT);
      } catch (e) {
        // A damaged song keeps its place in the list, and doesn't stop the others.
        console.error(e);
      }
      filled();
    }
  }

  /** Say whose songs these are; see `whose` in `ProjectInfo`. With `free` only of those that are nobody's yet. */
  async belong(ids: Id[], whose: string, free = false): Promise<void> {
    await this.transact('readwrite', async (s) => {
      for (const id of ids) {
        const info = await result(s('info').get(id)) as Info | undefined;
        if (info && !(free && info.whose !== undefined)) s('info').put({ ...info, whose }, id);
      }
    });
  }

  /** Copy a project. Its versions stay with the original. */
  duplicate(id: Id): Promise<Project> {
    return this.transact('readwrite', async (s) => {
      const project = await result(s('projects').get(id)) as Project | undefined;
      if (!project) throw gone();
      const taken = new Set((await this.infos(s)).filter((i) => i.of === null).map((i) => i.name));
      const first = `${project.name.replace(/ copy( \d+)?$/, '')} copy`;
      let name = first;
      for (let n = 2; taken.has(name); n++) name = `${first} ${n}`;
      const copy = { ...project, id: newId(), name };
      await this.write(s, copy, null, '');
      s('info').put({ ...await result(s('info').get(copy.id)) as Info, copy: true }, copy.id);
      return copy;
    });
  }

  /** Put a song under "Deleted songs", with its versions and recordings. Saving it again also brings it back. */
  async bin(id: Id): Promise<void> {
    if ((await openElsewhere()).has(id)) throw new Error('This song is open in another tab. Close it there, then delete it.');
    await this.mark(id, Date.now());
  }
  /** Bring a deleted song back. */
  unbin = (id: Id): Promise<void> => this.mark(id, undefined);

  private mark(id: Id, deletedAt: number | undefined): Promise<void> {
    return this.transact('readwrite', async (s) => {
      const info = await result(s('info').get(id)) as Info | undefined;
      if (!info) throw gone();
      s('info').put({ ...info, deletedAt, expiredAt: undefined }, id);
    });
  }

  /** Delete a deleted song for good with its versions, and audio nothing else uses. One that was brought back stays. */
  async delete(id: Id): Promise<void> {
    const open = await openElsewhere();
    if (open.has(id)) throw new Error('This song is open in another tab. Close it there, then delete it.');
    const gone = await this.remove((i) => i.id === id && !!i.deletedAt, open);
    if (!gone.size) throw new Error('Nothing was deleted. This song is no longer under Deleted songs: it was brought back or deleted in another tab.');
  }

  /** Delete all deleted songs for good. `keep` is audio that undo may still bring back. */
  async emptyDeleted(keep?: ReadonlySet<Id>): Promise<void> {
    const open = await openElsewhere();
    await this.remove((i) => !!i.deletedAt && !open.has(i.id), open, keep);
  }

  /**
   * For the start of the studio: delete for good what was deleted more than `age` milliseconds ago. A wrong clock
   * can make that look so for everything. So a start only notes it, and one at least a day later deletes.
   */
  async expireDeleted(age: number): Promise<void> {
    const now = Date.now();
    await this.transact('readwrite', async (s) => {
      for (const i of await this.infos(s)) {
        const over = !!i.deletedAt && i.deletedAt < now - age;
        // A note from the future is from a wrong clock as well.
        const expiredAt = !over ? undefined : i.expiredAt && i.expiredAt <= now ? i.expiredAt : now;
        if (expiredAt !== i.expiredAt) s('info').put({ ...i, expiredAt }, i.id);
      }
    });
    const open = await openElsewhere();
    await this.remove((i) => !!i.expiredAt && i.expiredAt <= now - DAY && !open.has(i.id), open);
  }

  /** Delete a new song that was saved once, when it was made, and never again. Anything else stays. */
  async dropNew(id: Id): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const all = await this.infos(s);
      const info = all.find((i) => i.id === id);
      if (!info || info.createdAt !== info.savedAt || info.deletedAt || info.assets.length || all.some((i) => i.of === id)) return;
      s('info').delete(id);
      s('projects').delete(id);
    });
  }

  private async remove(which: (song: Info) => boolean, open: ReadonlySet<Id>, keep?: ReadonlySet<Id>): Promise<ReadonlySet<Id>> {
    const ids = await this.transact('readwrite', async (s) => {
      const all = await this.infos(s);
      const songs = new Set(all.filter((i) => i.of === null && which(i)).map((i) => i.id));
      if (songs.size) rememberDeleted([...deletedIds(), ...await this.idsOf(s, songs)]);
      for (const i of all) {
        if (!songs.has(i.of ?? i.id)) continue;
        s('info').delete(i.id);
        s('projects').delete(i.id);
      }
      // Or the space would never come back.
      if (songs.size) for (const o of await result(s('originals').getAll()) as Original[]) if (o.project && songs.has(o.project)) s('originals').delete(o.revisionId);
      if (songs.size && !open.size) await this.sweep(s, keep);
      return songs;
    });
    if (ids.size) await this.dropTakes((_, take) => ids.has(take.projectId));
    return ids;
  }

  /** BandLab's ids of these songs. */
  private async idsOf(s: Stores, songs: ReadonlySet<Id>): Promise<string[]> {
    const originals = await result(s('originals').getAll()) as Original[];
    const theirs = originals.filter((o) => o.project && songs.has(o.project));
    // One that came by itself has no original. A copy of one that has is not that song.
    const alone = await Promise.all([...songs].map((id) => result(s('projects').get(id)))) as (Project | undefined)[];
    const all = new Set(originals.map((o) => o.revisionId));
    return [...theirs.flatMap(bandlabIds), ...alone.flatMap((p) => (p?.origin?.revisionId && !all.has(p.origin.revisionId) ? [p.origin.revisionId] : []))];
  }

  /** BandLab's ids of songs, and of versions of songs, that somebody deleted here, for good or not. */
  async deletedAtBandlab(): Promise<string[]> {
    return this.transact('readonly', async (s) => {
      const bin = new Set((await this.infos(s)).filter((i) => i.deletedAt).map((i) => i.id));
      const ids = new Set([...deletedIds(), ...await this.idsOf(s, bin)]);
      // Another version of the song may still be here, or on its way because somebody chose it, and then its next one is welcome.
      for (const o of await result(s('originals').getAll()) as Original[]) if (!o.project || !bin.has(o.project)) for (const id of bandlabIds(o)) ids.delete(id);
      return [...ids];
    });
  }

  /** Somebody chose these versions: those under "Deleted songs" come back. One deleted for good does in `saveMade`. */
  async wantAgain(wanted: ReadonlySet<string>): Promise<void> {
    const bin = new Set((await this.transact('readonly', (s) => this.infos(s))).filter((i) => i.deletedAt).map((i) => i.id));
    for (const o of await this.originals()) if (o.project && bin.has(o.project) && wanted.has(o.revisionId)) await this.unbin(o.project);
  }

  /** Keep the project as it was last saved, to come back to. */
  snapshot(id: Id, label: string, version = newId()): Promise<VersionInfo> {
    return this.transact('readwrite', async (s) => {
      const project = await result(s('projects').get(id)) as Project | undefined;
      if (!project) throw gone();
      const existing = await result(s('info').get(version)) as Info | undefined;
      if (existing && existing.of !== id) throw new Replaced();
      if (existing) return { id: version, name: existing.name, savedAt: existing.savedAt, label: existing.label };
      await this.write(s, project, id, label, version);
      return { id: version, name: project.name, savedAt: Date.now(), label };
    });
  }

  /** A join may have reached the online store just before this tab closed. Install everything here in one step. */
  async installJoined(project: Project, version: string, copy: Project | undefined, files: Map<string, string>): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const old = await result(s('projects').get(version)) as Project | undefined;
      const here = await result(s('projects').get(project.id)) as Project | undefined;
      if (!old || !here) throw gone();
      if (JSON.stringify(here) === JSON.stringify(project) && (!copy || await result(s('info').get(copy.id)))) return;
      if (JSON.stringify(here) !== JSON.stringify(old)) await this.write(s, here, project.id, 'Changed while joining', newId());
      if (copy) {
        if (await result(s('info').get(copy.id))) throw new Replaced();
        await this.write(s, copy, null, '');
        s('info').put({ ...await result(s('info').get(copy.id)) as Info, copy: true, whose: '' }, copy.id);
      }
      for (const [from, to] of files) {
        if (from === to || await result(s('assets').get(to))) continue;
        const file = await result(s('assets').get(from));
        if (file) s('assets').put(file, to);
      }
      await this.write(s, project, null, '');
    });
  }

  /** Versions of a project, the newest first. */
  async versions(id: Id): Promise<VersionInfo[]> {
    const all = await this.transact('readonly', (s) => this.infos(s));
    return all.filter((i) => i.of === id).sort((a, b) => b.savedAt - a.savedAt).map(({ id: v, name, savedAt, label }) => ({ id: v, name, savedAt, label }));
  }

  /** Go back to a version. What was there is kept as a version of its own, so this can be undone. */
  restore(versionId: Id): Promise<Project> {
    return this.transact('readwrite', async (s) => {
      const [info, project] = await Promise.all([result(s('info').get(versionId)), result(s('projects').get(versionId))]) as [Info?, Project?];
      if (!info?.of || !project) throw new Error('This version is no longer stored in this browser.');
      const current = await result(s('projects').get(info.of)) as Project | undefined;
      if (current) await this.write(s, current, info.of, `Before going back to "${info.label}"`, newId());
      await this.write(s, project, null, '');
      return project;
    });
  }

  /**
   * Remove audio that no project or version uses. Run it when this tab has no song open: undo may still
   * bring back a clip whose audio the saved project no longer mentions. While another tab has one open it
   * does nothing; the audio goes the next time.
   */
  async collect(): Promise<void> {
    if ((await openElsewhere()).size) return;
    await this.transact('readwrite', (s) => this.sweep(s));
  }

  private async sweep(s: Stores, keep?: ReadonlySet<Id>): Promise<void> {
    const originals = await result(s('originals').getAll()) as Original[];
    const used = new Set([...(await this.infos(s)).flatMap((i) => i.assets), ...originals.flatMap((o) => Object.values(o.files))]);
    for (const key of await result(s('assets').getAllKeys()) as Id[]) if (!used.has(key) && !keep?.has(key)) s('assets').delete(key);
  }

  // --- Songs as BandLab had them ----------------------------------------------------------------

  originals(): Promise<Original[]> {
    return this.transact('readonly', (s) => result(s('originals').getAll()), ['originals']) as Promise<Original[]>;
  }

  original(revisionId: string): Promise<Original | undefined> {
    return this.transact('readonly', (s) => result(s('originals').get(revisionId)), ['originals']) as Promise<Original | undefined>;
  }

  /** Change an original, or begin one. `file` is stored together with it. Nothing happens when `change` returns nothing. */
  async changeOriginal(revisionId: string, change: (now: Original | undefined) => Original | undefined, file?: { id: Id; blob: Blob }): Promise<void> {
    this.askToStay();
    await this.transact('readwrite', async (s) => {
      const old = await result(s('originals').get(revisionId)) as Original | undefined;
      const next = change(old);
      if (!next) return;
      if (file) s('assets').put(file.blob, file.id);
      s('originals').put({ ...next, whose: old ? old.whose : this.person() }, revisionId);
    }, ['assets', 'originals']);
  }

  /** Originals without a song, because not all of it came or none could be made, and the bytes of audio only they use. */
  async songless(): Promise<(Original & { size: number })[]> {
    return this.transact('readonly', async (s) => {
      const all = await result(s('originals').getAll()) as Original[];
      const kept = new Set((await this.infos(s)).flatMap((i) => i.assets));
      return Promise.all(all.filter((o) => !o.project).map(async (o) => {
        const files = await Promise.all(Object.values(o.files).filter((id) => !kept.has(id)).map((id) => result(s('assets').get(id)))) as (Blob | undefined)[];
        return { ...o, size: files.reduce((sum, f) => sum + (f?.size ?? 0), 0) };
      }));
    });
  }

  /** Forget originals and the audio only they use. One that became a song in the meantime stays. */
  async dropOriginals(revisionIds: string[]): Promise<void> {
    const open = await openElsewhere();
    await this.transact('readwrite', async (s) => {
      for (const id of revisionIds) {
        const now = await result(s('originals').get(id)) as Original | undefined;
        if (now && !now.project) s('originals').delete(id);
      }
      if (!open.size) await this.sweep(s);
    });
  }

  /** Originals whose song can be made now, or made anew. */
  async unmade(): Promise<Original[]> {
    const due = (await this.originals()).filter((o) => o.due);
    const all = await Promise.all(due.map((o) => this.standing(o)));
    return due.filter((_, i) => all[i] !== 'later');
  }

  /** Whether the song of an original can be made anew. `later` while it is open or deleted, never when somebody `edited` it. */
  async standing({ project, madeAt }: Original): Promise<'free' | 'later' | 'edited'> {
    if (!project) return 'free';
    if ((await locked(songLock(''), true)).has(project)) return 'later';
    return this.transact('readonly', (s) => this.standingIn(s, project, madeAt));
  }

  private async standingIn(s: Stores, id: Id, madeAt: number | null): Promise<'free' | 'later' | 'edited'> {
    const [info, song] = await Promise.all([result(s('info').get(id)), result(s('projects').get(id))]) as [Info?, Project?];
    if (info?.deletedAt) return 'later';
    // Opening a song saves it as well, because BandLab's sound is measured then.
    return info && song && (info.savedAt === madeAt || isAsImported(song)) ? 'free' : 'edited';
  }

  /**
   * Save the song made from an original, whose sounds are all stored. It takes the place of the one made
   * before, unless somebody edited or opened that in the meantime.
   */
  async saveMade(project: Project, original: Original): Promise<void> {
    const save = () => this.transact('readwrite', async (s) => {
      const [now, info] = await Promise.all([result(s('originals').get(original.revisionId)), result(s('info').get(project.id))]) as [Original?, Info?];
      // Looked at again, because another tab may have been quicker.
      if (!now || now.project !== original.project || (now.project && await this.standingIn(s, now.project, now.madeAt) !== 'free')) return false;
      // Giving it another name or picture in the Library doesn't count as a change.
      const cover = info?.about?.cover ?? project.cover;
      const madeAt = await this.write(s, { ...project, name: info?.name ?? project.name, ...(cover && { cover }) }, null, '', project.id, now);
      s('originals').put({ ...now, project: project.id, madeAt, due: now.received !== original.received }, now.revisionId);
      return true;
    });
    // Whoever opens a song has this lock before reading it. `shared` tells them that it is only for a moment.
    const isSaved = await (globalThis.navigator?.locks?.request(songLock(project.id), { mode: 'shared', ifAvailable: true }, (lock) => !!lock && save()) ?? save());
    if (!isSaved) return;
    const back = new Set(bandlabIds(original));
    const left = deletedIds();
    if (left.some((id) => back.has(id))) rememberDeleted(left.filter((id) => !back.has(id)));
  }

  // --- Sampler kits ---------------------------------------------------------------------------

  /** The user's own kits, by name. */
  async kits(): Promise<MyKit[]> {
    const all = await this.transact('readonly', (s) => result(s('kits').getAll()), KITS) as MyKit[];
    return all.sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveKit(kit: MyKit): Promise<void> {
    this.askToStay();
    await this.transact('readwrite', async (s) => { s('kits').put(kit, kit.id); }, KITS).catch((e: Error) => {
      if ((e.cause as Error | undefined)?.name !== 'QuotaExceededError') throw e;
      throw new Error('There is no room left for this kit, so it was not saved. Your song and your other kits are as they were. Delete kits or songs you don\'t need, then save it again.');
    });
  }

  async renameKit(id: Id, name: string): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const kit = await result(s('kits').get(id)) as MyKit | undefined;
      if (!kit) throw new Error('This kit is no longer stored in this browser.');
      s('kits').put({ ...kit, name }, id);
    }, KITS);
  }

  /** Songs that use it have copies of its sounds. */
  deleteKit = (id: Id): Promise<void> => this.transact('readwrite', async (s) => { s('kits').delete(id); }, KITS);

  // --- The user's own sounds ------------------------------------------------------------------

  /** The last added first. The files stay on the disk until they are read. */
  async sounds(): Promise<MySound[]> {
    const all = await this.transact('readonly', (s) => result(s('sounds').getAll()), SOUNDS) as MySound[];
    return all.sort((a, b) => b.addedAt - a.addedAt);
  }

  /**
   * Change it as it is stored at this moment, so that nothing another tab or a comparison did in between is lost. `to`
   * gives the new one, null to delete it, or undefined to leave it. Tells whether something was changed.
   */
  async changeSound(id: Id, to: (now: MySound | undefined) => MySound | null | undefined): Promise<boolean> {
    this.askToStay();
    let next: MySound | null | undefined;
    await this.transact('readwrite', async (s) => {
      next = to(await result(s('sounds').get(id)) as MySound | undefined);
      if (next) s('sounds').put(next, id); else if (next === null) s('sounds').delete(id);
    }, SOUNDS).catch((e: Error) => {
      if (!isFull(e)) throw e;
      throw new Error(`There is no room left for “${next?.name}”, so it was not saved. Your songs and your other sounds are as they were. Delete sounds or songs you don't need, then add it again.`, { cause: e.cause });
    });
    return next !== undefined;
  }

  /** Add it, or change what is written about it. */
  async saveSound(sound: MySound): Promise<void> {
    await this.changeSound(sound.id, () => sound);
  }

  /** Songs that use it have a copy of their own. */
  async deleteSound(id: Id): Promise<void> { await this.changeSound(id, () => null); }

  // --- Recordings that aren't safe yet --------------------------------------------------------

  /** Begin a copy of a recording, which survives when the tab doesn't. */
  copyTake(info: TakeInfo): TakeCopy {
    const id = newId();
    let take: LostTake = { ...info, id, startedAt: Date.now() };
    let pieces = 0;
    let over = false;
    let release = () => {};
    // One after the other, and never in anyone's way.
    let queue = new Promise<void>((locked) => {
      const locks = globalThis.navigator?.locks;
      if (!locks) { locked(); return; }
      locks.request(takeLock(id), () => {
        locked();
        return new Promise<void>((done) => { release = done; });
      }).catch(() => locked());
    });
    const change = (work: (s: Stores) => void) => {
      queue = queue.then(async () => {
        // Written through to the disk, because a dead battery leaves no time for that.
        if (!over) await this.transact('readwrite', async (s) => work(s), TAKES, { durability: 'strict' });
      }).catch((e) => {
        over = true;
        console.warn('This recording has no copy that would survive a crash.', e);
      });
    };
    const copy: TakeCopy = {
      id,
      write: (piece) => { const key = `${id}/${pieces++}`; change((s) => { s('pieces').put(piece, key); }); },
      note: (more) => { take = { ...take, ...more }; const now = take; change((s) => { s('takes').put(now, id); }); },
      drop: () => {
        over = true;
        this.copies.delete(id);
        queue = queue.then(() => this.erase([id])).catch(console.warn).finally(() => release());
      },
    };
    this.copies.set(id, copy);
    copy.note({});
    return copy;
  }

  /** Recordings that a crash cut off, the newest first. Those still going on, here or in another tab, are not among them. */
  async lostTakes(projectId?: Id): Promise<LostTake[]> {
    const busy = await locked(takeLock(''), true);
    const [takes, begun, saved] = await this.transact('readonly', (s) => Promise.all([
      result(s('takes').getAll()), result(s('pieces').getAllKeys()), this.infos(s),
    ]), [...SONGS, ...TAKES]) as [LostTake[], string[], Info[]];
    const left = takes.filter((t) => !busy.has(t.id) && !this.copies.has(t.id));
    // Over before anything was written, or in a song already.
    const done = left.filter(({ id, projectId }) => !begun.some((key) => key.startsWith(`${id}/`)) ||
      saved.some((s) => s.id === projectId && madeInto(id, s.assets))).map((t) => t.id);
    if (done.length) await this.erase(done);
    return left.filter((t) => !done.includes(t.id) && (!projectId || t.projectId === projectId)).sort((a, b) => b.startedAt - a.startedAt);
  }

  /** What was written of a recording, in order. */
  takePieces<T extends Piece>(id: Id): Promise<T[]> {
    return this.transact('readonly', async (s) => {
      const number = (key: IDBValidKey) => Number((key as string).slice(id.length + 1));
      const keys = (await result(s('pieces').getAllKeys())).filter((key) => (key as string).startsWith(`${id}/`)).sort((a, b) => number(a) - number(b));
      return Promise.all(keys.map((key) => result(s('pieces').get(key)))) as Promise<T[]>;
    }, TAKES);
  }

  /** Forget a recording that a crash cut off. */
  dropTake = (id: Id): Promise<void> => this.erase([id]);

  private async dropTakes(which: (id: Id, take: LostTake) => boolean): Promise<void> {
    const takes = await this.transact('readonly', (s) => result(s('takes').getAll()), TAKES) as LostTake[];
    const old: Id[] = [];
    for (const t of takes.filter((x) => which(x.id, x))) {
      const copy = this.copies.get(t.id);
      if (copy) copy.drop(); else old.push(t.id);
    }
    if (old.length) await this.erase(old);
  }

  private async erase(ids: Id[]): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const keys = await result(s('pieces').getAllKeys()) as string[];
      for (const id of ids) {
        s('takes').delete(id);
        for (const key of keys) if (key.startsWith(`${id}/`)) s('pieces').delete(key);
      }
    }, TAKES);
  }
}

/**
 * Projects on this computer, in the browser's IndexedDB.
 *
 *   info      small facts about each project and version, enough to show a list
 *   projects  the projects themselves; versions are stored the same way under their own id
 *   assets    audio files, shared by every project and version that mentions them
 */
import type { Id, Project } from '../model/types.ts';

export interface ProjectInfo {
  id: Id;
  name: string;
  /** Milliseconds since 1970. */
  savedAt: number;
}

export interface VersionInfo extends ProjectInfo {
  /** What the version was kept for, e.g. "Before mixing". */
  label: string;
}

interface Info extends ProjectInfo {
  /** The project this is a version of; null for a project itself. */
  of: Id | null;
  label: string;
  assets: Id[];
}

type StoreName = 'info' | 'projects' | 'assets';

const newId = (): Id => crypto.randomUUID();
const result = <T>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

function explain(error: unknown): Error {
  if ((error as Error | null)?.name === 'QuotaExceededError') {
    return new Error('There is no room left to save. Delete projects you don\'t need or free up disk space, then save again. Until then, export this song as a project file so nothing is lost.');
  }
  return new Error('Saving in this browser failed. Export the song as a project file so nothing is lost, then reload the page.', { cause: error });
}

/** Every tab holds the lock of this name while it has the song open. */
export const songLock = (id: Id): string => `openlab-song-${id}`;

/** Songs that other tabs have open, or are waiting to have for themselves. */
async function openElsewhere(): Promise<Set<Id>> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return new Set();
  // A lock of our own shows which entries are ours.
  const probe = `openlab-probe-${newId()}`;
  const { held = [], pending = [] } = await locks.request(probe, () => locks.query());
  const me = held.find((l) => l.name === probe)?.clientId;
  const prefix = songLock('');
  return new Set([...held, ...pending].flatMap(({ name, clientId }) => (clientId !== me && name?.startsWith(prefix) ? [name.slice(prefix.length)] : [])));
}

const gone = () => new Error('This project is no longer stored in this browser.');

export class ProjectDb {
  private readonly name: string;
  private db: Promise<IDBDatabase> | null = null;
  private asked = false;

  constructor(name = 'openlab-studio') {
    this.name = name;
  }

  private open(): Promise<IDBDatabase> {
    return this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        for (const store of ['info', 'projects', 'assets'] satisfies StoreName[]) request.result.createObjectStore(store);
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
        reject(new Error('This browser doesn\'t allow storing projects here. Private windows often don\'t; use a normal window, or save project files instead.', { cause: request.error }));
      };
    });
  }

  /** Everything in `work` is saved together or not at all. */
  private async transact<T>(mode: IDBTransactionMode, work: (store: (name: StoreName) => IDBObjectStore) => Promise<T>): Promise<T> {
    const tx = (await this.open()).transaction(['info', 'projects', 'assets'], mode);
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
      throw e instanceof DOMException || !(e instanceof Error) ? explain(e) : e;
    }
    await done.catch((e) => { throw explain(e); });
    return value;
  }

  private async infos(store: (name: StoreName) => IDBObjectStore): Promise<Info[]> {
    return await result(store('info').getAll()) as Info[];
  }

  /** Projects, the last saved first. */
  async list(): Promise<ProjectInfo[]> {
    const all = await this.transact('readonly', (s) => this.infos(s));
    return all.filter((i) => i.of === null).sort((a, b) => b.savedAt - a.savedAt).map(({ id, name, savedAt }) => ({ id, name, savedAt }));
  }

  async load(id: Id): Promise<Project> {
    const project = await this.transact('readonly', (s) => result(s('projects').get(id))) as Project | undefined;
    if (!project) throw gone();
    return project;
  }

  /** The audio file of an asset. */
  asset(id: Id): Promise<Blob | undefined> {
    return this.transact('readonly', (s) => result(s('assets').get(id))) as Promise<Blob | undefined>;
  }

  /**
   * Save a project with any audio that isn't stored yet. Refuses when audio is neither stored nor given:
   * the last save is worth more than a song that can't be played.
   */
  async save(project: Project, assets: ReadonlyMap<Id, Blob> = new Map()): Promise<void> {
    if (!this.asked) {
      this.asked = true;
      // Without this, the browser may throw projects away when the disk fills up.
      void globalThis.navigator?.storage?.persist?.().catch(() => false);
    }
    await this.transact('readwrite', async (s) => {
      const stored = new Set(await result(s('assets').getAllKeys()));
      const lost = Object.entries(project.assets).filter(([id]) => !stored.has(id) && !assets.has(id)).map(([, a]) => `"${a.name}"`);
      if (lost.length) {
        throw new Error(`The song was not saved, because this browser no longer has the audio of ${lost.join(', ')}. Another tab may have deleted it. Keep this tab open and export the mix and the stems now, while the song still plays.`);
      }
      for (const [id, blob] of assets) s('assets').put(blob, id);
      this.write(s, project, null, '');
    });
  }

  private write(s: (name: StoreName) => IDBObjectStore, project: Project, of: Id | null, label: string, id = project.id): void {
    const info: Info = { id, name: project.name, savedAt: Date.now(), of, label, assets: Object.keys(project.assets) };
    s('info').put(info, id);
    s('projects').put(project, id);
  }

  async rename(id: Id, name: string): Promise<void> {
    await this.transact('readwrite', async (s) => {
      const [info, project] = await Promise.all([result(s('info').get(id)), result(s('projects').get(id))]) as [Info?, Project?];
      if (!info || !project) throw gone();
      s('info').put({ ...info, name }, id);
      s('projects').put({ ...project, name }, id);
    });
  }

  /** Copy a project. Its versions stay with the original. */
  duplicate(id: Id, name?: string): Promise<Project> {
    return this.transact('readwrite', async (s) => {
      const project = await result(s('projects').get(id)) as Project | undefined;
      if (!project) throw gone();
      const copy = { ...project, id: newId(), name: name ?? `${project.name} copy` };
      this.write(s, copy, null, '');
      return copy;
    });
  }

  /** Delete a project with its versions, and audio nothing else uses. */
  async delete(id: Id): Promise<void> {
    const open = await openElsewhere();
    if (open.has(id)) throw new Error('This song is open in another tab. Close it there, then delete it.');
    await this.transact('readwrite', async (s) => {
      for (const i of await this.infos(s)) {
        if (i.id !== id && i.of !== id) continue;
        s('info').delete(i.id);
        s('projects').delete(i.id);
      }
      if (!open.size) await this.sweep(s);
    });
  }

  /** Keep the project as it was last saved, to come back to. */
  snapshot(id: Id, label: string): Promise<VersionInfo> {
    return this.transact('readwrite', async (s) => {
      const project = await result(s('projects').get(id)) as Project | undefined;
      if (!project) throw gone();
      const version = newId();
      this.write(s, project, id, label, version);
      return { id: version, name: project.name, savedAt: Date.now(), label };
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
      if (current) this.write(s, current, info.of, `Before going back to "${info.label}"`, newId());
      this.write(s, project, null, '');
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

  private async sweep(s: (name: StoreName) => IDBObjectStore): Promise<void> {
    const used = new Set((await this.infos(s)).flatMap((i) => i.assets));
    for (const key of await result(s('assets').getAllKeys())) if (!used.has(key as Id)) s('assets').delete(key);
  }
}

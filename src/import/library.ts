/**
 * Takes many songs from the exporter's window on bandlab.com, one after the other. Each file is stored before
 * the next one is sent, so after any stop only what is missing comes again. A song is made as soon as all but
 * its renders are here, and once more when those are. The messages are listed in docs/bandlab-format.md.
 * At most one file is in memory at a time while they come, and one song's files while it is made.
 */
import type { Id } from '../model/types.ts';
import { isFull, type Original, type ProjectDb } from '../storage/db.ts';
import { importBandlab } from './bandlab/import.ts';
import { finishImport } from './finish.ts';
import { BANDLAB, connect, type End, filePath, isObject, type Json, type Line, ownCopy } from './receive.ts';
import type { ImportDeps } from './types.ts';

export interface LibrarySong {
  revisionId: string;
  title: string;
  state: 'waiting' | 'coming' | 'ready' | 'failed';
  /** What is missing, and why. */
  reason: string;
}
export interface LibraryState {
  /** Empty until BandLab's tab has said which. */
  songs: LibrarySong[];
  /** The song on its way, or -1. */
  at: number;
  /** Of everything, 0..1. */
  fraction: number;
  /** Nothing more comes, but some songs are still being made. */
  isEnding: boolean;
}

type Part = 'project' | 'renders';
const PATHS: Record<Part, RegExp> = { project: /^(samples|mixdown)/, renders: /^renders/ };
/** How often BandLab's tab hears that this one is only busy, in ms. */
const BUSY = 10_000;
export const FULL = 'There is no room left for songs in this browser. What came over is kept. Free up disk space, or delete songs you don\'t need for good.';
const TEXT: Record<End, string> = {
  unreachable: 'BandLab\'s tab can\'t be reached. Press the bookmark there again.',
  cancelled: 'It was stopped in BandLab\'s tab.',
  odd: 'BandLab\'s tab sent something OpenLabanda.Studio doesn\'t understand. The bookmark may be older or newer than this page. Reload this page, get the bookmark from it again, then press that on bandlab.com.',
  closed: 'BandLab\'s tab was closed before everything was here.',
  silent: 'BandLab\'s tab didn\'t send anything. Press the bookmark there again.',
};
const TAKEN = 'Your songs are already coming over in another tab. Go on there, or stop there first.';

const isRevision = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{6,64}$/.test(v);
const isSong = (v: unknown): v is { revisionId: string; title: string } => isObject(v) && isRevision(v.revisionId) && typeof v.title === 'string';
const isFailed = (v: unknown): v is { title: string; reason: string } => isObject(v) && typeof v.title === 'string' && typeof v.reason === 'string';
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** All paths in a manifest's `files`. */
const listed = (files: Json): unknown[] => Object.values(files).flatMap((v) => (isObject(v) ? Object.values(v) : v ?? []));

/** Runs `work` when no tab makes a song any more, so they don't need the memory for two. */
const inTurn = (work: () => Promise<void>): Promise<void> => globalThis.navigator?.locks?.request('openlab-make', work) ?? work();

/**
 * Make the song of an original, or make it anew with what came since. One that somebody edited stays as it is, and one
 * that is open waits for another time.
 */
export const makeSong = (revisionId: string, db: ProjectDb, deps: ImportDeps): Promise<void> => inTurn(async () => {
  const original = await db.original(revisionId);
  const standing = original?.due && await db.standing(original);
  if (!standing || standing === 'later') return;
  if (standing === 'edited') {
    await db.changeOriginal(revisionId, (now) => now && { ...now, due: now.received !== original.received });
    return;
  }
  const { manifest, project: id } = original;
  const revision = JSON.parse(await original.revision.text()) as Json;
  const files = new Map<string, Blob>();
  for (const [path, asset] of Object.entries(original.files)) {
    const blob = await db.asset(asset);
    if (blob) files.set(path, blob);
  }
  const result = await importBandlab({ manifest, revision, files }, deps, undefined, (path) => original.files[path]);
  await db.saveMade(await finishImport(id ? { ...result, project: { ...result.project, id } } : result), original);
});

/** What an original becomes when a round of it is complete. */
function ended(now: Original, part: Part, files: Json, problems: string[]): Original {
  const isWhole = !problems.length && listed(files).every((path) => typeof path === 'string' && path in now.files);
  // The second round knows nothing of what failed in the first.
  const all = part === 'renders' && now.done === 'no' ? [...texts(now.manifest.problems), ...problems] : problems;
  const isNew = JSON.stringify([files, all]) !== JSON.stringify([now.manifest.files, now.manifest.problems]);
  return {
    ...now, due: now.due || isNew || !now.project, manifest: { ...now.manifest, files, problems: all }, received: isNew ? new Date().toISOString() : now.received,
    // With a gap it isn't done, so the next time tries to fill it.
    done: part === 'project' ? (isWhole ? 'project' : 'no') : isWhole && now.done !== 'no' ? 'all' : now.done,
  };
}

/**
 * Call once, when the address ends in #receive-library. Resolves when it is over and all songs that came are
 * made: with null when BandLab's tab got to the end, otherwise with what stopped it. That is empty when
 * `signal` did.
 */
export function receiveLibrary(win: Window, db: ProjectDb, deps: ImportDeps, tell: (state: LibraryState) => void, signal: AbortSignal): Promise<string | null> {
  const start = () => receive(win, db, deps, tell, signal);
  // Two at once would ask BandLab for everything twice.
  return globalThis.navigator?.locks?.request('openlab-library', { ifAvailable: true }, (lock) => {
    if (lock) return start();
    (win.opener as Window | null)?.postMessage({ openlab: 1, type: 'taken' }, BANDLAB);
    return TAKEN;
  }) ?? start();
}

function receive(win: Window, db: ProjectDb, deps: ImportDeps, tell: (state: LibraryState) => void, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    let state: LibraryState = { songs: [], at: -1, fraction: 0, isEnding: false };
    const change = (more: Partial<LibraryState>) => { state = { ...state, ...more }; tell(state); };
    const changeSongs = (f: (song: LibrarySong, i: number) => Partial<LibrarySong> | false) => change({ songs: state.songs.map((s, i) => ({ ...s, ...f(s, i) })) });
    const changeSong = (id: string, more: Partial<LibrarySong>) => changeSongs((s) => s.revisionId === id && more);

    let line: Line | null = null;
    let isOver = false;
    const over = (why: string | null) => {
      if (isOver) return;
      isOver = true;
      line?.stop();
      change({ isEnding: true });
      void work.then(() => making).then(() => resolve(why));
    };
    const stopFor = (e: unknown) => {
      if (isOver) return;
      console.error(e);
      line?.post({ type: isFull(e) ? 'full' : 'cancel' });
      over(isFull(e) ? FULL : 'A part of a song could not be stored. This device may be out of memory. What came over is kept. Close other tabs, then press the bookmark on bandlab.com again.');
    };

    // Messages are dealt with one after the other, because storing takes longer than the next one takes to come.
    let work: Promise<void> = Promise.resolve();
    const next = (job: () => Promise<void>) => { work = work.then(() => (isOver ? undefined : job())).catch(stopFor); };

    // Songs are made one at a time, while the next one is already coming in.
    let making: Promise<void> = Promise.resolve();
    let begun: Promise<void> = Promise.resolve();
    /** Resolves when no other song is waiting to be made any more. */
    const make = (id: string): Promise<void> => {
      const before = begun;
      let begin = () => {};
      begun = new Promise((r) => { begin = r; });
      making = making.then(async () => {
        begin();
        try {
          await makeSong(id, db, deps);
          changeSong(id, { state: 'ready' });
        } catch (e) {
          changeSong(id, { state: 'failed', reason: isFull(e) ? FULL : `OpenLabanda.Studio could not make a song of it: ${(e as Error).message}` });
          if (isFull(e)) stopFor(e); else console.error(e);
        }
      });
      return before;
    };

    /** The paths that are stored, by song. */
    const stored = new Map<Id, Set<string>>();
    let coming: { revisionId: string; at: number; part: Part; total: number; got: number } | null = null;

    async function answer(): Promise<void> {
      const originals = await db.originals();
      const chosen = new Set(state.songs.map((s) => s.revisionId));
      const { quota, usage = 0 }: StorageEstimate = await win.navigator?.storage?.estimate?.().catch(() => ({})) ?? {};
      for (const o of originals) stored.set(o.revisionId, new Set(Object.keys(o.files)));
      line!.post({
        type: 'have', free: quota === undefined ? null : Math.max(0, quota - usage),
        songs: Object.fromEntries(originals.filter((o) => chosen.has(o.revisionId)).map((o) => [o.revisionId, { files: Object.keys(o.files), done: o.done }])),
      });
      // A tab that closed at the wrong moment, or an error, may have left some that aren't made yet.
      const left = await db.unmade();
      const made = new Set(originals.filter((o) => o.project).map((o) => o.revisionId));
      const own = new Set(originals.map((o) => o.project));
      const before = new Set<unknown>();
      for (const { id } of await db.list()) if (!own.has(id)) before.add((await db.load(id)).origin?.revisionId);
      changeSongs((s) => before.has(s.revisionId) && { reason: 'You had this song before. That one stays as it is, and this one comes next to it.' });
      changeSongs((s) => (made.has(s.revisionId) ? { state: 'ready' } : left.some((o) => o.revisionId === s.revisionId) && { state: 'coming' }));
      for (const o of left) void make(o.revisionId);
    }

    async function store(id: string, path: string, blob: Blob, fraction: number): Promise<void> {
      const file = { id: `bandlab-${id}-${path.replace(/[/.]/g, '-')}`, blob: await ownCopy(blob) };
      // If it was deleted for good in the meantime, nobody wants the rest of it either.
      await db.changeOriginal(id, (now) => now && { ...now, files: { ...now.files, [path]: file.id } }, file);
      line!.post({ type: 'got', path });
      change({ fraction });
    }

    async function complete(id: string, part: Part, files: Json, problems: string[]): Promise<void> {
      await db.changeOriginal(id, (now) => now && ended(now, part, files, problems));
      const busy = win.setInterval(() => line!.post({ type: 'busy' }), BUSY);
      await make(id).finally(() => win.clearInterval(busy));
      line!.post({ type: 'saved', revisionId: id });
    }

    const hear = (data: Json): boolean => {
      if (data.type === 'library') {
        const { songs, skipped } = data;
        if (state.songs.length || !Array.isArray(songs) || !songs.length || !songs.every(isSong) || !Array.isArray(skipped) || !skipped.every(isRevision)) return false;
        if (new Set(songs.map((s) => s.revisionId)).size < songs.length) return false;
        change({ songs: songs.map(({ revisionId, title }) => ({ revisionId, title, state: 'waiting', reason: '' })) });
        next(answer);
      } else if (data.type === 'begin') {
        const { revisionId, part, manifest, revision, total } = data;
        const at = state.songs.findIndex((s) => s.revisionId === revisionId);
        if (at < 0 || !isRevision(revisionId) || (part !== 'project' && part !== 'renders') || !isObject(manifest) || !isObject(revision)) return false;
        coming = { revisionId, at, part, total: typeof total === 'number' && total > 0 ? total : 1, got: 0 };
        const { title } = state.songs[at]!;
        change({ at });
        // They come in this order, so one that was passed over couldn't be read.
        if (part === 'project') changeSongs((s, i) => (i === at && s.state !== 'ready' ? { state: 'coming' } : i < at && s.state === 'waiting' && { state: 'failed' }));
        if (part === 'project') {
          next(() => db.changeOriginal(revisionId, (now) => (now ? undefined : {
            revisionId, title, revision: new Blob([JSON.stringify(revision)]), manifest, files: {}, received: new Date().toISOString(), done: 'no', due: false, project: null, madeAt: null,
          })));
        }
      } else if (data.type === 'file') {
        const { path, blob } = data;
        if (!coming || typeof path !== 'string' || !filePath.test(path) || !PATHS[coming.part].test(path) || !(blob instanceof Blob)) return false;
        const { revisionId, at, part, total } = coming;
        const paths = stored.get(revisionId) ?? new Set();
        if (paths.has(path)) return false;
        stored.set(revisionId, paths.add(path));
        const within = Math.min(1, ++coming.got / total);
        const count = state.songs.length;
        next(() => store(revisionId, path, blob, ((part === 'renders' ? count : 0) + at + within) / (2 * count)));
      } else if (data.type === 'end') {
        const { problems, files } = data;
        if (!coming || !Array.isArray(problems) || !isObject(files)) return false;
        const { revisionId, part } = coming;
        coming = null;
        next(() => complete(revisionId, part, files, texts(problems)));
      } else if (data.type === 'library-end') {
        const { stopped, failed } = data;
        if (!state.songs.length || (stopped !== null && typeof stopped !== 'string') || !Array.isArray(failed) || !failed.every(isFailed)) return false;
        next(async () => {
          changeSongs((s) => ({
            state: s.state === 'waiting' && stopped === null ? 'failed' : s.state,
            reason: failed.filter((f) => f.title === s.title).map((f) => f.reason).join(' ') || s.reason,
          }));
          over(stopped);
        });
      }
      return true;
    };
    line = connect(win, hear, () => state.songs.length > 0, (end) => over(TEXT[end]));
    signal.addEventListener('abort', () => {
      line?.post({ type: 'cancel' });
      over('');
    });
    tell(state);
  });
}

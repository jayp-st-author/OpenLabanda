/**
 * Takes many songs from the exporter's window on bandlab.com, one after the other. Each file is stored before
 * the next one is sent, so after any stop only what is missing comes again. A song is made as soon as all but
 * its renders are here, and once more when those are. The messages are listed in docs/bandlab-format.md.
 * At most one file is in memory at a time while they come, and one song's files while it is made.
 */
import { neededAssets } from '../engine/audio-store.ts';
import { findPcm } from '../engine/pcm.ts';
import type { Id } from '../model/types.ts';
import { bandlabSong, isFull, type Original, type ProjectDb } from '../storage/db.ts';
import { importBandlab } from './bandlab/import.ts';
import { finishImport } from './finish.ts';
import { BANDLAB, connect, type End, filePath, isObject, type Json, type Line, ownCopy } from './receive.ts';
import type { ImportDeps, ImportResult } from './types.ts';

export interface LibrarySong {
  /** BandLab's for the song in all its versions, if the exporter told. */
  id?: string;
  /** Until the newest version is known: the one that is here, or else the song's `id`. */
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
  /** How many of them were here before. Not certain while `looking`. */
  here: number;
  /** How many of all songs BandLab's tab has looked at. Null when it is through, or doesn't say. */
  looking: { at: number; of: number } | null;
  /** Nothing more comes, but some songs are still being made. */
  isEnding: boolean;
}

type Part = 'project' | 'renders';
const PATHS: Record<Part, RegExp> = { project: /^(samples|mixdown|cover)/, renders: /^renders/ };
/** How often BandLab's tab hears that this one is only busy, in ms. */
const BUSY = 10_000;
/** What a round of a song takes, roughly, in bytes. The panel in exporter/panel.js says the same. */
const EXPECTED: Record<Part, number> = { project: 110e6, renders: 140e6 };
export const FULL = 'There is too little room left in this browser for more songs. Up to 500 MB stay free so that you can still save your own work. What came over is kept. Free up disk space, or delete songs you don\'t need for good.';
/** What ends a transfer that BandLab's tab may begin again. */
export const LEFT = 'BandLab\'s tab went to another page before everything was here. Press the bookmark there again.';
export const CHOOSING = 'Somebody is choosing songs in BandLab\'s tab.';
/** Held by the tab that receives a library. */
export const LIBRARY_LOCK = 'openlab-library';
const TEXT: Record<End, string> = {
  unreachable: 'BandLab\'s tab can\'t be reached. Press the bookmark there again.',
  cancelled: 'It was stopped in BandLab\'s tab.', left: LEFT, choosing: CHOOSING,
  odd: 'BandLab\'s tab sent something OpenLabanda.Studio doesn\'t understand. The bookmark may be older or newer than this page. Reload this page, get the bookmark from it again, then press that on bandlab.com.',
  closed: 'BandLab\'s tab was closed before everything was here.',
  silent: 'BandLab\'s tab didn\'t send anything. Press the bookmark there again.',
};
const HAD = 'You had this song before. That one stays as it is, and this one comes next to it.';
const TAKEN = 'Your songs are already coming over in another tab. Go on there, or stop there first.';

const isRevision = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{6,64}$/.test(v);
/** An older exporter gives no `id`, which is BandLab's for the song in all its versions. */
const isSong = (v: unknown): v is { id?: string; revisionId: string; title: string } => (
  isObject(v) && isRevision(v.revisionId) && typeof v.title === 'string' && (v.id === undefined || isRevision(v.id))
);
const isListedSong = (v: unknown): v is { id: string; title: string; modifiedOn: string } => (
  isObject(v) && isRevision(v.id) && typeof v.title === 'string' && typeof v.modifiedOn === 'string'
);
/** An older exporter gives no `revisionId`. */
const isFailed = (v: unknown): v is { revisionId?: string; title: string; reason: string } => (
  isObject(v) && (v.revisionId === undefined || isRevision(v.revisionId)) && typeof v.title === 'string' && typeof v.reason === 'string'
);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** All paths in a manifest's `files`. */
const listed = (files: Json): unknown[] => Object.values(files).flatMap((v) => (isObject(v) ? Object.values(v) : v ?? []));

class TooFull extends Error {}
/** Bytes that songs may still take, or null when the browser doesn't say. Some are left for people's own work. */
async function freeSpace(win: Window): Promise<number | null> {
  const { quota, usage = 0 }: StorageEstimate = await win.navigator?.storage?.estimate?.().catch(() => ({})) ?? {};
  return quota === undefined ? null : quota - usage - Math.min(500e6, quota * 0.05);
}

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
  const id = original.project;
  const result = await readOriginal(original, db, deps);
  await db.saveMade(await finishLibrarySong(id ? { ...result, project: { ...result.project, id } } : result), original);
});

/** Read the stored export without measuring or rendering a mix. */
export async function readOriginal(original: Original, db: ProjectDb, deps: ImportDeps) {
  const { manifest } = original;
  const revision = JSON.parse(await original.revision.text()) as Json;
  const files = new Map<string, Blob>();
  for (const [path, asset] of Object.entries(original.files)) {
    const blob = await db.asset(asset);
    if (blob) files.set(path, blob);
  }
  return importBandlab({ manifest, revision, files }, deps, undefined, (path) => original.files[path]);
}

/** Without a mix to compare, validate plain WAVs without keeping a whole decoded song in phone memory. */
async function finishLibrarySong(result: ImportResult) {
  const { project, assets } = result;
  if (project.origin?.mixdownAssetId) return finishImport(result);
  for (const id of neededAssets(project)) {
    const file = assets.get(id);
    if (!file || !await findPcm(file, 44100)) return finishImport(result);
  }
  return project;
}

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

/** Whether a library is coming over, in any tab. */
export const isReceiving = async (): Promise<boolean> => (
  !!(await globalThis.navigator?.locks?.query())?.held?.some((l) => l.name === LIBRARY_LOCK)
);

/**
 * Call when the address ends in #receive-library, or with BandLab's `tab` after `awaitHello`, which it then tells to go on.
 * Resolves when it is over and all songs that came are made: with null when BandLab's tab got to the end, otherwise with what stopped it. That is
 * empty when `signal` did. Before each song is made it waits for `quiet`.
 */
export function receiveLibrary(
  win: Window, db: ProjectDb, deps: ImportDeps, tell: (state: LibraryState) => void, signal: AbortSignal,
  tab?: Window, quiet: (signal: AbortSignal) => Promise<void> = async () => {}, chosen?: string[],
): Promise<string | null> {
  const sender = tab ?? win.opener as Window | null;
  const start = async () => {
    if (tab) {
      const deleted = await db.deletedAtBandlab();
      if (signal.aborted) return '';
      tab.postMessage({ openlab: 1, type: 'go', deleted, chosen }, BANDLAB);
    }
    return receive(win, db, deps, tell, signal, sender, quiet, chosen && new Set(chosen));
  };
  // Two at once would ask BandLab for everything twice.
  return globalThis.navigator?.locks?.request(LIBRARY_LOCK, { ifAvailable: true }, (lock) => {
    if (lock) return start();
    if (sender && sender.parent === sender) sender.postMessage({ openlab: 1, type: 'taken' }, BANDLAB);
    return TAKEN;
  }) ?? start();
}

function receive(
  win: Window, db: ProjectDb, deps: ImportDeps, tell: (state: LibraryState) => void, signal: AbortSignal, sender: Window | null, quiet: (signal: AbortSignal) => Promise<void>, chosen?: Set<string>,
): Promise<string | null> {
  return new Promise((resolve) => {
    let state: LibraryState = { songs: [], at: -1, fraction: 0, here: 0, looking: null, isEnding: false };
    const change = (more: Partial<LibraryState>) => { state = { ...state, ...more }; tell(state); };
    const changeSongs = (f: (song: LibrarySong, i: number) => Partial<LibrarySong> | false) => change({ songs: state.songs.map((s, i) => ({ ...s, ...f(s, i) })) });
    const changeSong = (id: string, more: Partial<LibrarySong>) => changeSongs((s) => s.revisionId === id && more);

    let line: Line | null = null;
    let isOver = false;
    const over = (why: string | null) => {
      if (isOver) return;
      isOver = true;
      line?.stop();
      cutOff();
      change({ isEnding: true });
      void work.then(() => making).then(() => resolve(why));
    };
    const stopFor = (e: unknown) => {
      if (isOver) return;
      console.error(e);
      const isTooFull = isFull(e) || e instanceof TooFull;
      line?.post({ type: isTooFull ? 'full' : 'cancel' });
      over(isTooFull ? FULL : 'A part of a song could not be stored. This device may be out of memory. What came over is kept. Close other tabs, then press the bookmark on bandlab.com again.');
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
          if (signal.aborted) return;
          await quiet(signal);
          if (signal.aborted) return;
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

    let isListed = false;
    /** The songs that need something yet, in their order. The progress is about these. */
    let todo: string[] = [];

    /** Nobody chose these songs, so deleted ones stay away. */
    let isAuto = false;
    /** BandLab's id of each song, which its versions share. */
    let ids = new Map<string, string | undefined>();
    /** By BandLab's id, when each song last changed there. Empty with an older exporter, which looks all of them up before it says anything. */
    let dates = new Map<string, string>();
    /** The songs of that list that BandLab's tab hasn't come back to yet. */
    const unseen = new Set<string>();
    /** The versions that were songs here before. */
    const had = new Set<string>();
    /** The versions of songs that came over by themselves. */
    const alone = new Set<unknown>();
    /** Tells of a song whether somebody has deleted it here by now, in this version or another. */
    const deletedNow = async (): Promise<(revisionId: string) => boolean> => {
      const deleted = new Set(isAuto ? await db.deletedAtBandlab() : []);
      return (revisionId) => deleted.has(revisionId) || deleted.has(ids.get(revisionId) ?? '');
    };

    /** Says what is here of these versions, and returns it. Deleted ones leave the list. */
    async function tellHave(revisionIds: string[]): Promise<Original[]> {
      const isDeleted = await deletedNow();
      const gone = new Set(revisionIds.filter(isDeleted));
      if (gone.size) change({ songs: state.songs.filter((s) => !gone.has(s.revisionId)), at: -1 });
      const chosen = new Set(revisionIds.filter((id) => !gone.has(id)));
      if (!isAuto) await db.wantAgain(chosen);
      const originals = (await db.originals()).filter((o) => chosen.has(o.revisionId));
      const free = await freeSpace(win);
      for (const o of originals) stored.set(o.revisionId, new Set(Object.keys(o.files)));
      line!.post({
        type: 'have', free: free && Math.max(0, free),
        songs: Object.fromEntries([
          ...originals.map((o) => [o.revisionId, { files: Object.keys(o.files), done: o.done }]),
          ...[...gone].map((id) => [id, { files: [], done: 'deleted' }]),
        ]),
      });
      return originals;
    }

    /** Once, when it is known which songs there are and what is here of them. */
    async function begin(): Promise<void> {
      // A tab that closed at the wrong moment, or an error, may have left some that aren't made yet.
      const left = await db.unmade();
      const own = new Set((await db.originals()).map((o) => o.project));
      for (const { id } of await db.list()) if (!own.has(id)) alone.add((await db.load(id)).origin?.revisionId);
      change({ here: state.songs.filter((s) => had.has(s.revisionId)).length });
      changeSongs((s) => alone.has(s.revisionId) && { reason: HAD });
      changeSongs((s) => (had.has(s.revisionId) ? { state: 'ready' } : left.some((o) => o.revisionId === s.revisionId) && { state: 'coming' }));
      for (const o of left) void make(o.revisionId);
    }

    async function answer(): Promise<void> {
      const originals = await tellHave(state.songs.map((s) => s.revisionId));
      const whole = new Set(originals.filter((o) => o.done === 'all').map((o) => o.revisionId));
      todo = state.songs.map((s) => s.revisionId).filter((id) => !whole.has(id));
      for (const o of originals) if (o.project) had.add(o.revisionId);
      await begin();
    }

    /** Says which songs are here, and which of those needn't be looked up, because they are complete and haven't changed since. */
    async function compare(songs: { id: string; title: string }[]): Promise<void> {
      // Like this, a deleted one is looked up, and then stays away or comes back.
      const deleted = new Set(await db.deletedAtBandlab());
      /** The last version that came of each. */
      const last = new Map<string, Original>();
      for (const o of await db.originals()) {
        const id = bandlabSong(o);
        if (id === undefined || !dates.has(id) || deleted.has(o.revisionId)) continue;
        const other = last.get(id);
        if (!other || other.received <= o.received) last.set(id, o);
      }
      const known = new Map<string, string | null>();
      for (const [id, o] of last) {
        const isSame = o.done === 'all' && !!o.modifiedOn && o.modifiedOn === dates.get(id);
        if (isSame) ids.set(o.revisionId, id);
        if (o.project) had.add(o.revisionId);
        if (isSame || o.project) known.set(id, isSame ? o.revisionId : null);
      }
      for (const { id } of songs) if (!known.get(id)) unseen.add(id);
      // As BandLab's tab goes through them: new ones first.
      const listed = [...songs.filter((s) => !known.has(s.id)), ...songs.filter((s) => known.has(s.id))]
        .map(({ id, title }): LibrarySong => ({ id, revisionId: last.get(id)?.revisionId ?? id, title, state: 'waiting', reason: '' }));
      todo = listed.filter((s) => unseen.has(s.id!)).map((s) => s.revisionId);
      change({ songs: listed, looking: unseen.size ? { at: songs.length - unseen.size, of: songs.length } : null });
      const free = await freeSpace(win);
      line!.post({ type: 'known', free: free && Math.max(0, free), songs: Object.fromEntries(known) });
      await begin();
    }

    /** BandLab's tab has looked this one up. One that it couldn't goes by its `id`. */
    async function look(id: string, revisionId: string): Promise<void> {
      const before = state.songs.find((s) => s.id === id)!.revisionId;
      if (before !== revisionId) {
        changeSong(before, { revisionId, state: 'waiting', reason: alone.has(revisionId) ? HAD : '' });
        todo = todo.map((t) => (t === before ? revisionId : t));
      }
      const [original] = await tellHave([revisionId]);
      if (original?.project && before !== revisionId) { had.add(revisionId); changeSong(revisionId, { state: 'ready' }); }
      const at = state.looking!.at + 1;
      change({
        here: state.songs.filter((s) => had.has(s.revisionId)).length, fraction: todo.indexOf(revisionId) / (2 * todo.length),
        looking: at < state.looking!.of ? { ...state.looking!, at } : null,
      });
      const modifiedOn = dates.get(id);
      // Also of a deleted one, so that its next version stays away too.
      await db.changeOriginal(revisionId, (now) => (now && (now.modifiedOn !== modifiedOn || !bandlabSong(now)) ? { ...now, modifiedOn, song: id } : undefined));
    }

    async function needRoom(bytes: number): Promise<void> {
      const free = await freeSpace(win);
      if (free !== null && free < bytes) throw new TooFull(`${bytes} bytes are needed, ${free} are free`);
    }

    async function store(id: string, path: string, blob: Blob, fraction: number): Promise<void> {
      // Now its size is known, and some songs are far larger than most.
      await needRoom(blob.size);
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

    /** A song that got no `end` before something else came couldn't be read to its end. */
    const cutOff = () => {
      if (coming && state.songs[coming.at]!.state === 'coming') changeSong(coming.revisionId, { state: 'failed' });
      coming = null;
    };

    const hear = (data: Json): boolean => {
      // An older exporter may have ignored the recovery selection.
      if (chosen && (data.type === 'list' || data.type === 'library') && Array.isArray(data.songs)
        && data.songs.some((s) => !chosen.has(s?.id))) return false;
      if (data.type === 'list') {
        const { songs } = data;
        if (isListed || !Array.isArray(songs) || !songs.length || !songs.every(isListedSong)) return false;
        dates = new Map(songs.map((s) => [s.id, s.modifiedOn]));
        if (dates.size < songs.length) return false;
        isListed = true;
        isAuto = data.auto === true;
        next(() => compare(songs));
      } else if (data.type === 'library' && dates.size) {
        const { songs } = data;
        if (!Array.isArray(songs) || !songs.every(isSong)) return false;
        for (const { id, revisionId } of songs) {
          if (!id || !unseen.delete(id) || ids.has(revisionId)) return false;
          ids.set(revisionId, id);
          next(() => look(id, revisionId));
        }
      } else if (data.type === 'library') {
        const { songs } = data;
        if (isListed || !Array.isArray(songs) || !songs.length || !songs.every(isSong)) return false;
        if (new Set(songs.map((s) => s.revisionId)).size < songs.length) return false;
        change({ songs: songs.map(({ revisionId, title }) => ({ revisionId, title, state: 'waiting', reason: '' })) });
        isListed = true;
        ids = new Map(songs.map((s) => [s.revisionId, s.id]));
        isAuto = data.auto === true;
        next(answer);
      } else if (data.type === 'begin') {
        const { revisionId, part, manifest, revision, total } = data;
        const at = state.songs.findIndex((s) => s.revisionId === revisionId);
        if (at < 0 || !isRevision(revisionId) || (part !== 'project' && part !== 'renders') || !isObject(manifest) || !isObject(revision)) return false;
        cutOff();
        const all = typeof total === 'number' && total > 0 ? total : 1;
        coming = { revisionId, at, part, total: all, got: 0 };
        const { title } = state.songs[at]!;
        change({ at });
        // They come in this order, so one that was passed over couldn't be read.
        if (part === 'project') changeSongs((s, i) => (i === at && s.state !== 'ready' ? { state: 'coming' } : i < at && s.state === 'waiting' && { state: 'failed' }));
        const here = [...stored.get(revisionId) ?? []].filter((path) => PATHS[part].test(path)).length;
        next(() => needRoom(EXPECTED[part] * Math.max(0, 1 - here / all)));
        if (part === 'project') {
          next(async () => {
            // Without an original nothing of it is kept.
            const isDeleted = await deletedNow();
            await db.changeOriginal(revisionId, (now) => (now || isDeleted(revisionId) ? undefined : {
              revisionId, title, revision: new Blob([JSON.stringify(revision)]), manifest, files: {}, received: new Date().toISOString(), done: 'no', due: false, project: null, madeAt: null,
              modifiedOn: dates.get(ids.get(revisionId) ?? ''),
            }));
          });
        }
      } else if (data.type === 'file') {
        const { path, blob } = data;
        if (!coming || typeof path !== 'string' || !filePath.test(path) || !PATHS[coming.part].test(path) || !(blob instanceof Blob)) return false;
        const { revisionId, part, total } = coming;
        // One that comes twice takes the place of the first, as in receive.ts.
        stored.set(revisionId, (stored.get(revisionId) ?? new Set()).add(path));
        const within = Math.min(1, ++coming.got / total);
        const [at, count] = [Math.max(0, todo.indexOf(revisionId)), todo.length || 1];
        next(() => store(revisionId, path, blob, ((part === 'renders' ? count : 0) + at + within) / (2 * count)));
      } else if (data.type === 'end') {
        const { problems, files } = data;
        if (!coming || !Array.isArray(problems) || !isObject(files)) return false;
        const { revisionId, part } = coming;
        coming = null;
        next(() => complete(revisionId, part, files, texts(problems)));
      } else if (data.type === 'library-end') {
        const { stopped, failed } = data;
        if (!isListed || (stopped !== null && typeof stopped !== 'string') || !Array.isArray(failed) || !failed.every(isFailed)) return false;
        next(async () => {
          changeSongs((s) => ({
            state: s.state === 'waiting' && stopped === null ? 'failed' : s.state,
            reason: failed.filter((f) => (f.revisionId ? f.revisionId === s.revisionId : f.title === s.title)).map((f) => f.reason).join(' ') || s.reason,
          }));
          over(stopped);
        });
      }
      return true;
    };
    line = connect(win, hear, () => isListed, (end) => over(TEXT[end]), sender, { list: true });
    signal.addEventListener('abort', () => {
      line?.post({ type: 'cancel' });
      over('');
    });
    tell(state);
  });
}

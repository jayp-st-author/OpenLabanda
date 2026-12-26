/** The open song's life: start, open, save, close. Everything else edits it. */
import { create } from 'zustand';
import type { AudioStore } from '../engine/audio-store.ts';
import type { LibraryState } from '../import/library.ts';
import type { Id, Project } from '../model/types.ts';
import { newProject, withOriginals } from '../model/ops.ts';
import { formatSize, plural } from './format.ts';
import { useStudio } from '../model/store.ts';
import { askSure } from './dialogs/ask.tsx';
import { writeBundle } from '../storage/bundle.ts';
import { songLock, whileOpening } from '../storage/db.ts';
import { isRecording, type LostRecording, lostRecordings, releaseInput } from './recording.ts';
import { audio, db, leaving, player, syncPlayer, toast, toastError, transport, useView } from './session.ts';
import { keepFile, soundFile, soundsSaved, unsavedSounds } from './sounds.ts';
import { choosePoints } from './timeline/points.ts';
import { during } from './toast.ts';
import { foldedOf } from './view.ts';

export type SaveState = 'saved' | 'waiting' | 'saving' | 'failed';
interface App {
  screen: 'start' | 'studio';
  interrupted: LostRecording[];
  save: SaveState;
  /** When the open song was last written to this browser. Null until that is known. */
  savedAt: number | null;
  /** Something long is going on: what, and how far (0..1). With `cancel` it takes the whole screen. */
  busy: { text: string; fraction: number; cancel?(): void } | null;
  /** Shown in the Library until a song opens: why the one on its way isn't here. */
  notice: string;
  /** Many songs are coming from BandLab, or just have. The Library shows it until it is closed. */
  library: (LibraryState & { isOver: boolean; stop(): void }) | null;
  /** The studio opened BandLab's tab and waits for the bookmark there, for songs to be chosen, or in vain because it can't reach that tab. */
  asking: 'bookmark' | 'choosing' | 'lost' | null;
}
export const useApp = create<App>(() => ({ screen: 'start', interrupted: [], save: 'saved', savedAt: null, busy: null, notice: '', library: null, asking: null }));
/** Whether songs are coming over right now. */
export const isBringing = (): boolean => { const { library } = useApp.getState(); return !!library && !library.isOver; };

/** Filled in by src/ui/online. A song that is also online has its newest state there, with edits that weren't sent yet. */
export const sharing = {
  load: async (_id: Id): Promise<Project | null> => null,
  opened(_project: Project): void {},
  /** Keep what wasn't sent yet in this browser. */
  flush: async (): Promise<void> => {},
  /** Another song comes, or none. At once, so that no edit can come in between. */
  closing(): void {},
  keepVersion: async (_label: string): Promise<void> => {},
  /** Going back to a version is an edit there, because others are in the song. False for other songs. */
  goBack: (_project: Project): boolean => false,
};

const AUTOSAVE_MS = 1000;

// --- Saving ---------------------------------------------------------------------------------

/** New songs nobody has touched yet, noted for this tab so that a reload doesn't forget it. */
const untouched = (id: Id): string => `openlab:new:${id}`;
/** From now on this song stays in the Library, whatever is in it. */
export function keepSong(id: Id): void { try { sessionStorage.removeItem(untouched(id)); } catch { /* Nothing was noted either. */ } }
/** On the way out of a new song in which nothing was done: it leaves no "Untitled song" behind. */
async function dropUntouched(project: Project): Promise<void> {
  try { if (!sessionStorage.getItem(untouched(project.id))) return; } catch { return; }
  keepSong(project.id);
  if (JSON.stringify({ ...newProject(), id: project.id }) === JSON.stringify(project)) await db.dropNew(project.id).catch(console.error);
}

let timer = 0;
let saving: Promise<void> | null = null;
/** Takes away the message that the song couldn't be saved. */
let savedAgain = (): void => {};

useStudio.subscribe((s, old) => {
  if (s.project === old.project || !s.dirty || useApp.getState().screen !== 'studio') return;
  keepSong(s.project.id);
  if (useApp.getState().save !== 'saving') useApp.setState({ save: 'waiting' });
  clearTimeout(timer);
  timer = window.setTimeout(() => void saveNow(), AUTOSAVE_MS);
});

/** Save until nothing is left to save. Never throws: a failure shows in the top bar and as a message. */
export function saveNow(): Promise<void> {
  clearTimeout(timer);
  return saving ??= write().finally(() => { saving = null; });
}

async function write(): Promise<void> {
  while (useApp.getState().screen === 'studio' && (useStudio.getState().dirty || unsavedSounds().size)) {
    const { project } = useStudio.getState();
    const sounds = unsavedSounds();
    useApp.setState({ save: 'saving' });
    try {
      await db.save(project, sounds);
    } catch (e) {
      useApp.setState({ save: 'failed' });
      console.error(e);
      const bin = await db.deleted().catch(() => null);
      savedAgain = toast({
        text: (e as Error).message, tone: 'error',
        actions: [
          ...(bin?.songs.length ? [{ label: 'Empty deleted songs', run: () => emptyDeleted(bin.songs.length, saveNow) }] : []),
          { label: 'Export project file', run: () => { saveBundle().catch(toastError); } },
        ],
      });
      return;
    }
    savedAgain();
    useApp.setState({ savedAt: Date.now() });
    soundsSaved(sounds);
    useStudio.getState().markSaved(project);
  }
  useApp.setState({ save: 'saved' });
  void checkSpace();
}

let warned = false;
async function checkSpace(): Promise<void> {
  const { usage = 0, quota = 0 } = await navigator.storage?.estimate?.().catch(() => ({})) as StorageEstimate ?? {};
  if (warned || !quota || usage / quota < 0.9) return;
  warned = true;
  const { songs, size } = await db.deleted();
  const full = 'The space for songs in this browser is nearly full.';
  toast(songs.length ? {
    text: `${full} ${plural(songs.length, 'deleted song')} still ${songs.length === 1 ? 'takes' : 'take'} ${formatSize(size)} of it.`, tone: 'error',
    actions: [{ label: 'Empty deleted songs', run: () => emptyDeleted(songs.length, () => toast({ text: 'The deleted songs are gone for good.' })) }],
  } : { text: `${full} Export songs you want to keep as project files, then delete them here.`, tone: 'error' });
}

/** Asks, then deletes them for good, but no sound that undo can still bring back into the open song. */
export function emptyDeleted(count: number, then: () => unknown): void {
  askSure({
    title: 'Empty deleted songs?', action: 'Delete for good',
    text: `${plural(count, 'deleted song')} with ${count === 1 ? 'its' : 'their'} versions and recordings will be gone from this browser. This can't be undone.`,
    done: () => {
      const { project, past, future } = useStudio.getState();
      const keep = new Set([project, ...[...past, ...future].map((step) => step.project)].flatMap((p) => Object.keys(p.assets)));
      db.emptyDeleted(keep).then(then).catch(toastError);
    },
  });
}
/** Days a deleted song can still come back. */
export const KEEP_DAYS = 30;

export function watchLeaving(): () => void {
  const onHide = () => { if (document.visibilityState === 'hidden') void saveNow(); };
  const onLeave = (e: BeforeUnloadEvent) => {
    leaving.finish();
    const unsaved = useStudio.getState().dirty || saving || isRecording();
    if (!isBringing() && (useApp.getState().screen !== 'studio' || !unsaved)) return;
    void saveNow();
    e.preventDefault();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('beforeunload', onLeave);
  return () => {
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('beforeunload', onLeave);
  };
}

// --- Opening and closing --------------------------------------------------------------------

/** The open song's lock. The storage looks at these before it deletes sounds or songs. */
let held: Held | null = null;
/** The lock of a song that is still being read, for a second click on it. */
let coming: Held | null = null;
interface Held {
  id: Id;
  /** From then on the import doesn't replace the song. */
  ready: Promise<void>;
  release(): Promise<void>;
}
/** Two tabs with the same song would overwrite each other, so say when that is about to happen. */
function hold(id: Id): Held | null {
  const { locks } = navigator;
  if (!locks) return null;
  const name = songLock(id);
  const leave = new AbortController();
  const left = new Promise<void>((resolve) => { leave.signal.onabort = () => resolve(); });
  let safe = () => {};
  const ready = new Promise<void>((resolve) => { safe = resolve; });
  const stay = () => { safe(); return left; };
  const done = (async () => {
    const first = await locks.request(name, { ifAvailable: true }, (got) => got && stay().then(() => true));
    if (first || leave.signal.aborted) return;
    await Promise.all([
      // In line for it, so the song still counts as open once the other tab has closed it.
      locks.request(name, { signal: leave.signal }, stay),
      // The import has it `shared`, for a moment that is worth waiting for. One of the others is ours.
      locks.query().then(({ held: now = [], pending = [] }) => {
        if ([...now, ...pending].filter((l) => l.name === name && l.mode !== 'shared').length < 2) return;
        safe();
        toast({ text: 'This song is also open in another tab. Close one of them, or the last one you change will replace the other.', tone: 'error' });
      }),
    ]);
  })().catch((e) => { if (!leave.signal.aborted) console.error(e); }).finally(safe);
  return { id, ready, release: () => { leave.abort(); return done; } };
}

/** Get the open song ready to make way for another. False, after a message, when that would lose something. */
export async function settled(): Promise<boolean> {
  if (useApp.getState().screen !== 'studio') return true;
  const recording = () => {
    if (isRecording()) toast({ text: 'Stop recording first, so the recording is kept.' });
    return isRecording();
  };
  if (recording()) return false;
  leaving.finish();
  let project: Project;
  // Both take a while, in which the song can still be changed. The next one opens only once nothing new has come.
  do {
    await saveNow();
    if (useApp.getState().save === 'failed') return false;
    ({ project } = useStudio.getState());
    await sharing.flush();
  } while (useStudio.getState().project !== project);
  // R works all that time too.
  return !recording();
}

/** Show a song. `sounds` are files the storage doesn't have yet; then the song is saved at once. `decoded` has some of them loaded already, and `lock` is its lock if that is taken. */
export async function openProject(project: Project, sounds?: ReadonlyMap<Id, Blob>, decoded?: AudioStore, lock?: Held | null): Promise<void> {
  if (!await settled()) throw new Error('The song you are working on stays open, so nothing in it is lost. The other one was not opened.');
  const left = useStudio.getState().project;
  if (useApp.getState().screen === 'studio' && left.id !== project.id) void dropUntouched(left);
  sharing.closing();
  transport.stop();
  transport.seek(0);
  releaseInput();
  choosePoints(null);
  project = withOriginals(project);
  useStudio.getState().open(project);
  sharing.opened(project);
  for (const [id, blob] of sounds ?? []) keepFile(id, blob);
  if (decoded) audio.adopt(decoded, [...sounds?.keys() ?? []].map((id) => [id, id]));
  useView.setState((v) => ({
    scrollX: 0, scrollY: 0, automation: false, armedAutomation: new Set(), automationLane: {}, folded: foldedOf(project.id), dockOpen: v.size === 'phone' && v.dockOpen,
  }));
  useApp.setState({ screen: 'studio', interrupted: [], save: 'saved', savedAt: null, busy: null, notice: '' });
  useStudio.getState().selectTrack(project.tracks[0]?.id ?? null);
  if (held?.id !== project.id) {
    void held?.release();
    held = lock ?? hold(project.id);
  }
  if (sounds) useStudio.setState({ dirty: true });
  // Side by side, because saving a big song takes seconds, and nothing that comes next needs it.
  await Promise.all([sounds && saveNow(), syncPlayer()]);
}

/** What comes right after an empty song has opened. Filled in by the app: the question what to begin with. */
export const beginning = { ask: (): void => {} };
export async function newSong(): Promise<void> {
  const project = newProject();
  try { sessionStorage.setItem(untouched(project.id), '1'); } catch { /* Then it stays in the Library. */ }
  await openProject(project, new Map());
  beginning.ask();
}
export async function openSaved(id: Id): Promise<void> {
  await whileOpening(id, async () => {
    // Before reading it, or the import could replace it in between, and the older one would be saved over that.
    const lock = [held, coming].find((l) => l?.id === id) ?? (coming = hold(id));
    try {
      await lock?.ready;
      await openProject(await sharing.load(id) ?? await db.load(id), undefined, undefined, lock);
    } catch (e) {
      if (lock !== held) void lock?.release();
      throw e;
    } finally {
      if (coming === lock) coming = null;
    }
  });
  if (useStudio.getState().project.id !== id) return;
  const interrupted = await lostRecordings().catch(toastError);
  if (interrupted?.length && useStudio.getState().project.id === id) useApp.setState({ interrupted });
}

export async function closeSong(): Promise<void> {
  if (!await settled()) return;
  sharing.closing();
  transport.stop();
  releaseInput();
  player.preview(null);
  const released = held?.release();
  held = null;
  // Begun before the Library shows, so its list comes after this.
  const dropped = dropUntouched(useStudio.getState().project);
  useApp.setState({ screen: 'start', interrupted: [] });
  useStudio.getState().open(newProject());
  // Only now is it certain that undo can't bring back a sound the saved songs no longer use.
  await Promise.all([released, dropped]);
  await db.collect().catch(console.error);
}

// --- Files ----------------------------------------------------------------------------------

export const fileName = (name: string, ext: string): string => (
  `${name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '').slice(0, 100) || 'Song'}.${ext}`
);

export function download(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** The open song as a project file, or another one from the storage. */
export async function saveBundle(project = useStudio.getState().project): Promise<void> {
  download(await during(() => writeBundle(project, soundFile)), fileName(project.name, 'olab'));
}

export async function keepVersion(label: string): Promise<void> {
  await saveNow();
  if (useApp.getState().save === 'failed') return;
  const { project } = useStudio.getState();
  await db.snapshot(project.id, label);
  await sharing.keepVersion(label).catch(console.error);
  versioned = project;
  toast({ text: `Saved the version "${label}".` });
}
let versioned: Project | null = null;
/** Save, and keep what is saved as a version named after the time. Pressing it out of habit makes no more of the same. */
export async function saveVersion(): Promise<void> {
  if (useStudio.getState().project !== versioned) { await keepVersion(new Date().toLocaleString()); return; }
  await saveNow();
  toast({ text: 'Saved. Nothing has changed since the last version.' });
}
export async function restoreVersion(versionId: Id): Promise<void> {
  if (!await settled()) return;
  if (sharing.goBack(withOriginals(await db.load(versionId)))) return;
  await openSaved((await db.restore(versionId)).id);
  toast({ text: 'The song is back at that version. What you had before is in the version history.' });
}
export async function duplicateSong(): Promise<void> {
  if (!await settled()) return;
  keepSong(useStudio.getState().project.id);
  await openProject(await db.duplicate(useStudio.getState().project.id));
  toast({ text: 'This is the copy. The original is in your Library.' });
}


/** The open song's life: start, open, save, close. Everything else edits it. */
import { create } from 'zustand';
import type { AudioStore } from '../engine/audio-store.ts';
import type { LibraryState } from '../import/library.ts';
import type { Id, Project } from '../model/types.ts';
import { newId, newProject, withOriginals } from '../model/ops.ts';
import { formatSize, plural } from './format.ts';
import { useStudio } from '../model/store.ts';
import { askSure, closeDialog } from './dialogs/ask.tsx';
import { diff } from '../share/changes.ts';
import { writeBundle } from '../storage/bundle.ts';
import { Replaced, songLock, versionOf, whileOpening } from '../storage/db.ts';
import { isRecording, type LostRecording, lostRecordings, releaseInput } from './recording.ts';
import { audio, db, leaving, player, syncPlayer, toast, toastError, transport, useView } from './session.ts';
import { keepFile, soundFile, soundsSaved, unsavedSounds } from './sounds.ts';
import { choosePoints } from './timeline/points.ts';
import { during, useWork } from './toast.ts';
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
  /** Whether the open song is online. Such a song may be open in several tabs. */
  isOnline: (): boolean => false,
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

/**
 * The open song as this tab last loaded or saved it, and which stored state that is. `shared`: it was online until just
 * now, and other tabs saved it too, so a stored state that says the same is as good.
 */
let base: { project: Project; at?: number; shared?: true } | null = null;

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

/** Milliseconds before a save that failed is tried again: once before anything is said, and from then on by itself. */
const AGAIN = [1000, 30_000] as const;

/** Save until nothing is left to save. Never throws: a failure shows in the top bar and as a message, unless `quiet`. `leaving`: the page may be gone in a moment. */
export function saveNow(leaving = false, quiet = false): Promise<void> {
  clearTimeout(timer);
  return saving ??= write(leaving, quiet).finally(() => { saving = null; });
}

async function write(atOnce: boolean, quiet: boolean): Promise<void> {
  let again = quiet;
  while (useApp.getState().screen === 'studio' && (useStudio.getState().dirty || unsavedSounds().size)) {
    // This tab may have slept while another one took the song. The browser says so before it answers this.
    if (!atOnce && held) await navigator.locks.request(`openlab-awake-${newId()}`, () => {}).catch(console.error);
    atOnce = false;
    // What isn't saved becomes a copy, see `lose`.
    if (held?.lost) return;
    const lock = held;
    const isAlone = () => !base?.shared || !others || sharing.isOnline() || !lock || lock.got;
    // It was online in several tabs until just now, and another one goes on with it.
    if (!isAlone() && !await lock!.ready && !isAlone()) { void letGo(lock!); return; }
    const { project } = useStudio.getState();
    const sounds = unsavedSounds();
    useApp.setState({ save: 'saving' });
    try {
      // The tabs of an online song have the same state from the server, so they may save over each other.
      await db.save(project, sounds, lock && others && !sharing.isOnline() ? base?.at : undefined);
      base = { project, at: versionOf(project) };
    } catch (e) {
      if (e instanceof Replaced) {
        const stored = base?.shared && await db.load(project.id).catch(() => null);
        if (stored && !diff(stored, base!.project, true).length) { base = { project: base!.project, at: versionOf(stored) }; continue; }
        lock!.lost = true;
        void letGo(lock!);
        return;
      }
      console.error(e);
      if (!again) {
        again = true;
        await new Promise((resolve) => { setTimeout(resolve, AGAIN[0]); });
        continue;
      }
      useApp.setState({ save: 'failed' });
      clearTimeout(timer);
      timer = window.setTimeout(() => void saveNow(false, true), AGAIN[1]);
      if (quiet) return;
      const bin = await db.deleted().catch(() => null);
      savedAgain();
      savedAgain = toast({
        // Until it is saved, or somebody has read it.
        text: (e as Error).message, tone: 'error', closed: () => {},
        actions: [
          ...(bin?.songs.length ? [{ label: 'Empty deleted songs', run: () => emptyDeleted(bin.songs.length, saveNow) }] : []),
          { label: 'Export project file', run: () => { saveBundle().catch(toastError); } },
        ],
      });
      return;
    }
    savedAgain();
    again = false;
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
  const onHide = () => { if (document.visibilityState === 'hidden') void saveNow(true); };
  const onLeave = (e: BeforeUnloadEvent) => {
    leaving.finish();
    const unsaved = useStudio.getState().dirty || saving || isRecording();
    if (!isBringing() && (useApp.getState().screen !== 'studio' || !unsaved)) return;
    void saveNow(true);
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
  /** Whether this tab has the lock, and isn't only in line for it. */
  got: boolean;
  /** Another tab took it by force. From then on this one must not save the song. */
  lost: boolean;
  /** Once it is known whether this tab has it. From then on the import doesn't replace the song. False: another tab has it open. */
  ready: Promise<boolean>;
  /** Once this tab has it, however long that takes. */
  mine: Promise<void>;
  /** Take it from a tab that doesn't answer. */
  take(): void;
  release(): Promise<unknown>;
}
/** Two tabs with the same song would overwrite each other, so only one has its lock. */
function hold(id: Id): Held | null {
  const { locks } = navigator;
  if (!locks) return null;
  const name = songLock(id);
  const leave = new AbortController();
  /** Ends the wait in line, also when the lock is taken by force. */
  const line = new AbortController();
  const left = new Promise<void>((resolve) => { leave.signal.onabort = () => { line.abort(); resolve(); }; });
  let [know, have] = [(_mine: boolean) => {}, () => {}];
  const ready = new Promise<boolean>((resolve) => { know = resolve; });
  const mine = new Promise<void>((resolve) => { have = resolve; });
  const stay = () => { lock.got = true; know(true); have(); return left; };
  /** Right at each request, so that `write` finds `lost` set. */
  const failed = (e: unknown) => {
    if (leave.signal.aborted) return;
    if (!lock.got) { console.error(e); know(true); return; }
    lock.lost = true;
    if (held === lock) void letGo(lock);
  };
  const all: Promise<unknown>[] = [];
  const lock: Held = {
    id, got: false, lost: false, ready, mine,
    take() {
      if (lock.got || line.signal.aborted) return;
      line.abort();
      all.push(locks.request(name, { steal: true }, stay).catch(failed));
    },
    release: () => { leave.abort(); return Promise.all(all); },
  };
  all.push(locks.request(name, { ifAvailable: true }, (got) => {
    if (got) return stay();
    if (leave.signal.aborted) return undefined;
    // In line for it, so the song still counts as open once the other tab has closed it.
    all.push(locks.request(name, { signal: line.signal }, stay).catch((e: unknown) => { if (!line.signal.aborted) failed(e); }));
    // The import has it `shared`, for a moment that is worth waiting for. One of the others is ours.
    all.push(locks.query().then(({ held: now = [], pending = [] }) => {
      if ([...now, ...pending].filter((l) => l.name === name && l.mode !== 'shared').length > 1) know(false);
    }).catch(failed));
    return undefined;
  }).catch(failed));
  return lock;
}

// --- One song, several tabs -----------------------------------------------------------------

/** Where a tab asks the one that has a song to let go of it, and hears what that says. */
const others = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('openlab-open-songs');
/** `busy`: it is saving the song, reading files into it or putting it online, and lets go of it after that. */
type Answer = 'busy' | 'online' | 'recording' | 'failed';
type Word = { ask: Id } | { song: Id; answer: Answer };
const REFUSED: Partial<Record<Answer, string>> = {
  recording: 'This song is being recorded in another tab. Stop there first.',
  failed: 'This song couldn\'t be saved in the other tab where it is open. Look there first, so nothing in it is lost.',
};
const movedText = (name: string): string => `“${name}” is open in another tab now.`;
const warnTwice = (): void => { toast({ text: 'This song is also open in another tab. Close one of them, or the last one you change will replace the other.', tone: 'error' }); };

let giving: Promise<void> | null = null;
others?.addEventListener('message', ({ data }: MessageEvent<Word>) => {
  if (!('ask' in data)) return;
  const say = (answer: Answer) => others.postMessage({ song: data.ask, answer } satisfies Word);
  const lock = [held, coming].find((l) => l?.id === data.ask);
  // Who is only in line for it has nothing to give.
  if (!lock?.got || lock.lost) return;
  // It is still opening here. The other tab asks again.
  if (lock !== held) say('busy');
  else if (sharing.isOnline()) void sharing.flush().finally(() => say('online'));
  else if (isRecording()) say('recording');
  else {
    say('busy');
    // The other tab asks again.
    if (!isWorking()) giving ??= give(lock).then((why) => { if (why) say(why); }).catch(toastError).finally(() => { giving = null; });
  }
});
/** Whether something is on its way into the song, such as a file or its place online. */
const isWorking = (): boolean => useWork.getState().running > 0;
/** Let another tab have the open song, with everything in it saved. Otherwise says why not. */
async function give(lock: Held): Promise<Answer | undefined> {
  if (!await settled()) return isRecording() ? 'recording' : 'failed';
  if (held === lock && !isWorking()) await moveAway();
  return undefined;
}
async function moveAway(text = movedText(useStudio.getState().project.name)): Promise<void> {
  // The other tab has it, so it stays, also when it is new and empty.
  keepSong(useStudio.getState().project.id);
  // An open dialog belongs to the song.
  closeDialog();
  await leave(text);
}

/** How often the other tab is asked, and how often in a row it may miss that. Counted here, because its own timers rest while it isn't seen. */
const ASK_MS = 1000;
const ASK_TIMES = 3;
/** Get a song from the tab that has it: here once that has saved it, or by force if it doesn't answer. False when another song was opened here meanwhile. */
async function bringHere(lock: Held): Promise<boolean> {
  const before = held;
  const goesOn = () => held === lock || (coming === lock && held === before);
  const busy = { text: 'Getting the song from your other tab', fraction: 0 };
  let silent = 0;
  let hear = (_e: MessageEvent<Word>) => {};
  let timer = 0;
  const answered = new Promise<void>((resolve, reject) => {
    hear = ({ data }) => {
      if (!('answer' in data) || data.song !== lock.id) return;
      silent = 0;
      if (data.answer === 'online') resolve();
      const why = REFUSED[data.answer];
      if (why) reject(new Error(why));
    };
    const ask = () => { silent++; others!.postMessage({ ask: lock.id } satisfies Word); };
    others!.addEventListener('message', hear);
    timer = window.setInterval(() => {
      if (!goesOn()) resolve();
      else if (silent >= ASK_TIMES) lock.take();
      else {
        useApp.setState({ busy });
        ask();
      }
    }, ASK_MS);
    ask();
  });
  try {
    await Promise.race([answered, lock.mine]);
    return goesOn();
  } finally {
    clearInterval(timer);
    others!.removeEventListener('message', hear);
    if (useApp.getState().busy === busy) useApp.setState({ busy: null });
  }
}

let losing: Promise<void> | null = null;
const letGo = (lock: Held): Promise<void> => losing ??= lose(lock).catch(toastError).finally(() => { losing = null; });
/** Another tab has the open song now, and this one didn't let go of it by itself. What isn't saved is kept as a copy. */
async function lose(lock: Held): Promise<void> {
  // It may just have got there, before the other tab read it.
  await saving;
  if (held !== lock) return;
  // The other tab closed it meanwhile, so this one goes on with it.
  if (lock.got && !lock.lost) { void saveNow(); return; }
  if (sharing.isOnline()) { held = hold(lock.id); return; }
  // Only in line for it: the tab that has it may have saved over what was saved here.
  const stored = lock.got ? null : await db.load(lock.id).catch(() => null);
  if (held !== lock) return;
  leaving.finish();
  const { project, dirty } = useStudio.getState();
  const isBehind = !!stored && JSON.stringify({ ...stored, loop: null }) !== JSON.stringify({ ...project, loop: null });
  if (!dirty && !unsavedSounds().size && !isRecording() && !isBehind) { await moveAway(); return; }
  const copy: Project = { ...project, id: newId(), name: `${project.name} (other tab)` };
  keepSong(lock.id);
  void lock.release();
  const own = held = hold(copy.id);
  // From here on the copy is the open song. So it stays open if there is no room for it, and a recording goes on in it.
  useStudio.getState().open(copy);
  base = null;
  useStudio.setState({ dirty: true });
  await saveNow();
  if (held !== own || useApp.getState().save === 'failed') return;
  if (isRecording()) { toast({ text: `${movedText(project.name)} Your recording goes on in a copy, “${copy.name}”.` }); return; }
  await moveAway(`${movedText(project.name)} What wasn't saved in this one is in your Library as “${copy.name}”.`);
}
/** The open song was online in several tabs, and isn't online any more. The tab that has its lock goes on with it. Call it at once, before anything is saved. */
export async function onlyHere(): Promise<void> {
  base = { project: useStudio.getState().project, at: base?.at, shared: true };
  if (held && !held.got && !await held.ready && !held.got) await letGo(held);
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
    await losing;
    if (useApp.getState().save === 'failed') return false;
    ({ project } = useStudio.getState());
    await sharing.flush();
  } while (useStudio.getState().project !== project);
  // R works all that time too.
  return !recording();
}

/** Show a song. `sounds` are files the storage doesn't have yet; then the song is saved at once. `decoded` has some of them loaded already, and `lock` is its lock if that is taken, and `at` the stored state it goes on from. */
export async function openProject(project: Project, sounds?: ReadonlyMap<Id, Blob>, decoded?: AudioStore, lock?: Held | null, at = versionOf(project)): Promise<void> {
  if (!await settled()) throw new Error('The song you are working on stays open, so nothing in it is lost. The other one was not opened.');
  if (lock?.lost) throw new Error('This song was opened in another tab just now.');
  const left = useStudio.getState().project;
  if (useApp.getState().screen === 'studio' && left.id !== project.id) void dropUntouched(left);
  sharing.closing();
  transport.stop();
  transport.seek(0);
  releaseInput();
  choosePoints(null);
  project = withOriginals(project);
  useStudio.getState().open(project);
  base = { project, at };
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
    if (!lock) void held?.ready.then((mine) => { if (!mine && !sharing.isOnline()) warnTwice(); });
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
      const mine = await lock?.ready ?? true;
      let project = await sharing.load(id);
      if (!project && !mine) {
        if (!others) warnTwice();
        else {
          if (!await bringHere(lock!)) return;
          project = await sharing.load(id);
          if (!project && !lock!.got) throw new Error('This song is open in another tab. Close it there, then open it here.');
        }
      }
      // What is online doesn't say which state is stored here.
      const at = project?.id === id ? (await db.list()).find((s) => s.id === id)?.savedAt : undefined;
      project ??= await db.load(id);
      // An online song of another account opens as a copy.
      await openProject(project, undefined, undefined, project.id === id ? lock : null, at);
    } finally {
      if (lock !== held) void lock?.release();
      if (coming === lock) coming = null;
    }
  });
  if (useStudio.getState().project.id !== id) return;
  const interrupted = await lostRecordings().catch(toastError);
  if (interrupted?.length && useStudio.getState().project.id === id) useApp.setState({ interrupted });
}

export async function closeSong(): Promise<void> {
  if (await settled()) await leave();
}
/** To the Library, which shows the `notice`. */
async function leave(notice = ''): Promise<void> {
  sharing.closing();
  transport.stop();
  releaseInput();
  player.preview(null);
  const released = held?.release();
  held = null;
  // Begun before the Library shows, so its list comes after this.
  const dropped = dropUntouched(useStudio.getState().project);
  useApp.setState({ screen: 'start', interrupted: [], ...(notice && { notice }) });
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


/** Many songs coming over from BandLab: the strip in the Library that shows it, and the lines there after a stop. */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { CHOOSING, FULL, isReceiving, LEFT, LIBRARY_LOCK, type LibrarySong, makeSong, receiveLibrary } from '../import/library.ts';
import { awaitHello, BANDLAB } from '../import/receive.ts';
import { isFull, type Original } from '../storage/db.ts';
import { android, inApp } from './android.ts';
import { Button, Progress } from './controls.tsx';
import { askSure, closeDialog } from './dialogs/ask.tsx';
import { importDeps, noteBrought } from './files.ts';
import { formatSize, plural } from './format.ts';
import { db, toast, toastError, useTransportState } from './session.ts';
import { isBringing, useApp } from './song.ts';
import './library.css';

/** Whether songs of a whole library can come over. The exporter lists them on BandLab's Library page. */
export const LIBRARY_READY: boolean = true;

/** The songs of a transfer that hasn't got to its end, for the Library. */
const UNFINISHED = 'openlab:library';
function noteUnfinished(ids: string[]): void {
  // Without room for it nothing is lost but the line about them.
  try { localStorage.setItem(UNFINISHED, JSON.stringify(ids)); } catch (e) { console.warn(e); }
}

/** Making a song is hard work for the computer, so it waits until a recording is over. */
const notRecording = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (!useTransportState.getState().recording) { resolve(); return; }
  const done = () => { off(); signal.removeEventListener('abort', done); resolve(); };
  const off = useTransportState.subscribe((s) => { if (!s.recording) done(); });
  signal.addEventListener('abort', done);
});

/**
 * Songs come from BandLab's tab, and are all kept as they come: from `tab`, which this page opened, or from the one that
 * opened this page at #receive-library.
 */
export async function receiveSongs(win: Window = window, tab?: Window, chosen?: string[]): Promise<void> {
  // Dropped at once, so a reload shows the Library and what is here.
  if (!tab) {
    win.history.replaceState(null, '', win.location.pathname + win.location.search);
    useApp.setState({ busy: null });
  }
  const control = new AbortController();
  const stop = () => control.abort();
  let known = '';
  useApp.setState({ asking: null, notice: '' });
  let showing = false;
  const result = await receiveLibrary(win, db, importDeps, (state) => {
    if (!showing && state.songs.length) {
      android('home');
      showing = true;
    }
    const ids = state.songs.map((s) => s.revisionId);
    if (ids.join() !== known) noteUnfinished(ids);
    known = ids.join();
    if (state.songs.some((s) => s.state === 'ready')) noteBrought();
    useApp.setState({ library: { ...state, isOver: false, stop } });
  }, control.signal, tab, notRecording, chosen);
  const stopped = inApp() && result && /bookmark|tab\b/i.test(result) && result !== LEFT && result !== CHOOSING
    ? 'BandLab stopped sending songs. What came over is kept. Bring your songs again to continue.' : result;
  if (tab && (stopped === LEFT || stopped === CHOOSING)) {
    if (stopped === CHOOSING && inApp()) {
      chosen = [];
      rememberSelection(chosen);
    }
    useApp.setState({ library: null });
    return waitFor(tab, win, stopped === LEFT ? 'bookmark' : 'choosing', chosen);
  }
  if (stopped !== null) {
    // The Stop button goes, and the keyboard would start again at the top of the page.
    const hadFocus = !!document.activeElement?.closest(`[aria-label="${NAME}"]`);
    useApp.setState({ library: null, notice: stopped });
    if (hadFocus) toLibrary();
  } else {
    localStorage.removeItem(UNFINISHED);
    useApp.setState((s) => ({ library: s.library && { ...s.library, isOver: true } }));
  }
  // The Library says it too, but not to somebody who has a song open.
  const { screen, library } = useApp.getState();
  const text = stopped ?? (library && outcome(library));
  if (screen === 'studio' && text) toast({ text, tone: stopped ? 'error' : 'plain' });
  // Another press in that tab brings what is new since.
  if (tab) void waitFor(tab, win, null).catch(waitFailed);
}

let waiting = new AbortController();
const waitFailed = (e: unknown) => { useApp.setState({ asking: null }); toastError(e); };
/**
 * Waits for the exporter in BandLab's tab, which then sends everything here. It goes on for as long as that tab is there,
 * whatever is on the screen. Without a `why` nothing is said about it.
 */
async function waitFor(tab: Window | null, win: Window, why: 'bookmark' | 'choosing' | null, chosen?: string[]): Promise<void> {
  waiting.abort();
  const { signal } = waiting = new AbortController();
  useApp.setState({ asking: why });
  const isThere = await awaitHello(win, tab, signal, (sender, selection) => {
    if (selection) chosen = selection;
    tab = sender;
    return !!useApp.getState().asking;
  });
  if (signal.aborted) return;
  if (isThere && tab) {
    if (inApp()) rememberSelection(chosen);
    await receiveSongs(win, tab, chosen);
    return;
  }
  if (!useApp.getState().asking) return;
  useApp.setState({ asking: 'lost' });
  if (useApp.getState().screen === 'studio') toast({ text: askingText().lost, tone: 'error' });
}
/** A press on the bookmark is still answered. */
function stopWaiting(): void {
  useApp.setState({ asking: null });
  toLibrary();
}

const SELECTION = 'openlab:bandlab-selection';
// Missing or empty means ask again. Only an explicit 'all' may restart a whole library.
function rememberSelection(chosen?: string[]): void {
  try {
    localStorage.removeItem(SELECTION);
    localStorage.setItem(SELECTION, JSON.stringify(chosen ?? 'all'));
  } catch (e) { console.warn(e); }
}
function lastSelection(): string[] | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SELECTION) ?? 'null');
    if (value === 'all') return undefined;
    if (Array.isArray(value) && value.every((id) => typeof id === 'string')) return value;
  } catch (e) { console.warn(e); }
  return [];
}

/** A replacement window needs a new opener. Finish writing the old transfer before taking its lock. */
export function resumeBandlab(): void {
  const again = () => {
    waiting.abort();
    useApp.setState({ asking: null });
    void openBandlab(window, true);
  };
  if (!isBringing()) return again();
  const off = useApp.subscribe(() => {
    if (isBringing()) return;
    off();
    queueMicrotask(again);
  });
  useApp.getState().library?.stop();
}

/** Opens BandLab's Library in a tab, from which the bookmark or the extension sends all songs here. */
export async function openBandlab(win: Window = window, resuming = false): Promise<void> {
  if (inApp() && (isBringing() || ['bookmark', 'choosing'].includes(useApp.getState().asking ?? ''))) return android('band');
  if (isBringing()) { toast({ text: 'Your songs from BandLab are already coming over.' }); return; }
  // During the click itself, or the browser takes it for an unwanted pop-up.
  const tab = win.open(`${BANDLAB}/library/projects/recent`, '_blank');
  if (!tab && !(inApp() && resuming)) { toast({ text: inApp() ? 'Could not open BandLab. Try again.' : 'The browser blocked BandLab\'s tab. Allow pop-ups for this page, then try again.', tone: 'error' }); return; }
  closeDialog();
  useApp.setState({ library: null, notice: '' });
  // At once: the bookmark asks for little more than a second. A newer version of the studio is offered when this is over.
  await waitFor(tab, win, 'bookmark', inApp() && resuming ? lastSelection() : undefined).catch(waitFailed);
}

const isHere = (n: number, all: number) => `${n} of ${plural(all, 'song')} ${n === 1 ? 'is' : 'are'} here`;
const STATE: Record<LibrarySong['state'], string> = { waiting: 'Waiting', coming: 'Coming over', ready: 'Ready', failed: 'Needs another try' };
const askingText = () => inApp() ? {
  bookmark: 'Sign in to BandLab to bring your songs here.',
  choosing: 'Choose your songs in BandLab.',
  lost: 'The connection to BandLab closed. Open BandLab again to continue.',
} : {
  bookmark: 'Press the bookmark in BandLab\'s tab. Everything else happens by itself.',
  choosing: 'Choose your songs in BandLab\'s tab.',
  lost: 'BandLab\'s tab was closed, or signing in there cut it off from this one. If it is still open, press the bookmark there and choose your songs. They then come over in a new tab.',
};

type Coming = NonNullable<ReturnType<typeof useApp.getState>['library']>;
/** The songs that weren't here before, and how many of them are now. */
function countNew({ songs, here }: Coming): { came: number; all: number } {
  return { came: songs.filter((s) => s.state === 'ready').length - here, all: songs.length - here };
}
function outcome(library: Coming): string {
  const { came, all } = countNew(library);
  if (!all) return 'Nothing new. All your songs from BandLab are here already.';
  if (came < all) return `${isHere(came, all)}. Bring your BandLab songs again to try the others.`;
  return `${plural(came, library.here ? 'new song' : 'song')} came over from BandLab${library.here ? ', the others were here already' : ''}.`;
}
function progress(library: Coming): string {
  const { songs, at, looking, isEnding } = library;
  const { came, all } = countNew(library);
  if (isEnding) return 'Finishing the songs that came over';
  if (!songs.length) return inApp() ? 'Looking up your songs on BandLab' : 'Waiting for BandLab\'s tab, which looks up your songs first';
  // How many are new isn't known yet.
  if (looking) return songs[at]?.state === 'coming' ? `Coming over: ${songs[at].title}` : 'Looking for what is new';
  if (at < 0) return 'Looking at what is already here';
  return `${came < all ? `${came} of ${plural(all, 'song')}` : 'All songs are here. BandLab\'s sound of their tracks is still coming'}: ${songs[at]!.title}`;
}

/** The button that had the focus is gone. */
const toLibrary = () => document.querySelector<HTMLElement>('.home-main')?.focus();

const NAME = 'Songs from BandLab';
/** At the top of the Library, while songs come and until somebody closes it. */
export function LibraryStrip({ showBookmark }: { showBookmark(): void }) {
  const library = useApp((s) => s.library);
  const asking = useApp((s) => s.asking);
  if (asking) {
    return (
      <section className="library" aria-label={NAME}>
        <p role="status">{askingText()[asking]}</p>
        <div>
          {inApp() || asking === 'lost' ? <Button onClick={() => void openBandlab(window, asking === 'lost')}>Open BandLab</Button> : <Button onClick={showBookmark}>Show the bookmark</Button>}
          <Button onClick={stopWaiting}>{asking === 'lost' ? 'Close' : 'Cancel'}</Button>
        </div>
      </section>
    );
  }
  if (!library) return null;
  const { songs, here, looking, fraction, isEnding, isOver, stop } = library;
  const { all } = countNew(library);
  const odd = songs.filter((s) => s.state === 'failed' || s.reason);
  return (
    <section className="library" aria-label={NAME}>
      {/* Once for each song. What happens inside one would be too much to hear. */}
      <p role="status">{isOver ? outcome(library) : progress(library)}</p>
      {looking && !isEnding && <p className="dim">Looking at your songs on BandLab: {looking.at} of {looking.of}</p>}
      {!isOver && !looking && here > 0 && all > 0 && <p className="dim">{plural(all, 'new song')}, the others are here already.</p>}
      {!isOver && <Progress value={fraction} label="All songs" />}
      <div key="buttons">
        {/* One element for both, never `disabled`, so that a focus on Stop is on Close at the end. */}
        {isOver ? <Button onClick={() => { useApp.setState({ library: null }); toLibrary(); }}>Close</Button> : <Button onClick={stop}>Stop</Button>}
        {!isOver && (inApp() ? <Button onClick={() => android('band')}>Show BandLab</Button>
          : <span className="dim">Keep this tab and BandLab's tab open. You can go on working here. Everything that came over is kept.</span>)}
      </div>
      {odd.length > 0 && (
        <details>
          <summary>{plural(odd.length, 'song')} to look at</summary>
          <ul aria-label="Songs to look at">
            {odd.map((s) => (
              <li key={s.revisionId}>
                <span className="library-name">{s.title}</span>
                <span className="dim">{STATE[s.state]}</span>
                {s.reason && <p className="dim">{s.reason}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

async function unfinished(): Promise<string> {
  const ids = JSON.parse(localStorage.getItem(UNFINISHED) ?? '[]') as string[];
  if (!ids.length) return '';
  const originals = (await db.originals()).filter((o) => ids.includes(o.revisionId));
  const here = originals.filter((o) => o.project).length;
  const whole = originals.filter((o) => o.done === 'all').length;
  const count = here < ids.length ? `${isHere(here, ids.length)}.`
    : `All songs are here, but ${ids.length - whole} of ${ids.length} still lack BandLab's sound of their tracks.`;
  return whole < ids.length ? `${count} ${inApp() ? 'Bring your BandLab songs again to go on.' : 'Press the bookmark on bandlab.com again to go on.'}` : '';
}

type Left = Awaited<ReturnType<typeof db.songless>>;

/** In the Library after a stop or a reload. `changed` hears of every new song, and `songs` is new after every look at them. */
export function LibraryLine({ songs, changed }: { songs: unknown; changed(): void }) {
  const [isElsewhere, setElsewhere] = useState<boolean>();
  const [text, setText] = useState('');
  const [left, setLeft] = useState<Left>([]);
  const [failed, setFailed] = useState<Original[]>([]);
  const look = () => { Promise.all([isReceiving(), unfinished(), db.songless()]).then(([is, line, list]) => { setElsewhere(is); setText(line); setLeft(list); }, console.error); };
  useEffect(look, [songs]);
  useEffect(() => {
    if (!isElsewhere) return;
    const control = new AbortController();
    // Granted when the other tab is done.
    navigator.locks.request(LIBRARY_LOCK, { signal: control.signal }, () => {}).then(changed, () => {});
    return () => control.abort();
  }, [isElsewhere]);
  if (isElsewhere === undefined) return null;
  if (isElsewhere) return <p className="notice library-line">Your songs from BandLab are coming over in another tab.</p>;

  const discard = (list: Left) => {
    const [first] = list;
    askSure({
      title: 'Delete what came over?', action: 'Delete what came over',
      text: `What came over of ${list.length === 1 ? `"${first!.title}"` : plural(list.length, 'song')} will be gone from this browser. That frees ${formatSize(list.reduce((sum, o) => sum + o.size, 0))}. Nothing changes on BandLab, and ${inApp() ? 'the app' : 'the bookmark there'} can bring ${list.length === 1 ? 'it' : 'them'} over again.`,
      done: () => {
        const ids = list.map((o) => o.revisionId);
        // Nobody is asked to go on with these any more.
        const wanted = JSON.parse(localStorage.getItem(UNFINISHED) ?? '[]') as string[];
        noteUnfinished(wanted.filter((id) => !ids.includes(id)));
        db.dropOriginals(ids).catch(toastError).finally(changed);
      },
    });
  };
  // Not those that were deleted since.
  const broken = failed.filter((o) => o.project || left.some((l) => l.revisionId === o.revisionId)).map((o) => o.title);
  return (
    <>
      <Making changed={changed} fail={(o) => setFailed((list) => [...list.filter((f) => f.revisionId !== o.revisionId), o])} />
      {broken.length > 0 && (
        <p className="notice" role="alert">
          {plural(broken.length, 'song')} from BandLab could not be opened: {broken.join(', ')}. {broken.length === 1 ? 'It is' : 'They are'} kept, and OpenLabanda.Studio tries again next time.
        </p>
      )}
      {text && (
        <p className="notice library-line">
          {text} <Button onClick={() => void openBandlab(window, true)}>Go on</Button> <Button onClick={() => { localStorage.removeItem(UNFINISHED); setText(''); }}>Dismiss</Button>
        </p>
      )}
      {left.length > 0 && (
        <details className="library-left">
          <summary>{plural(left.length, 'song')} from BandLab {left.length === 1 ? 'isn\'t' : 'aren\'t'} ready ({formatSize(left.reduce((sum, o) => sum + o.size, 0))})</summary>
          <ul aria-label="Songs that aren't ready">
            {left.map((o) => (
              <li key={o.revisionId}>
                <span className="library-name">{o.title}</span>
                <span className="dim">{o.done === 'no' ? 'Not all of it came over' : 'Not made into a song yet'}</span>
                <Button danger aria-label={`Delete what came over of ${o.title}`} onClick={() => discard([o])}>Delete what came over</Button>
              </li>
            ))}
          </ul>
          {left.length > 1 && <Button danger icon="trash" onClick={() => discard(left)}>{`Delete what came over of all ${left.length}`}</Button>}
        </details>
      )}
    </>
  );
}

/** Stays while a song is open in between. */
const usePause = create(() => ({ on: false }));

/**
 * Makes the songs that came over but weren't made yet when the studio was closed, one at a time. Only in the
 * Library, because it is hard work for the computer and could be heard in a song that plays.
 */
function Making({ changed, fail }: { changed(): void; fail(original: Original): void }) {
  const isPaused = usePause((s) => s.on);
  const [now, setNow] = useState({ at: 0, all: 0, title: '' });
  const [why, setWhy] = useState('');
  useEffect(() => {
    let isOver = false;
    (async () => {
      const left = await db.unmade();
      if (isPaused) { setNow({ at: 0, all: left.length, title: '' }); return; }
      for (const [i, original] of left.entries()) {
        if (isOver) return;
        setNow({ at: i + 1, all: left.length, title: original.title });
        try {
          await makeSong(original.revisionId, db, importDeps);
          changed();
        } catch (e) {
          console.error(e);
          if (isFull(e)) { setWhy(FULL); break; }
          fail(original);
        }
      }
      if (!isOver) setNow({ at: 0, all: 0, title: '' });
    })().catch(console.error);
    return () => { isOver = true; };
  }, [isPaused]);
  return (
    <>
      {now.all > 0 && (
        <p className="notice library-line">
          {isPaused ? `${plural(now.all, 'song')} from BandLab ${now.all === 1 ? 'is' : 'are'} here but not ready yet.` : `Getting your songs from BandLab ready, ${now.at} of ${now.all}: ${now.title}`}
          {' '}<Button onClick={() => usePause.setState({ on: !isPaused })}>{isPaused ? 'Go on' : 'Pause'}</Button>
        </p>
      )}
      {why && <p className="notice" role="alert">{why}</p>}
    </>
  );
}

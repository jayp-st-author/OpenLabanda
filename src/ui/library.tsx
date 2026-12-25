/** Many songs coming over from BandLab: their screen, and the lines on the start screen after a stop. */
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { FULL, isReceiving, LIBRARY_LOCK, type LibrarySong, makeSong, receiveLibrary } from '../import/library.ts';
import { isFull, type Original } from '../storage/db.ts';
import { Button, Progress } from './controls.tsx';
import { askSure } from './dialogs/ask.tsx';
import { importDeps } from './files.ts';
import { formatSize, plural } from './format.ts';
import { db, toastError } from './session.ts';
import { useApp } from './song.ts';
import './library.css';

/** Whether songs of a whole library can come over. The exporter lists them on BandLab's Library page. */
export const LIBRARY_READY: boolean = true;

/** The songs of a transfer that hasn't got to its end, for the start screen. */
const UNFINISHED = 'openlab:library';

/** The exporter opened this page at #receive-library and sends songs from BandLab's tab, which are all kept as they come. */
export async function receiveSongs(win: Window = window): Promise<void> {
  // Dropped at once, so a reload shows the start screen and what is here.
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  const control = new AbortController();
  const stop = () => control.abort();
  let known = 0;
  useApp.setState({ busy: null });
  const stopped = await receiveLibrary(win, db, importDeps, (state) => {
    if (state.songs.length !== known) localStorage.setItem(UNFINISHED, JSON.stringify(state.songs.map((s) => s.revisionId)));
    known = state.songs.length;
    useApp.setState({ library: { ...state, isOver: false, stop } });
  }, control.signal);
  if (stopped !== null) { useApp.setState({ library: null, notice: stopped }); return; }
  localStorage.removeItem(UNFINISHED);
  useApp.setState((s) => ({ library: s.library && { ...s.library, isOver: true } }));
}

const isHere = (n: number, all: number) => `${n} of ${plural(all, 'song')} ${n === 1 ? 'is' : 'are'} here`;
const STATE: Record<LibrarySong['state'], string> = { waiting: 'Waiting', coming: 'Coming over', ready: 'Ready', failed: 'Needs another try' };

export function LibraryScreen() {
  const library = useApp((s) => s.library);
  const heading = useRef<HTMLHeadingElement>(null);
  const isOver = !!library?.isOver;
  // Also when it is over, because the button that had the focus is gone then.
  useEffect(() => heading.current?.focus(), [!library, isOver]);
  if (!library) return null;
  const { songs, at, fraction, isEnding, stop } = library;
  const ready = songs.filter((s) => s.state === 'ready').length;
  const now = !songs.length ? 'Waiting for BandLab\'s tab, which looks up your songs first' : isEnding ? 'Finishing the songs that came over'
    : at < 0 ? 'Looking at what is already here' : `Song ${at + 1} of ${songs.length}: ${songs[at]!.title}`;
  return (
    <main className="library" aria-labelledby="library-title">
      <h1 id="library-title" ref={heading} tabIndex={-1}>{isOver ? isHere(ready, songs.length) : 'Bringing your songs over'}</h1>
      {isOver ? <Button primary large onClick={() => useApp.setState({ library: null })}>Show my songs</Button> : (
        <>
          {/* Once for each song. What happens inside one would be too much to hear. */}
          <p role="status">{now}</p>
          <Progress value={fraction} label="All songs" />
          <p className="dim">
            This can take hours. Keep this tab and BandLab's tab open. To play a song that is ready, open OpenLabanda.Studio in <a href="./" target="_blank" rel="noreferrer">another tab</a>.
            First every song comes over, then BandLab's sound of every track. Songs you have changed by then stay as you made them.
          </p>
          <div>
            <Button disabled={isEnding} onClick={stop}>Stop</Button>
            <span className="dim">Everything that came over is kept.</span>
          </div>
        </>
      )}
      {songs.length > 0 && (
        <ul aria-label="Songs">
          {songs.map((s) => (
            <li key={s.revisionId} className={s.state}>
              <span className="library-name">{s.title}</span>
              <span className="library-state">{STATE[s.state]}</span>
              {s.reason && <p className="dim">{s.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </main>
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
  return whole < ids.length ? `${count} Press the bookmark on bandlab.com again to go on.` : '';
}

type Left = Awaited<ReturnType<typeof db.songless>>;

/** On the start screen after a stop or a reload. `changed` hears of every new song, and `songs` is new after every look at them. */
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
      text: `What came over of ${list.length === 1 ? `"${first!.title}"` : plural(list.length, 'song')} will be gone from this browser. That frees ${formatSize(list.reduce((sum, o) => sum + o.size, 0))}. Nothing changes on BandLab, and the bookmark there can bring ${list.length === 1 ? 'it' : 'them'} over again.`,
      done: () => {
        const ids = list.map((o) => o.revisionId);
        // Nobody is asked to go on with these any more.
        const wanted = JSON.parse(localStorage.getItem(UNFINISHED) ?? '[]') as string[];
        localStorage.setItem(UNFINISHED, JSON.stringify(wanted.filter((id) => !ids.includes(id))));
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
          {text} <Button onClick={() => { localStorage.removeItem(UNFINISHED); setText(''); }}>Dismiss</Button>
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
 * Makes the songs that came over but weren't made yet when the studio was closed, one at a time. Only on the start
 * screen, because it is hard work for the computer and could be heard in a song that plays.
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

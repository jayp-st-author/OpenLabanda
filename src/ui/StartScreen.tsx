/** What you see when no song is open. */
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { DeletedInfo, ProjectInfo } from '../storage/db.ts';
import { run } from './actions.ts';
import { SendToOpenLabanda } from './bookmarklet.tsx';
import { Button, Menu, type MenuItem } from './controls.tsx';
import { askSure, askText, showDialog } from './dialogs/ask.tsx';
import { MasterFilesDialog } from './dialogs/MasterFilesDialog.tsx';
import { DEADLINE, openBandlabDialog } from './dialogs/ImportDialogs.tsx';
import { chooseFiles } from './files.ts';
import { formatSize, formatWhen } from './format.ts';
import { Icon, Mark } from './icons.tsx';
import { LIBRARY_READY, LibraryLine } from './library.tsx';
import { onlineAvailable } from '../online/config.ts';
import { AccountButton } from './online/Account.tsx';
import { OnlineList, useLinkedIds } from './online/Songs.tsx';
import { useOnline } from './online/state.ts';
import { db, toast, toastError, useView } from './session.ts';
import { emptyDeleted, KEEP_DAYS, newSong, openSaved, useApp } from './song.ts';
import './start.css';

export function StartScreen({ openFiles }: { openFiles(files: File[]): void }) {
  const [songs, setSongs] = useState<ProjectInfo[] | null>(null);
  const notice = useApp((s) => s.notice);
  const phone = useView((v) => v.size === 'phone');
  const [bin, setBin] = useState<{ songs: DeletedInfo[]; size: number }>({ songs: [], size: 0 });
  const refresh = useCallback(() => {
    db.list().then(setSongs, (e) => { setSongs([]); toastError(e); });
    db.deleted().then(setBin, console.error);
  }, []);
  useEffect(() => {
    refresh();
    const look = () => { if (document.visibilityState !== 'hidden') refresh(); };
    const stop = db.watch(look);
    document.addEventListener('visibilitychange', look);
    return () => { stop(); document.removeEventListener('visibilitychange', look); };
  }, [refresh]);
  const signedIn = useOnline((s) => !!s.me);
  const linked = useLinkedIds();
  const local = songs?.filter((s) => !linked.has(s.id));
  const then = (job: Promise<unknown>) => run(job.finally(refresh));
  const items = (s: ProjectInfo): MenuItem[] => [
    { label: 'Rename', icon: 'pencil', run: () => askText({ title: 'Rename song', label: 'Name', value: s.name, action: 'Rename', done: (name) => then(db.rename(s.id, name)) }) },
    { label: 'Duplicate', icon: 'copy', run: () => then(db.duplicate(s.id)) },
    'line',
    {
      label: 'Delete', icon: 'trash',
      run: () => then(db.bin(s.id).then(() => toast({
        text: `Deleted "${s.name}". It stays under Deleted songs for ${KEEP_DAYS} days.`, actions: [{ label: 'Undo', run: () => then(db.unbin(s.id)) }],
      }))),
    },
  ];
  const deleted = bin.songs.length > 0 && (
    <details className="start-deleted">
      <summary>Deleted songs ({bin.songs.length}), {formatSize(bin.size)}</summary>
      <p className="dim">They go for good after {KEEP_DAYS} days. Until then they can come back with their versions and recordings.</p>
      <ul>
        {bin.songs.map((s) => (
          <li key={s.id}>
            <span className="start-deleted-name">{s.name}</span>
            <Button aria-label={`Restore ${s.name}`} onClick={() => then(db.unbin(s.id))}>Restore</Button>
            <Button
              danger aria-label={`Delete ${s.name} for good`}
              onClick={() => askSure({ title: 'Delete this song for good?', text: `"${s.name}", its versions and its recordings will be gone from this browser. This can't be undone.`, action: 'Delete for good', done: () => then(db.delete(s.id)) })}
            >
              Delete for good
            </Button>
          </li>
        ))}
      </ul>
      {bin.songs.length > 1 && (
        <Button danger icon="trash" onClick={() => emptyDeleted(bin.songs.length, refresh)}>
          Delete all for good
        </Button>
      )}
    </details>
  );
  return (
    <main className="start">
      <div className="start-side">
        <h1><Mark size={72} />OpenLa<b>banda</b></h1>
        {notice && <p className="notice" role="alert">{notice}</p>}
        {LIBRARY_READY && <LibraryLine songs={songs} changed={refresh} />}
        <div className="start-actions">
          <Button primary large icon="plus" onClick={() => run(newSong())}>New song</Button>
          <Button large icon="bring" onClick={openBandlabDialog}>Bring a song from BandLab</Button>
          <Button large icon="folder" onClick={() => void chooseFiles().then(openFiles)}>Open a file</Button>
          <Button large icon="effects" onClick={() => showDialog(<MasterFilesDialog />)}>Master files</Button>
        </div>
        {!phone && <p className="dim">You can also drop files anywhere: songs, BandLab exports, audio and MIDI.</p>}
        <p className="dim">Songs stay in this browser, on this {phone ? 'device' : 'computer'}. {onlineAvailable ? 'Only what you share goes online.' : 'Nothing is uploaded.'}</p>
        {onlineAvailable && <div className="start-account"><AccountButton words /></div>}
      </div>
      {songs?.length === 0 && !signedIn ? <Invitation>{deleted}</Invitation> : (
        <section className="start-songs" aria-label="Your songs">
          <OnlineList />
          <h2>{signedIn ? 'Only on this device' : 'Recent songs'}</h2>
          {local?.length === 0 && <p className="dim">{songs?.length ? 'None. All your songs are online.' : 'None yet.'}</p>}
          <ul>
            {local?.map((s) => (
              <li key={s.id}>
                <button type="button" className="start-song" onClick={() => run(openSaved(s.id))}><span>{s.name}</span><span className="dim">{formatWhen(s.savedAt)}</span></button>
                <Menu label={`More for ${s.name}`} items={() => items(s)}><Icon name="more" /></Menu>
              </li>
            ))}
          </ul>
          {deleted}
        </section>
      )}
    </main>
  );
}

/** Fills the place of the song list while there are no songs. */
export function Invitation({ children }: { children?: ReactNode }) {
  const phone = useView((v) => v.size === 'phone');
  return (
    <section className="start-songs start-invite" aria-labelledby="start-invite">
      <h2 id="start-invite">Your BandLab songs can move in</h2>
      <p>Tracks, clips, notes, effects and mixer settings come along. {DEADLINE}</p>
      <SendToOpenLabanda />
      {!phone && <p>If your browser blocks the new tab, choose "Save as a file instead" on BandLab's page and drop the ZIP file here.</p>}
      <Button onClick={openBandlabDialog}>Use files instead</Button>
      {children}
    </section>
  );
}

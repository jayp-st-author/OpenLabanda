/** What you see when no song is open. */
import { useCallback, useEffect, useState } from 'react';
import type { ProjectInfo } from '../storage/db.ts';
import { run } from './actions.ts';
import { SendToOpenLabanda } from './bookmarklet.tsx';
import { Button, Menu, type MenuItem } from './controls.tsx';
import { askSure, askText } from './dialogs/ask.tsx';
import { DEADLINE, openBandlabDialog } from './dialogs/ImportDialogs.tsx';
import { chooseFiles } from './files.ts';
import { formatWhen } from './format.ts';
import { Icon, Mark } from './icons.tsx';
import { db, toastError, useView } from './session.ts';
import { newSong, openSaved, useApp } from './song.ts';
import './start.css';

export function StartScreen({ openFiles }: { openFiles(files: File[]): void }) {
  const [songs, setSongs] = useState<ProjectInfo[] | null>(null);
  const notice = useApp((s) => s.notice);
  const phone = useView((v) => v.size === 'phone');
  const refresh = useCallback(() => { db.list().then(setSongs, (e) => { setSongs([]); toastError(e); }); }, []);
  useEffect(refresh, [refresh]);
  const then = (job: Promise<unknown>) => run(job.then(refresh));
  const items = (s: ProjectInfo): MenuItem[] => [
    { label: 'Rename', icon: 'pencil', run: () => askText({ title: 'Rename song', label: 'Name', value: s.name, action: 'Rename', done: (name) => then(db.rename(s.id, name)) }) },
    { label: 'Duplicate', icon: 'copy', run: () => then(db.duplicate(s.id)) },
    'line',
    {
      label: 'Delete', icon: 'trash',
      run: () => askSure({ title: 'Delete this song?', text: `"${s.name}", its versions and its recordings will be gone from this browser. This can't be undone.`, action: 'Delete song', done: () => then(db.delete(s.id)) }),
    },
  ];
  return (
    <main className="start">
      <div className="start-side">
        <h1><Mark size={72} />OpenLa<b>banda</b></h1>
        {notice && <p className="notice" role="alert">{notice}</p>}
        <div className="start-actions">
          <Button primary large icon="plus" onClick={() => run(newSong())}>New song</Button>
          <Button large icon="bring" onClick={openBandlabDialog}>Bring a song from BandLab</Button>
          <Button large icon="folder" onClick={() => void chooseFiles().then(openFiles)}>Open a file</Button>
        </div>
        {!phone && <p className="dim">You can also drop files anywhere: songs, BandLab exports, audio and MIDI.</p>}
        <p className="dim">Songs stay in this browser, on this {phone ? 'device' : 'computer'}. Nothing is uploaded.</p>
      </div>
      {songs?.length === 0 ? <Invitation /> : (
        <section className="start-songs" aria-label="Recent songs">
          <h2>Recent songs</h2>
          <ul>
            {songs?.map((s) => (
              <li key={s.id}>
                <button type="button" className="start-song" onClick={() => run(openSaved(s.id))}><span>{s.name}</span><span className="dim">{formatWhen(s.savedAt)}</span></button>
                <Menu label={`More for ${s.name}`} items={() => items(s)}><Icon name="more" /></Menu>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

/** Fills the place of the song list while there are no songs. */
export function Invitation() {
  const phone = useView((v) => v.size === 'phone');
  return (
    <section className="start-songs start-invite" aria-labelledby="start-invite">
      <h2 id="start-invite">Your BandLab songs can move in</h2>
      <p>Tracks, clips, notes, effects and mixer settings come along. {DEADLINE}</p>
      <SendToOpenLabanda />
      {!phone && <p>If your browser blocks the new tab, choose "Save as a file instead" on BandLab's page and drop the ZIP file here.</p>}
      <Button onClick={openBandlabDialog}>Use files instead</Button>
    </section>
  );
}

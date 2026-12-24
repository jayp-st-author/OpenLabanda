/** A song without clips: three ways to begin, over the empty timeline. Dropping and clicking there still work. */
import { useStudio } from '../model/store.ts';
import { createTrack, run } from './actions.ts';
import { Button } from './controls.tsx';
import { chooseFiles } from './files.ts';
import { toggleRecording } from './recording.ts';
import { showDock, useTransportState, useView } from './session.ts';
import './empty-song.css';

export function EmptySong({ openFiles }: { openFiles(files: File[]): void }) {
  const empty = useStudio((s) => s.project.tracks.every((t) => !t.regions.length && !t.exact));
  const recording = useTransportState((s) => s.recording);
  const phone = useView((v) => v.size === 'phone');
  if (!empty || recording) return null;
  return (
    <section className="empty-song" aria-label="Begin your song">
      <Button icon="mic" onClick={() => run(toggleRecording())}>Record</Button>
      <Button icon="keys" onClick={() => { createTrack('instrument'); showDock('sound'); }}>Add an instrument</Button>
      <Button icon="folder" onClick={() => void chooseFiles().then(openFiles)}>{phone ? 'Choose a file' : 'Drop or choose a file'}</Button>
    </section>
  );
}

/** Under the last track, and in the first lane of an empty song: where a file can be dropped. Pressing it asks for one. */
import { useStudio } from '../model/store.ts';
import { chooseFiles } from './files.ts';
import { Icon } from './icons.tsx';
import { useTransportState, useView } from './session.ts';
import { rowsHeight } from './timeline/layout.ts';
import { useRows } from './timeline/Timeline.tsx';

export function DropHint({ openFiles }: { openFiles(files: File[]): void }) {
  const rows = useRows();
  const scrollY = useView((s) => s.scrollY);
  const width = useView((s) => s.width);
  const empty = useStudio((s) => !s.project.tracks.length);
  const recording = useTransportState((s) => s.recording);
  if (recording) return null;
  return (
    <div className="tl-under">
      <button type="button" className={`tl-drop${empty ? ' empty' : ''}`} style={{ top: rowsHeight(rows) + 6 - scrollY, width: width - 24 }} onClick={() => void chooseFiles().then(openFiles)}>
        <Icon name="note" size={20} />Drop a loop, or an audio, MIDI or video file
      </button>
    </div>
  );
}

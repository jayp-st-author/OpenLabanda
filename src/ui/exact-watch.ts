/** Says so when an edit makes a track leave Exact, and offers both ways back. */
import type { Project } from '../model/types.ts';
import { findTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { undo as undoLast } from './actions.ts';
import { restoreTrack, switchedTracks } from './edits.ts';
import { toast } from './session.ts';

/** Edits that switch tracks on purpose. */
const ON_PURPOSE = ['Play Editable', 'Keep the original sound'];

export function watchExact(): () => void {
  let shown: { ids: string[]; dismiss(): void } | null = null;
  return useStudio.subscribe((s, old) => {
    if (s.project === old.project || s.project.id !== old.project.id) return;
    // Undone some other way: the message is no longer true.
    if (shown?.ids.every((id) => findTrack(s.project, id)?.playback === 'exact')) { shown.dismiss(); shown = null; }
    const step = s.past.at(-1);
    if (step?.project !== old.project || ON_PURPOSE.includes(step.label)) return;
    const tracks = switchedTracks(old.project, s.project);
    if (tracks.length) shown = { ids: tracks.map((t) => t.id), dismiss: tell(old.project, tracks.map((t) => t.id), s.project.bpm !== old.project.bpm) };
  });
}

function tell(before: Project, ids: string[], tempo: boolean): () => void {
  const { edit } = useStudio.getState();
  const name = findTrack(before, ids[0]!)!.name;
  const who = ids.length === 1 ? `${name} now plays` : `${ids.length} tracks now play`;
  const undo = () => {
    if (useStudio.getState().past.at(-1)?.project === before) undoLast();
    else edit(`Undo changes to ${name}`, (p) => ids.reduce((x, id) => restoreTrack(x, before, id, 'exact'), p));
  };
  // At another tempo the original sound no longer fits the song, so then the only way back is Undo.
  const keep = { label: 'Keep the original sound', run: () => edit('Keep the original sound', (p) => ids.reduce((x, id) => restoreTrack(x, before, id, 'clips'), p)) };
  return toast({
    text: `${who} your clips with OpenLab's effects${tempo ? ', because the original sound only fits the old tempo' : ''}.`,
    actions: [{ label: 'Undo', run: undo }, ...(tempo ? [] : [keep])],
  });
}

/** Says so when an edit makes a track leave Exact, and offers both ways back. */
import type { Project } from '../model/types.ts';
import { findTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { undo as undoLast } from './actions.ts';
import { restoreTrack, switchedTracks } from './edits.ts';
import { toast } from './session.ts';

/** Edits that switch tracks on purpose. */
const ON_PURPOSE = ['Play Editable', 'Keep the original sound', 'Transpose song'];

export function watchExact(): () => void {
  let shown: { before: Project; dismiss(): void } | null = null;
  return useStudio.subscribe((s, old) => {
    if (s.project === old.project) return;
    const step = s.past.at(-1);
    // Restoring an old track would overwrite subsequent edits, including someone else's.
    if (shown && step?.project !== shown.before) { shown.dismiss(); shown = null; }
    if (s.project.id !== old.project.id) return;
    if (step?.project !== old.project || ON_PURPOSE.includes(step.label)) return;
    const tracks = switchedTracks(old.project, s.project);
    if (tracks.length) shown = { before: old.project, dismiss: tell(old.project, tracks.map((t) => t.id), s.project.bpm !== old.project.bpm) };
  });
}

function tell(before: Project, ids: string[], tempo: boolean): () => void {
  const { edit } = useStudio.getState();
  const name = findTrack(before, ids[0]!)!.name;
  const who = ids.length === 1 ? `${name} now plays` : `${ids.length} tracks now play`;
  const undo = () => {
    if (useStudio.getState().past.at(-1)?.project === before) undoLast();
  };
  // At another tempo the original sound no longer fits the song, so then the only way back is Undo.
  const keep = { label: 'Keep the original sound', run: () => {
    if (useStudio.getState().past.at(-1)?.project === before) edit('Keep the original sound', (p) => ids.reduce((x, id) => restoreTrack(x, before, id, 'clips'), p));
  } };
  return toast({
    text: `${who} your clips with OpenLabanda's effects${tempo ? ', because the original sound only fits the old tempo' : ''}.`,
    actions: [{ label: 'Undo', run: undo }, ...(tempo ? [] : [keep])],
  });
}

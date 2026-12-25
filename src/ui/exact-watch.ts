/** Says so when an edit makes a track leave Exact or unfreezes it, and offers the ways back. */
import type { Project } from '../model/types.ts';
import { findTrack, isFrozen } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { undo as undoLast } from './actions.ts';
import { restoreTrack, switchedTracks } from './edits.ts';
import { toast } from './session.ts';

/** Edits that make tracks leave the original app's render on purpose. */
const ON_PURPOSE = ['Play Editable', 'Keep the original sound', 'Transpose song'];

export function watchExact(): () => void {
  let shown: { before: Project; dismiss(): void } | null = null;
  return useStudio.subscribe((s, old) => {
    if (s.project === old.project) return;
    const step = s.past.at(-1);
    // Restoring an old track would overwrite subsequent edits, including someone else's.
    if (shown && step?.project !== shown.before) { shown.dismiss(); shown = null; }
    if (s.project.id !== old.project.id) return;
    if (step?.project !== old.project || step.label === 'Unfreeze track') return;
    const tracks = switchedTracks(old.project, s.project);
    const frozen = tracks.filter(isFrozen);
    const exact = ON_PURPOSE.includes(step.label) ? [] : tracks.filter((t) => !isFrozen(t));
    const dismiss = [
      ...(frozen.length ? [tellThawed(old.project, frozen.map((t) => t.name))] : []),
      ...(exact.length ? [tell(old.project, exact.map((t) => t.id), s.project.bpm !== old.project.bpm)] : []),
    ];
    if (dismiss.length) shown = { before: old.project, dismiss: () => dismiss.forEach((off) => off()) };
  });
}

const undoTo = (before: Project) => ({ label: 'Undo', run: () => {
  if (useStudio.getState().past.at(-1)?.project === before) undoLast();
} });

const tellThawed = (before: Project, names: string[]): () => void => toast({
  text: names.length === 1 ? `${names[0]} was unfrozen, because you changed it.` : `${names.length} tracks were unfrozen, because you changed them.`,
  actions: [undoTo(before)],
});

function tell(before: Project, ids: string[], tempo: boolean): () => void {
  const { edit } = useStudio.getState();
  const name = findTrack(before, ids[0]!)!.name;
  const who = ids.length === 1 ? `${name} now plays` : `${ids.length} tracks now play`;
  // At another tempo the original sound no longer fits the song, so then the only way back is Undo.
  const keep = { label: 'Keep the original sound', run: () => {
    if (useStudio.getState().past.at(-1)?.project === before) edit('Keep the original sound', (p) => ids.reduce((x, id) => restoreTrack(x, before, id, 'clips'), p));
  } };
  return toast({
    text: `${who} your clips with OpenLabanda's effects${tempo ? ', because the original sound only fits the old tempo' : ''}.`,
    actions: [undoTo(before), ...(tempo ? [] : [keep])],
  });
}

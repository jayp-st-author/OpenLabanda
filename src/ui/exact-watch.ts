/** Says so when an edit brings our effects into an Exact track or unfreezes it, and offers the ways back. */
import type { Project } from '../model/types.ts';
import { isWhole, playsOurs } from '../engine/kept.ts';
import { findTrack, isFrozen, playsClips, setPlayback } from '../model/ops.ts';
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
      ...tellMixed(old.project, s.project),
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

/** Only the first time, because after that it is no news. */
function tellMixed(before: Project, after: Project): (() => void)[] {
  const tracks = after.tracks.filter((t) => {
    const was = t.playback === 'exact' && !isFrozen(t) && findTrack(before, t.id);
    return was && was !== t && was.playback === 'exact' && !playsOurs(was) && playsOurs(t);
  });
  if (!tracks.length) return [];
  if (tracks.every(playsClips)) {
    const one = tracks.length === 1;
    return [toast({
      text: `With no effects on, ${one ? `${tracks[0]!.name} plays its` : `${tracks.length} tracks play their`} own clips. BandLab's sound comes back when you turn them on again.`, actions: [undoTo(before)],
    })];
  }
  const [where, all] = tracks.length === 1 ? [tracks[0]!.name, 'the whole track'] : [`${tracks.length} tracks`, 'the whole tracks'];
  return [toast({
    text: tracks.every((t) => t.kind !== 'audio') ? `BandLab's recording of ${where} doesn't have all of these notes, so OpenLabanda.Studio's instrument plays them. The rest keeps BandLab's sound.`
      : `What you changed on ${where} plays with OpenLabanda.Studio's effects. The rest keeps BandLab's sound.`,
    actions: [undoTo(before), { label: `Use them on ${all}`, run: () => useStudio.getState().edit('Play Editable', (p) => tracks.reduce((x, t) => setPlayback(x, t.id, 'editable'), p)) }],
  })];
}

function tell(before: Project, ids: string[], tempo: boolean): () => void {
  const { edit } = useStudio.getState();
  const name = findTrack(before, ids[0]!)!.name;
  const who = ids.length === 1 ? `${name} now plays` : `${ids.length} tracks now play`;
  // At another tempo the original sound no longer fits the song, and it knows nothing of edited clips. Then the only way back is Undo.
  const keep = { label: 'Keep the original sound', run: () => {
    if (useStudio.getState().past.at(-1)?.project === before) edit('Keep the original sound', (p) => ids.reduce((x, id) => restoreTrack(x, before, id, 'clips'), p));
  } };
  return toast({
    text: `${who} your clips with OpenLabanda.Studio's effects${tempo ? ', because the original sound only fits the old tempo' : ''}.`,
    actions: [undoTo(before), ...(tempo || !ids.every((id) => isWhole(findTrack(before, id)!)) ? [] : [keep])],
  });
}

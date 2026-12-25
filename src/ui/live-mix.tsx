/**
 * An imported song plays BandLab's finished mix until its sound changes. From then on our mixer plays the tracks,
 * with what that mix has besides them (see src/engine/rest.ts). This says which one you hear.
 */
import type { Id, Project } from '../model/types.ts';
import { restFits } from '../engine/rest.ts';
import { usableMix } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { Pop } from './dock/shared.tsx';
import { isLearning, useRestFailed } from './rest-watch.ts';
import { toast, useTransportState } from './session.ts';

export type HeardMix = 'bandlab' | 'live' | null;

/** Working this out reads the whole song, and several places ask about the same one. */
const known = new WeakMap<Project, HeardMix>();
/** The mix this version of the song calls for. Null for songs that have no finished mix. */
export function heardMix(p: Project): HeardMix {
  if (!p.exactMix) return null;
  if (!known.has(p)) known.set(p, usableMix(p) ? 'bandlab' : 'live');
  return known.get(p)!;
}

/** `playedOver`: the player has switched to the live mix by itself, though the song hasn't changed. */
export function about(mix: HeardMix, playedOver: boolean): string {
  if (mix === 'bandlab' && playedOver) return 'BandLab\'s mix can\'t contain the notes you play yourself, so you hear OpenLabanda.Studio\'s live mix for now. BandLab\'s mix comes back when you stop.';
  const { project } = useStudio.getState();
  const kept = restFits(project);
  const learning = isLearning(project);
  if (mix === 'bandlab') {
    return `You hear BandLab's own finished mix. ${kept ? 'You can change anything: what a change doesn\'t touch keeps this sound.'
      : learning ? 'OpenLabanda.Studio is still learning how to keep it after a change. If you change the sound before that is done, you hear our live mix for a moment, and then BandLab\'s sound comes back for everything you didn\'t change.'
        : 'When you change how the song sounds, OpenLabanda.Studio\'s live mix takes over.'}`;
  }
  const changed = kept
    ? 'The song has changed. OpenLabanda.Studio plays what your changes touch, and everything else keeps BandLab\'s sound.'
    : learning ? 'The song has changed, so for a moment you hear OpenLabanda.Studio\'s live mix. As soon as it has learned BandLab\'s sound, everything you didn\'t change has that again.'
      : 'The song has changed, so you hear OpenLabanda.Studio\'s live mix.';
  // A song that was closed in between has nothing left to undo.
  return useStudio.getState().past.some((step) => heardMix(step.project) === 'bandlab')
    ? `${changed} Undo your changes to go back to BandLab's mix.`
    : `${changed} You can still listen to BandLab's mix in the import report, in the song menu.`;
}

export function MixIndicator() {
  const mix = useStudio((s) => heardMix(s.project));
  const kept = useStudio((s) => restFits(s.project));
  // While the finished mix is still being read, the player doesn't have it yet.
  const playedOver = useTransportState((s) => !s.loading && !s.heardMix && !s.holding);
  return mix && (
    <div className="bar-mix">
      <Pop label={mix === 'bandlab' && !playedOver ? 'BandLab\'s mix' : kept ? 'Changed mix' : 'Live mix'} title="Which mix you hear">{() => <p className="bar-mix-about">{about(mix, playedOver)}</p>}</Pop>
    </div>
  );
}

/** Says so the first time a song leaves BandLab's mix and nothing keeps its sound; after that the indicator is enough. */
export function watchMix(): () => void {
  const told = new Set<Id>();
  /** The song that has just left BandLab's mix, until it is known whether its sound stays. */
  let left: Id | null = null;
  const tell = () => {
    const { project } = useStudio.getState();
    if (left !== project.id || isLearning(project)) return;
    left = null;
    if (restFits(project)) return;
    told.add(project.id);
    toast({ text: 'You now hear OpenLabanda.Studio\'s live mix instead of BandLab\'s finished one. Undo brings BandLab\'s back.' });
  };
  const offs = [
    useStudio.subscribe((s, old) => {
      if (s.project === old.project) return;
      const { id } = s.project;
      if (id !== old.project.id || heardMix(s.project) !== 'live') left = null;
      // Without a past, the song was opened, not edited.
      else if (heardMix(old.project) === 'bandlab' && s.past.length && !told.has(id)) left = id;
      tell();
    }),
    useRestFailed.subscribe(tell),
  ];
  return () => offs.forEach((off) => off());
}

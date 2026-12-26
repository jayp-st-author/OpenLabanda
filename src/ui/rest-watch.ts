/**
 * Right after an import, and again when our mixer has changed since, measures what BandLab's mix has besides our tracks (see src/engine/rest.ts), so the
 * first edit changes nothing but what was edited. It goes on in the background: until something is edited,
 * BandLab's own mix plays anyway.
 */
import { create } from 'zustand';
import type { ExactMix, Id, MixRest, Project } from '../model/types.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { isNoMemory } from '../engine/memory.ts';
import { isCurrent } from '../engine/rest.ts';
import { isFrozen, thaw, usableMix } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { audio, useTransportState } from './session.ts';
import { useApp } from './song.ts';
import { keepFile, soundFile } from './sounds.ts';

let working: { song: Id; done: Promise<void>; control: AbortController } | null = null;
/** Songs that couldn't be measured. Another try waits until the page is opened again. */
export const useRestFailed = create<Record<Id, true>>(() => ({}));

/** How much of the open song has been measured, in whole percent. */
export const useRestProgress = create<{ percent: number }>(() => ({ percent: 0 }));
/** Whether the song will have BandLab's sound for its changes soon, but hasn't yet. */
export const isLearning = (p: Project): boolean => (
  !!p.exactMix && isDue(p.exactMix) && !useRestFailed.getState()[p.id] && !!(p.exactMix.untouched || usableMix(p))
);
const isDue = ({ rest }: ExactMix): boolean => rest === undefined || (!!rest && !isCurrent(rest));

/** Resolves when the song has all of BandLab's sound that it can get. */
export const restMeasured = (): Promise<void> => working?.done ?? Promise.resolve();

const attach = (signature: string, untouched: Project, rest: MixRest | null) => (p: Project): Project => {
  if (p.exactMix?.signature !== signature || !isDue(p.exactMix)) return p;
  const { [p.exactMix.rest?.assetId ?? '']: _old, ...assets } = p.assets;
  return {
    ...p, exactMix: { ...p.exactMix, untouched, rest },
    assets: rest ? { ...assets, [rest.assetId]: { id: rest.assetId, name: 'What BandLab\'s mix adds', kind: 'audio', ext: 'wav' } } : assets,
  };
};

/** `loaded` has the sounds of the song as it is now. Returns what adds the rest to a song, and the file with its sound. */
async function restOf(project: Project, loaded: AudioStore, signal: AbortSignal, onProgress: (fraction: number) => void) {
  const { assetId, signature } = project.exactMix!;
  const { exactMix: _, cover: __, fadeOut: ___, ...plain } = project;
  const untouched = project.exactMix!.untouched ?? thaw(plain);
  let song = project;
  // Before anything else, because the next edit may let go of sounds.
  let sounds = loaded.hold();
  if (!usableMix(project) || project.tracks.some(isFrozen)) {
    // Edited and closed before this was done, or frozen: go back to the song as it was, which needs its own sounds.
    song = { ...untouched, exactMix: project.exactMix };
    const own = new AudioStore(soundFile);
    await own.loadProject(song);
    sounds = own;
  }
  const mix = await loaded.load(assetId);
  const { measureRest } = await import('../import/rest.ts');
  const result = await measureRest(song, sounds, mix, { signal, onProgress });
  signal.throwIfAborted();
  return { add: attach(signature, untouched, result?.rest ?? null), result };
}

/** A song that isn't open, with the rest that opening it would measure. `sounds` gets the file; nothing is saved. */
export async function withRest(project: Project, sounds: AudioStore, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Project> {
  if (usableMix(project) || !isLearning(project)) return project;
  try {
    const { add, result } = await restOf(project, sounds, signal, onProgress);
    if (result) sounds.put(result.rest.assetId, result.file);
    return add(project);
  } catch (e) {
    signal.throwIfAborted();
    if (isNoMemory(e)) throw e;
    // As in the open song, which then plays without it. `mixClosed` tells.
    console.error(e);
    return project;
  }
}

async function measure(project: Project, signal: AbortSignal): Promise<void> {
  useRestProgress.setState({ percent: 0 });
  const onProgress = (fraction: number) => {
    const percent = Math.floor(fraction * 100);
    if (percent !== useRestProgress.getState().percent) useRestProgress.setState({ percent });
  };
  try {
    const { add, result } = await restOf(project, audio, signal, onProgress);
    if (result) keepFile(result.rest.assetId, result.file);
    // Into every undo step as well, and not as something to undo.
    useStudio.getState().receive(add);
  } catch (e) {
    if (signal.aborted) return;
    console.error(e);
    useRestFailed.setState({ [project.id]: true });
  }
}

export function watchRest(): () => void {
  const look = () => {
    const { project } = useStudio.getState();
    if (working && working.song !== project.id) {
      working.control.abort();
      working = null;
      useRestProgress.setState({ percent: 0 });
    }
    if (working || !isLearning(project)) return;
    // The finished mix may come and go while the two mixes are compared, and is loaded here when it is needed.
    const missing = audio.needed({ ...project, exactMix: null }).some((id) => !audio.has(id));
    if (useApp.getState().screen !== 'studio' || useTransportState.getState().loading || missing) return;
    const control = new AbortController();
    const mine = working = { song: project.id, control, done: Promise.resolve() };
    mine.done = measure(project, control.signal).finally(() => { if (working === mine) { working = null; look(); } });
  };
  look();
  const offs = [
    useTransportState.subscribe((s, old) => { if (s.loading !== old.loading) look(); }),
    useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) look(); }),
  ];
  return () => { offs.forEach((off) => off()); working?.control.abort(); working = null; };
}

/**
 * Right after an import, measures what BandLab's mix has besides our tracks (see src/engine/rest.ts), so the
 * first edit changes nothing but what was edited. It goes on in the background: until something is edited,
 * BandLab's own mix plays anyway.
 */
import { create } from 'zustand';
import type { Id, MixRest, Project } from '../model/types.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { usableMix } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { audio, db, useTransportState } from './session.ts';
import { isLoading, useApp } from './song.ts';
import { keepFile } from './sounds.ts';

let working: { song: Id; done: Promise<void>; control: AbortController } | null = null;
/** Songs that couldn't be measured. Another try waits until the page is opened again. */
export const useRestFailed = create<Record<Id, true>>(() => ({}));

/** Resolves when the song has all of BandLab's sound that it can get. */
export const restMeasured = (): Promise<void> => working?.done ?? Promise.resolve();

function attach(signature: string, rest: MixRest | null): void {
  const add = (p: Project): Project => {
    if (p.exactMix?.signature !== signature || p.exactMix.rest !== undefined) return p;
    const { untouched: _, ...exactMix } = p.exactMix;
    return {
      ...p, exactMix: { ...exactMix, rest },
      assets: rest ? { ...p.assets, [rest.assetId]: { id: rest.assetId, name: 'What BandLab\'s mix adds', kind: 'audio', ext: 'wav' } } : p.assets,
    };
  };
  // Into every undo step as well, and not as something to undo.
  useStudio.getState().receive(add);
}

async function measure(project: Project, signal: AbortSignal): Promise<void> {
  const { assetId, signature, untouched } = project.exactMix!;
  try {
    let song = project;
    // Before anything else, because the next edit may let go of sounds.
    let sounds = audio.hold();
    if (!usableMix(project)) {
      // Edited and closed before this was done: go back to the song as it was, which needs its own sounds.
      song = { ...untouched!, exactMix: project.exactMix };
      const own = new AudioStore((id) => db.asset(id));
      await own.loadProject(song);
      sounds = own;
    }
    const mix = await audio.load(assetId);
    const { measureRest } = await import('../import/rest.ts');
    const result = await measureRest(song, sounds, mix, { signal });
    signal.throwIfAborted();
    if (result) keepFile(result.rest.assetId, result.file);
    attach(signature, result?.rest ?? null);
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
    }
    if (working || !project.exactMix || project.exactMix.rest !== undefined || useRestFailed.getState()[project.id]) return;
    if (useApp.getState().screen !== 'studio' || isLoading() || !(project.exactMix.untouched || usableMix(project))) return;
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

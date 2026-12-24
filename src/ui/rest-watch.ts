/**
 * Right after an import, measures what BandLab's mix has besides our tracks (see src/engine/rest.ts), so the
 * first edit changes nothing but what was edited. It goes on in the background: until something is edited,
 * BandLab's own mix plays anyway.
 */
import type { Id, MixRest, Project } from '../model/types.ts';
import { usableMix } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { audio, useTransportState } from './session.ts';
import { isLoading, useApp } from './song.ts';
import { keepFile } from './sounds.ts';

let working: Promise<void> | null = null;
/** Songs that couldn't be measured. Another try waits until the page is opened again. */
const failed = new Set<Id>();

/** Resolves when the song has all of BandLab's sound that it can get. */
export const restMeasured = (): Promise<void> => working ?? Promise.resolve();

function attach(signature: string, rest: MixRest | null): void {
  const add = (p: Project): Project => (p.exactMix?.signature === signature && p.exactMix.rest === undefined ? {
    ...p, exactMix: { ...p.exactMix, rest },
    assets: rest ? { ...p.assets, [rest.assetId]: { id: rest.assetId, name: 'What BandLab\'s mix adds', kind: 'audio', ext: 'wav' } } : p.assets,
  } : p);
  // Into every undo step as well, and not as something to undo.
  useStudio.getState().receive(add);
}

async function measure(project: Project): Promise<void> {
  const { assetId, signature } = project.exactMix!;
  try {
    const mix = await audio.load(assetId);
    const { measureRest } = await import('../import/rest.ts');
    const result = await measureRest(project, audio.hold(), mix);
    if (useStudio.getState().project.id !== project.id) return;
    if (result) keepFile(result.rest.assetId, result.file);
    attach(signature, result?.rest ?? null);
  } catch (e) {
    console.error(e);
    failed.add(project.id);
  }
}

export function watchRest(): () => void {
  const look = () => {
    const { project } = useStudio.getState();
    if (working || project.exactMix?.rest !== undefined || !project.exactMix || failed.has(project.id)) return;
    if (useApp.getState().screen !== 'studio' || isLoading() || !usableMix(project)) return;
    working = measure(project).finally(() => { working = null; look(); });
  };
  look();
  return useTransportState.subscribe((s, old) => { if (s.loading !== old.loading) look(); });
}

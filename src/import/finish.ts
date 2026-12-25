/**
 * The last step of an import: line the song up with the original app's finished mix, so that mix can
 * play for as long as nothing is changed, and learn its mastering for when something is.
 */
import type { ImportNote, Project } from '../model/types.ts';
import { newMastering, soundSignature } from '../model/ops.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { compareMixes } from '../engine/compare.ts';
import { learnMastering } from '../engine/mastering.ts';
import { renderProject, type RenderOptions } from '../engine/offline.ts';
import { withSums } from './lanes.ts';
import type { ImportResult, OnProgress } from './types.ts';

/** Below this the two mixes are too different to measure timing or mastering from. */
const SAME_SONG = 0.5;

/** Our mix of an imported song before mastering, for `measureRest`, which needs it next and takes it out. */
export const dryMixes = new WeakMap<Project, AudioBuffer>();

export async function finishImport({ project, assets, audio = new AudioStore(async (id) => assets.get(id)) }: ImportResult, onProgress: OnProgress = () => {}, deps?: RenderOptions['deps']): Promise<Project> {
  const id = project.origin?.mixdownAssetId;
  if (!id) return project;
  onProgress(0, 'Lining the tracks up with BandLab\'s mix');
  // With the mix as part of the song, it is still there when the song opens.
  await audio.loadProject({ ...project, exactMix: { assetId: id, delay: 0, signature: '', masterVolume: 1 } }).catch(() => {});
  const mix = audio.get(id);
  if (!mix) return note(project, { level: 'missing', trackId: null, text: 'BandLab\'s finished mix can\'t be read, so you hear our mix of the tracks.' });

  let delay = 0;
  let next = project;
  let dry: AudioBuffer | null = null;
  const wanted = project.mastering ? !project.mastering.bypass : !project.origin!.revisionId;
  try {
    const ours = dry = await renderProject(project, audio, {
      // To the end of the mix, because effects ring on after the last clip.
      includeMaster: false, start: 0, end: mix.duration, tail: 0, deps, onProgress: (f) => onProgress(f * 0.9, 'Lining the tracks up with BandLab\'s mix'),
    });
    const old = project.mastering;
    const { name, intensity } = old?.learned ?? { name: 'BandLab', intensity: 0.5 };
    const learned = await withSums(mix.sampleRate, async (sums) => {
      const { correlation, offsetSeconds } = await compareMixes(ours, mix, undefined, { loudness: false, sums: sums.offsets });
      if (correlation <= SAME_SONG) return null;
      delay = Math.max(0, -offsetSeconds);
      if (!wanted) return null;
      onProgress(0.9, 'Learning BandLab\'s mastering');
      return learnMastering(ours, mix, { delay, level: project.masterVolume || 1, name, intensity, sums: sums.learn });
    });
    if (wanted) {
      next = {
        ...project,
        mastering: learned ? { ...newMastering('learned', intensity), learned } : { ...(old ?? newMastering('balanced')), learned: null },
      };
      if (!learned) {
        next = note(next, {
          level: 'approximate', trackId: null,
          text: `The tracks differ too much from BandLab's mix to learn its mastering "${name}" from. When you change the song, our Balanced mastering takes over.`,
        });
      }
    }
  } catch (cause) {
    console.error(cause);
    next = note(next, { level: 'info', trackId: null, text: 'The song could not be compared with BandLab\'s mix. You hear that mix until you change something.' });
  }
  onProgress(1, 'Done');
  if (dry) dryMixes.set(next, dry);
  // Last, because everything that can be heard counts.
  return { ...next, exactMix: { assetId: id, delay, signature: soundSignature(next), masterVolume: next.masterVolume, untouched: next } };
}

const note = (p: Project, n: ImportNote): Project => ({ ...p, origin: { ...p.origin!, notes: [...p.origin!.notes, n] } });

/** Our own mix of an imported song before mastering. */
import { lane, type Project, type Track } from '../model/types.ts';
import { isAudible, isOn } from '../model/ops.ts';
import { createGraph, type GraphDeps, heardBuses, isPlain } from '../engine/graph.ts';
import { renderProject } from '../engine/offline.ts';
import { isWhole } from '../engine/kept.ts';
import type { AudioSource } from '../engine/regions.ts';
import type { Sums } from './lanes.ts';
import { free, soundsIn } from './rest-parts.ts';

/**
 * Without effects that are all switched off: sound passes them bit for bit, but a track that has any would get a render of its
 * own. Not when it has a wet/dry mix, because adding the two up again may round differently.
 */
export const withoutOff = (t: Track): Track => (
  t.effects.length && !isWhole(t) && !t.effects.some(isOn) && t.fxMix === 1 && !t.automation[lane.fxMix]?.length ? { ...t, effects: [] } : t
);

/** Most frames in a part, about six seconds. */
const PART = 1 << 18;
/** Bytes of sound a worker is given at once: 128 MB for eight of them, 48 for the four of a phone, which closes pages that take too much. */
const given = () => (navigator.maxTouchPoints > 0 ? 12 : 16) * 2 ** 20;

/**
 * `length` frames from the start of the song. Tracks that are nothing but recorded sound, which is what most imported songs
 * have, are added up in workers, with the same samples as a render.
 */
export async function dryMix(
  project: Project, audio: AudioSource, { length, sampleRate, add, deps, onProgress = () => {} }: {
    length: number; sampleRate: number; add: Sums['add']; deps?: GraphDeps; onProgress?: (fraction: number) => void;
  },
): Promise<AudioBuffer> {
  project = { ...project, tracks: project.tracks.map(withoutOff) };
  const heard = project.tracks.filter((t) => isAudible(project, t));
  if (typeof Worker === 'undefined' || !heard.length || !heard.every(isPlain) || heardBuses(project, heard).length) {
    // To the end of the mix, because effects ring on after the last clip. What comes after it has nothing to be compared
    // with, and one clip far behind the song would take gigabytes.
    return renderProject(project, audio, { includeMaster: false, start: 0, end: length / sampleRate, tail: 0, sampleRate, deps, onProgress });
  }
  // Never plays; it is here for what it knows about the tracks.
  const graph = await createGraph(new OfflineAudioContext(2, 128, sampleRate), { ...project, exactMix: null }, audio, { deps, includeMaster: false, render: true });
  try {
    // Every track goes along as a copy, so many tracks go in shorter parts. Stereo frames take 4 bytes as whole numbers, else 8.
    const bytes = heard.reduce((sum, t) => {
      const clip = isWhole(t) ? audio.clip?.(t.exact!.assetId) : undefined;
      return sum + (clip?.values && clip.sampleRate === sampleRate ? 4 : 8);
    }, 0);
    const size = Math.min(PART, Math.max(1, Math.floor(given() / (bytes * 128))) * 128);
    const parts = Math.ceil(length / size);
    const sounds = await add(parts, (part) => {
      const [from, to] = [part * size, Math.min(length, (part + 1) * size)];
      onProgress(part / parts);
      return [graph.voices(from, to, null, true), from, to - from, sampleRate, graph.values?.slice()];
    });
    if (graph.starved.size) throw new Error('Some audio of the song isn\'t loaded.');
    const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
    sounds.forEach((sound, part) => sound?.forEach((data, c) => out.copyToChannel(data, c, part * size)));
    // As much as the mix itself.
    free(soundsIn(sounds));
    return out;
  } finally {
    graph.dispose();
  }
}

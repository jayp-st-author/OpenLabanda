import type { Project, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import type { AudioSource } from '../engine/regions.ts';
import { projectEnd, renderProject, type RenderOptions } from '../engine/offline.ts';
import { writeZip, type ZipEntry } from '../storage/zip.ts';
import { encodeWav, type WavBits } from './wav.ts';

export interface StemOptions extends Pick<RenderOptions, 'deps' | 'sampleRate' | 'tail' | 'onProgress'> {
  bits?: WavBits;
  /**
   * `post` has volume, pan and the track's share of the buses, so the stems add up to the mix before
   * mastering and the master volume. `pre` has none of them, for mixing from scratch.
   */
  fader?: 'pre' | 'post';
}

/** The track as it sounds before its fader, by itself. */
function beforeFader(t: Track): Track {
  const mixing = (key: string) => key === lane.volume || key === lane.pan || key.startsWith(lane.send(''));
  return {
    ...t, volume: 1, pan: 0, sends: [],
    automation: Object.fromEntries(Object.entries(t.automation).filter(([key]) => !mixing(key))),
  };
}

/** One WAV per track in a ZIP, all starting at zero and equally long. Muted tracks are included. */
export async function exportStems(project: Project, audio: AudioSource, options: StemOptions = {}): Promise<Blob> {
  const { bits = 24, fader = 'post', tail = 2, onProgress = () => {}, ...render } = options;
  const tracks = project.tracks
    .filter((t) => t.regions.length || t.exact)
    .map((t) => ({ ...(fader === 'pre' ? beforeFader(t) : t), muted: false, solo: false }));
  if (!tracks.length) throw new Error('There are no tracks with sound to export yet.');
  const song = { ...project, tracks };
  const end = projectEnd(song);
  const digits = String(tracks.length).length;
  const files: ZipEntry[] = [];
  for (const [i, t] of tracks.entries()) {
    const stem = await renderProject(song, audio, {
      ...render, end, tail, onlyTracks: [t.id], includeMaster: false,
      onProgress: (f) => onProgress((i + f) / tracks.length),
    });
    const name = t.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Track';
    files.push({ name: `${String(i + 1).padStart(Math.max(2, digits), '0')} ${name}.wav`, data: encodeWav(stem, bits) });
  }
  return writeZip(files);
}

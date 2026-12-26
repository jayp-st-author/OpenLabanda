import type { Id, Project } from '../model/types.ts';
import { beforeFader } from '../model/ops.ts';
import type { AudioSource } from '../engine/regions.ts';
import { letGo } from '../engine/memory.ts';
import { projectEnd, renderProject, type RenderOptions } from '../engine/offline.ts';
import { writeZip, type ZipEntry } from '../storage/zip.ts';
import { levelFor, peakOf, scale } from './level.ts';
import type { M4aBitrate } from './m4a.ts';
import { encodeMp3, type Mp3Bitrate } from './mp3.ts';
import { encodeLongWav, type WavBits } from './wav.ts';

export type StemFormat = 'wav' | 'mp3' | 'm4a';
export interface StemOptions extends Pick<RenderOptions, 'deps' | 'sampleRate' | 'tail' | 'onProgress' | 'signal'> {
  bits?: WavBits;
  kbps?: Mp3Bitrate;
  m4aKbps?: M4aBitrate;
  format?: StemFormat;
  trackIds?: Id[];
  /**
   * `post` has volume, pan and the track's share of the buses, so the stems add up to the mix before
   * mastering and the master volume. `pre` has none of them, for mixing from scratch.
   */
  fader?: 'pre' | 'post';
}

export interface StemExport { blob: Blob; ext: StemFormat | 'zip'; /** Name of the one track, when there is only one. */ name?: string; /** How many times quieter than in the song all of them are, so that nothing is cut off; 1 when they aren't. */ lowered: number }

/**
 * One file per chosen track, all starting at zero and equally long. Muted tracks are included. Where a file couldn't
 * hold the peaks of its track, all of them get quieter by the same amount, so they still add up.
 */
export async function exportStems(project: Project, audio: AudioSource, options: StemOptions = {}): Promise<StemExport> {
  const { bits = 24, kbps = 320, m4aKbps = 128, format = 'wav', fader = 'post', tail = 2, onProgress = () => {}, trackIds, ...render } = options;
  const tracks = project.tracks
    .filter((t) => (t.regions.length || t.exact) && (!trackIds || trackIds.includes(t.id)))
    .map((t) => (fader === 'pre' ? beforeFader(t) : { ...t, muted: false, solo: false }));
  if (!tracks.length) throw new Error(trackIds ? 'Choose at least one track with sound to export.' : 'There are no tracks with sound to export yet.');
  const song = { ...project, tracks };
  const end = projectEnd(song);
  const digits = String(tracks.length).length;
  const files: ZipEntry[] = [];
  const share = format === 'wav' ? 1 : 0.7;
  /** Of all files, and of each as it was made. */
  let level = 1;
  const made: number[] = [];
  let [done, told] = [0, 0];
  const tell = (left: number, f: number) => onProgress(told = Math.max(told, (done + f) / (done + left)));
  const make = async (i: number, left: number) => {
    const t = tracks[i]!;
    const stem = await renderProject(song, audio, {
      ...render, end, tail, onlyTracks: [t.id], includeMaster: false,
      onProgress: (f) => tell(left, f * share),
    });
    const name = t.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Track';
    try {
      // The second time the level is settled, or they wouldn't add up.
      if (made[i] === undefined) level = Math.min(level, levelFor(await peakOf(stem), format === 'wav', bits));
      made[i] = level;
      await scale(stem, level);
      const progress = (f: number) => tell(left, share + f * (1 - share));
      const data = format === 'mp3' ? await encodeMp3(stem, kbps, progress, options.signal)
        : format === 'm4a' ? await (await import('./m4a.ts')).encodeM4a(stem, m4aKbps, progress, options.signal)
          : await encodeLongWav(stem, bits, { signal: options.signal });
      const number = tracks.length > 1 ? `${String(i + 1).padStart(Math.max(2, digits), '0')} ` : '';
      files[i] = { name: `${number}${name}.${format}`, data };
      done++;
    } finally {
      letGo(stem);
    }
  };
  for (const i of tracks.keys()) await make(i, tracks.length - i);
  // One after them was louder. Made again, because keeping every track until the last is done would fill the memory.
  const again = [...tracks.keys()].filter((i) => made[i] !== level);
  for (const [n, i] of again.entries()) await make(i, again.length - n);
  const lowered = 1 / level;
  if (files.length === 1) return { blob: files[0]!.data as Blob, ext: format, name: tracks[0]!.name, lowered };
  return { blob: await writeZip(files), ext: 'zip', lowered };
}

/** Making files out of the song. */
import type { Project } from '../model/types.ts';
import { usableMix, withOriginals } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { inWords, isNoMemory, letGo } from '../engine/memory.ts';
import { renderProject } from '../engine/offline.ts';
import { restFits } from '../engine/rest.ts';
import { exportMidi } from '../export/midi.ts';
import type { M4aBitrate } from '../export/m4a.ts';
import { encodeMp3, type Mp3Bitrate } from '../export/mp3.ts';
import { exportStems } from '../export/stems.ts';
import type { StemFormat } from '../export/stems.ts';
import type { Look } from '../export/video.ts';
import { encodeWav, type WavBits } from '../export/wav.ts';
import { formatDb } from './format.ts';
import { learnMatches, matchesMeasured, needsMatches } from './match-watch.ts';
import { isLearning, restMeasured, withRest } from './rest-watch.ts';
import { audio, db, syncPlayer } from './session.ts';

export type Kind = 'wav' | 'mp3' | 'm4a' | 'video' | 'stems' | 'midi';
export interface ExportOptions {
  kind: Kind;
  bits: WavBits;
  kbps: Mp3Bitrate;
  m4aKbps?: M4aBitrate;
  range: 'song' | 'loop' | 'start';
  normalise: boolean;
  /** Stems with volume, pan and sends, or as they are before the fader. */
  fader: 'post' | 'pre';
  trackIds?: string[];
  trackFormat?: StemFormat;
  /** Of a video. */
  shape?: Look['shape'];
}
export interface Exported { blob: Blob; ext: string; name?: string; /** How long an MP3, M4A or video plays. */ seconds?: number; /** How many times quieter than the song it is, so that nothing is cut off; 1 when it isn't. */ lowered?: number; /** Whether an imported song has our live mix in it, and nothing keeps BandLab's sound. */ live?: boolean }

/** How a whole mix is written to a file. */
type MixFormat = Pick<ExportOptions, 'bits' | 'kbps' | 'm4aKbps'> & { kind: 'wav' | 'mp3' | 'm4a' | 'video'; normalise?: boolean; look?: Look };
const NO_ROOM = 'There isn\'t enough free memory to export this, so no file was made. Your song is safe.';

/** Seconds of a video of the song's beginning. */
export const START = 30;

class Cancelled extends Error {}
export const wasCancelled = (e: unknown): boolean => e instanceof Cancelled;

/** Loudest a normalised or compressed mix gets: 1 dB of room, so encoding doesn't clip it. */
const CEILING = 10 ** (-1 / 20);

export function peakOf(buffer: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData'>): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  return peak;
}

/** Make all of a mix louder or quieter. */
function scale(buffer: AudioBuffer, level: number): void {
  if (level === 1) return;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i]! *= level;
  }
}

/** A rendered mix as a file. It gets quieter as a whole where the file couldn't hold its peaks. */
async function mixFile(buffer: AudioBuffer, { kind, bits, kbps, m4aKbps = 128, normalise = false, look }: MixFormat, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Exported> {
  const peak = peakOf(buffer);
  // Only 32-bit WAV can hold more than full level. Everything else gets quieter as a whole instead of losing its peaks.
  const most = kind !== 'wav' ? CEILING : bits === 32 ? Infinity : 1;
  const level = normalise && peak > 0 ? CEILING / peak : peak > Math.max(1, most) ? most / peak : 1;
  scale(buffer, level);
  const lowered = normalise ? 1 : 1 / level;
  if (kind === 'mp3') return { blob: await encodeMp3(buffer, kbps, onProgress, signal), ext: 'mp3', lowered, seconds: buffer.duration };
  if (kind === 'm4a') return { blob: await (await import('../export/m4a.ts')).encodeM4a(buffer, m4aKbps, onProgress, signal), ext: 'm4a', lowered, seconds: buffer.duration };
  if (kind === 'video') return { blob: await (await import('../export/video.ts')).encodeVideo(buffer, look!, onProgress, signal), ext: 'mp4', lowered, seconds: buffer.duration };
  return { blob: encodeWav(buffer, bits, { dither: bits === 16 }), ext: 'wav', lowered };
}

/** What Export offers first: BandLab's finished mix as it is, and ours at 24 bits. */
export const bestQuality = (p: Project) => ({ bits: usableMix(p) ? 32 : 24, kbps: 320 }) as const;
export const exportedText = (lowered = 1, live = false): string => (
  (lowered > 1.0005 ? `Exported, ${formatDb(lowered)} quieter than here so that no loud moment is cut off.` : 'Exported.')
  + (live ? ' The file has OpenLabanda.Studio\'s live mix, not BandLab\'s sound.' : '')
);

/** Mixes a song that isn't open. `learn` also measures what opening it would, which takes as long as several mixes. */
async function mixClosed(project: Project, format: MixFormat, learn: boolean, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Exported> {
  let song = withOriginals(project);
  // Not the studio's own, which would hand everything over to whichever song opens next.
  const sounds = new AudioStore((id) => db.asset(id));
  let at = 0;
  /** Progress of the next step, which takes this share of what is left. One that has nothing to do takes nothing. */
  const step = (share: number) => {
    let start: number | undefined;
    return (f: number) => { if (!signal.aborted) onProgress(at = (start ??= at) + (1 - start) * share * f); };
  };
  if (learn) song = await withRest(song, sounds, signal, step(0.5));
  const loading = step(0.2);
  const load = (p: Project) => sounds.loadProject(p, (done, total) => {
    signal.throwIfAborted();
    loading(total ? done / total : 1);
  });
  const mix = usableMix(song);
  let missing: unknown;
  // The finished mix needs none of the tracks. If it can't be read, they play, as in the studio.
  if (mix && mix.masterVolume > 0) await load({ ...song, tracks: [], exactMix: { ...mix, rest: null } }).catch((e) => { signal.throwIfAborted(); if (isNoMemory(e)) throw e; console.error(e); });
  const finished = !!mix && mix.masterVolume > 0 && sounds.has(mix.assetId);
  if (!finished) {
    // Sounds of muted tracks may be missing. If one that is heard is, the render fails.
    await load(song).catch((e) => { if (isNoMemory(e)) throw e; missing = e; });
    signal.throwIfAborted();
    if (learn) await learnMatches(song, sounds, signal, step(0.5));
  }
  signal.throwIfAborted();
  const rest = song.exactMix?.rest;
  const live = !!song.exactMix && !finished && !(rest && restFits(song) && sounds.has(rest.assetId));
  const buffer = await renderProject(song, sounds, { signal, onProgress: step(format.kind === 'wav' ? 1 : 0.6) }).catch((e) => { throw missing ?? e; });
  try {
    return { ...await mixFile(buffer, format, signal, step(1)), live };
  } finally { letGo(buffer); }
}

/** A song that isn't open, as a file to listen to: what exporting it as 16-bit WAV would give. */
export async function mixOf(project: Project, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Blob> {
  try {
    return (await mixClosed(project, { kind: 'wav', bits: 16, kbps: 320 }, false, signal, onProgress)).blob;
  } catch (error) {
    throw inWords(error, 'There isn\'t enough free memory to play this song here. Your song is safe.');
  }
}

/** What Export gives for a song at its best quality, without opening it. */
export async function exportClosed(project: Project, kind: 'wav' | 'mp3', signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Exported> {
  try {
    return await mixClosed(project, { kind, ...bestQuality(project) }, true, signal, onProgress);
  } catch (error) {
    throw inWords(error, NO_ROOM);
  }
}

/** `onProgress` also says what the export waits for, if anything. */
export async function exportSong(project: Project, options: ExportOptions, signal: AbortSignal, onProgress: (fraction: number, waiting?: string) => void): Promise<Exported> {
  const { kind, bits, kbps, m4aKbps = 128, range, normalise, fader, trackIds, trackFormat = 'wav', shape = 'square' } = options;
  if (kind === 'midi') return { blob: exportMidi(project), ext: 'mid' };
  const stopped = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(new Cancelled()), { once: true }); });
  // Rendering can't be told to stop, but an error in its progress report keeps it from going on.
  const quiet = (e: PromiseRejectionEvent) => { if (e.reason instanceof Cancelled) e.preventDefault(); };
  window.addEventListener('unhandledrejection', quiet);
  const tell = (from: number, share: number) => (fraction: number) => {
    if (signal.aborted) throw new Cancelled();
    onProgress(from + fraction * share);
  };
  const work = async (): Promise<Exported> => {
    // What was still being measured when the export began belongs to it as well.
    const newest = (): Project => {
      const { exactMix } = useStudio.getState().project;
      return exactMix?.signature === project.exactMix?.signature ? { ...project, exactMix } : project;
    };
    // Tracks by themselves are heard even when the song mutes them.
    const heard = kind !== 'stems' ? project : { ...project, tracks: project.tracks.filter((t) => !trackIds || trackIds.includes(t.id)).map((t) => ({ ...t, muted: false, solo: false })) };
    // Only a changed mix needs what is being measured in the background.
    if (kind === 'stems' ? needsMatches(heard) : !usableMix(project)) {
      if (isLearning(project)) onProgress(0, 'Working out the original sound of the song first.');
      await restMeasured();
      signal.throwIfAborted();
      await matchesMeasured({ ...heard, exactMix: newest().exactMix }, signal, (nr, count) => {
        if (!signal.aborted) onProgress(0, `Matching the tracks to their original sound first: ${nr} of ${count}.`);
      });
      onProgress(0);
    }
    await syncPlayer();
    if (kind === 'stems') return exportStems(project, audio, { bits, kbps, m4aKbps, format: trackFormat, trackIds, fader, signal, onProgress: tell(0, 1) });
    const part = range === 'loop' ? { start: project.loop.start, end: project.loop.end, tail: 0 } : range === 'start' ? { start: 0, end: START, tail: 0 } : {};
    const share = kind === 'video' ? 0.3 : kind === 'mp3' || kind === 'm4a' ? 0.7 : 1;
    const buffer = await renderProject(newest(), audio, { ...part, signal, onProgress: tell(0, share) });
    if (signal.aborted) throw new Cancelled();
    return mixFile(buffer, { kind, bits, kbps, m4aKbps, normalise, look: { title: project.name, cover: project.cover, shape } }, signal, (f) => { if (!signal.aborted) onProgress(share + f * (1 - share)); });
  };
  try {
    return await Promise.race([work(), stopped]);
  } catch (error) {
    throw inWords(error, NO_ROOM);
  } finally {
    setTimeout(() => window.removeEventListener('unhandledrejection', quiet), 10_000);
  }
}

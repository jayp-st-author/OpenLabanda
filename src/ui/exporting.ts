/** Making files out of the song. */
import type { Project } from '../model/types.ts';
import { usableMix, withOriginals } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { AudioStore } from '../engine/audio-store.ts';
import { inWords, letGo } from '../engine/memory.ts';
import { renderProject } from '../engine/offline.ts';
import { exportMidi } from '../export/midi.ts';
import type { M4aBitrate } from '../export/m4a.ts';
import { encodeMp3, type Mp3Bitrate } from '../export/mp3.ts';
import { exportStems } from '../export/stems.ts';
import type { StemFormat } from '../export/stems.ts';
import { encodeWav, type WavBits } from '../export/wav.ts';
import { restMeasured } from './rest-watch.ts';
import { audio, db, syncPlayer } from './session.ts';

export type Kind = 'wav' | 'mp3' | 'm4a' | 'stems' | 'midi';
export interface ExportOptions {
  kind: Kind;
  bits: WavBits;
  kbps: Mp3Bitrate;
  m4aKbps?: M4aBitrate;
  range: 'song' | 'loop';
  normalise: boolean;
  /** Stems with volume, pan and sends, or as they are before the fader. */
  fader: 'post' | 'pre';
  trackIds?: string[];
  trackFormat?: StemFormat;
}
export interface Exported { blob: Blob; ext: string; name?: string; /** How long an MP3 or M4A plays. */ seconds?: number; /** How many times quieter than the song it is, so that nothing is cut off; 1 when it isn't. */ lowered?: number }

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

/** A song that isn't open, as a file to listen to: what exporting it as 16-bit WAV would give. */
export async function mixOf(project: Project, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Blob> {
  const song = withOriginals(project);
  // Not the studio's own, which would hand everything over to whichever song opens next.
  const sounds = new AudioStore((id) => db.asset(id));
  try {
    await sounds.loadProject(song, (done, total) => { if (!signal.aborted) onProgress(total ? 0.2 * done / total : 0.2); });
    signal.throwIfAborted();
    const buffer = await renderProject(song, sounds, { signal, onProgress: (f) => onProgress(0.2 + 0.8 * f) });
    scale(buffer, 1 / Math.max(1, peakOf(buffer)));
    const file = encodeWav(buffer, 16, { dither: true });
    letGo(buffer);
    return file;
  } catch (error) {
    throw inWords(error, 'There isn\'t enough free memory to play this song here. Your song is safe.');
  }
}

export async function exportSong(project: Project, options: ExportOptions, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Exported> {
  const { kind, bits, kbps, m4aKbps = 128, range, normalise, fader, trackIds, trackFormat = 'wav' } = options;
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
    // Only a changed mix needs the correction being measured in the background.
    if (kind !== 'stems' && !usableMix(project)) await restMeasured();
    await syncPlayer();
    if (kind === 'stems') return exportStems(project, audio, { bits, kbps, m4aKbps, format: trackFormat, trackIds, fader, signal, onProgress: tell(0, 1) });
    const part = range === 'loop' ? { start: project.loop.start, end: project.loop.end, tail: 0 } : {};
    const share = kind === 'mp3' || kind === 'm4a' ? 0.7 : 1;
    // What was still being measured when the export began belongs to it as well.
    const { exactMix } = useStudio.getState().project;
    const whole = exactMix?.signature === project.exactMix?.signature ? { ...project, exactMix } : project;
    const buffer = await renderProject(whole, audio, { ...part, signal, onProgress: tell(0, share) });
    if (signal.aborted) throw new Cancelled();
    const peak = peakOf(buffer);
    // Only 32-bit WAV can hold more than full level. Everything else gets quieter as a whole instead of losing its peaks.
    const most = kind !== 'wav' ? CEILING : bits === 32 ? Infinity : 1;
    const level = normalise && peak > 0 ? CEILING / peak : peak > Math.max(1, most) ? most / peak : 1;
    scale(buffer, level);
    const lowered = normalise ? 1 : 1 / level;
    const encoding = (f: number) => { if (!signal.aborted) onProgress(share + f * (1 - share)); };
    if (kind === 'mp3') return { blob: await encodeMp3(buffer, kbps, encoding, signal), ext: 'mp3', lowered, seconds: buffer.duration };
    if (kind === 'm4a') return { blob: await (await import('../export/m4a.ts')).encodeM4a(buffer, m4aKbps, encoding, signal), ext: 'm4a', lowered, seconds: buffer.duration };
    return { blob: encodeWav(buffer, bits, { dither: bits === 16 }), ext: 'wav', lowered };
  };
  try {
    return await Promise.race([work(), stopped]);
  } catch (error) {
    throw inWords(error, 'There isn\'t enough free memory to export this, so no file was made. Your song is safe.');
  } finally {
    setTimeout(() => window.removeEventListener('unhandledrejection', quiet), 10_000);
  }
}

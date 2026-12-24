/** Making files out of the song. */
import type { Project } from '../model/types.ts';
import { renderProject } from '../engine/offline.ts';
import { exportMidi } from '../export/midi.ts';
import { encodeMp3, type Mp3Bitrate } from '../export/mp3.ts';
import { exportStems } from '../export/stems.ts';
import { encodeWav, type WavBits } from '../export/wav.ts';
import { audio, syncPlayer } from './session.ts';

export type Kind = 'wav' | 'mp3' | 'stems' | 'midi';
export interface ExportOptions {
  kind: Kind;
  bits: WavBits;
  kbps: Mp3Bitrate;
  range: 'song' | 'loop';
  normalise: boolean;
  /** Stems with volume, pan and sends, or as they are before the fader. */
  fader: 'post' | 'pre';
}
export interface Exported { blob: Blob; ext: string; /** Highest level of the mix before any clipping; undefined for MIDI and stems. */ peak?: number }

class Cancelled extends Error {}
export const wasCancelled = (e: unknown): boolean => e instanceof Cancelled;

/** Loudest a normalised mix gets: 1 dB of room, so MP3 encoding doesn't clip it. */
const CEILING = 10 ** (-1 / 20);

export function peakOf(buffer: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData'>): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  return peak;
}

export async function exportSong(project: Project, options: ExportOptions, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<Exported> {
  const { kind, bits, kbps, range, normalise, fader } = options;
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
    await syncPlayer();
    if (kind === 'stems') return { blob: await exportStems(project, audio, { bits, fader, onProgress: tell(0, 1) }), ext: 'zip' };
    const part = range === 'loop' ? { start: project.loop.start, end: project.loop.end, tail: 0 } : {};
    const share = kind === 'mp3' ? 0.6 : 1;
    const buffer = await renderProject(project, audio, { ...part, onProgress: tell(0, share) });
    if (signal.aborted) throw new Cancelled();
    let peak = peakOf(buffer);
    if (normalise && peak > 0) {
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i]! *= CEILING / peak;
      }
      peak = CEILING;
    }
    if (kind === 'mp3') return { blob: await encodeMp3(buffer, kbps, (f) => { if (!signal.aborted) onProgress(share + f * (1 - share)); }), ext: 'mp3', peak };
    return { blob: encodeWav(buffer, bits, { dither: bits === 16 }), ext: 'wav', peak };
  };
  try {
    return await Promise.race([work(), stopped]);
  } finally {
    setTimeout(() => window.removeEventListener('unhandledrejection', quiet), 10_000);
  }
}

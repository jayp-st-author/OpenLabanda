import { pacer } from '../engine/pacer.ts';
import type { WavBits } from './wav.ts';

/** Samples between two places where the page may have its turn. */
const STEP = 1 << 16;

/** Loudest a normalised or compressed file gets: 1 dB of room, so encoding doesn't clip it. */
export const CEILING = 10 ** (-1 / 20);

export async function peakOf(buffer: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData'>): Promise<number> {
  const rest = pacer();
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let at = 0; at < data.length; at += STEP) {
      for (const v of data.subarray(at, at + STEP)) peak = Math.max(peak, Math.abs(v));
      await rest();
    }
  }
  return peak;
}

/** Make all of a sound louder or quieter. */
export async function scale(buffer: AudioBuffer, level: number): Promise<void> {
  if (level === 1) return;
  const rest = pacer();
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let at = 0; at < data.length; at += STEP) {
      const end = Math.min(data.length, at + STEP);
      for (let i = at; i < end; i++) data[i]! *= level;
      await rest();
    }
  }
}

/** What to multiply a sound with this peak by, so that the file can hold it. Only 32-bit WAV can hold more than full level. */
export function levelFor(peak: number, wav: boolean, bits: WavBits): number {
  return peak > 1 && !(wav && bits === 32) ? (wav ? 1 : CEILING) / peak : 1;
}

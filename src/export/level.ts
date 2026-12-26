import type { WavBits } from './wav.ts';

/** Loudest a normalised or compressed file gets: 1 dB of room, so encoding doesn't clip it. */
export const CEILING = 10 ** (-1 / 20);

export function peakOf(buffer: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData'>): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  return peak;
}

/** Make all of a sound louder or quieter. */
export function scale(buffer: AudioBuffer, level: number): void {
  if (level === 1) return;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i]! *= level;
  }
}

/** What to multiply a sound with this peak by, so that the file can hold it. Only 32-bit WAV can hold more than full level. */
export function levelFor(peak: number, wav: boolean, bits: WavBits): number {
  return peak > 1 && !(wav && bits === 32) ? (wav ? 1 : CEILING) / peak : 1;
}

import type { Mp3Job } from './mp3-core.ts';

export type Mp3Bitrate = 128 | 192 | 256 | 320;

/** The encoder makes low bitrates quieter. Measured; undone here, so every export is as loud as the song. */
const TURNED_DOWN: Partial<Record<Mp3Bitrate, number>> = { 128: 0.95, 192: 0.97 };

/** An MP3 file, made in the background so the app stays usable. */
export async function encodeMp3(buffer: AudioBuffer, kbps: Mp3Bitrate = 320, onProgress: (fraction: number) => void = () => {}): Promise<Blob> {
  if (![32000, 44100, 48000].includes(buffer.sampleRate)) throw new Error('MP3 files need a sample rate of 44.1 or 48 kHz. Choose one of those and export again.');
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => (
    Float32Array.from(buffer.getChannelData(c), (v) => Math.max(-1, Math.min(1, v)) * 32767 / (TURNED_DOWN[kbps] ?? 1))
  ));
  const job: Mp3Job = { channels, sampleRate: buffer.sampleRate, kbps };
  const parts = typeof Worker === 'undefined' ? (await import('./mp3-core.ts')).encode(job, onProgress) : await inWorker(job, onProgress);
  return new Blob(parts, { type: 'audio/mpeg' });
}

function inWorker(job: Mp3Job, onProgress: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>[]> {
  const worker = new Worker(new URL('./mp3-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Uint8Array<ArrayBuffer>[]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<number | Uint8Array<ArrayBuffer>[]>) => (typeof data === 'number' ? onProgress(data) : resolve(data));
    worker.onerror = () => reject(new Error('Making the MP3 failed. Export as WAV instead, or reload the page and try again.'));
    worker.postMessage(job, job.channels.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

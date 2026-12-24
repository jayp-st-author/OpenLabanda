import type { Mp3Job } from './mp3-core.ts';

export type Mp3Bitrate = 128 | 192 | 256 | 320;

/** The encoder makes low bitrates quieter. Measured; undone here, so every export is as loud as the song. */
const TURNED_DOWN: Partial<Record<Mp3Bitrate, number>> = { 128: 0.95, 192: 0.97 };

// Here and not beside the encoder, which would then load with the app.
/** Samples in a frame. */
const FRAME = 1152;
/**
 * Until the encoder hears a place as it would coming from the start: its filters overlap and its hearing model
 * remembers. At 44.1 kHz it also makes some frames a byte longer, in a pattern of 49, so parts begin where that does.
 */
const WARM = 49;
/** Frames whose sound reaches into the next part. */
const AFTER = 4;

/** Where to cut a song so that every part can be encoded by itself. In samples, with what to keep of the result. */
export function split(length: number, parts: number): { start: number; end: number; drop: number; keep: number }[] {
  const frames = Math.ceil(length / FRAME);
  const each = Math.max(4, Math.ceil(frames / parts / WARM)) * WARM;
  const out = [];
  for (let from = 0; from === 0 || from < frames; from += each) {
    const drop = from ? WARM : 0;
    const last = from + each >= frames;
    out.push({ start: (from - drop) * FRAME, end: last ? length : Math.min(length, (from + each + AFTER) * FRAME), drop, keep: last ? Infinity : each });
  }
  return out;
}

/** An MP3 file, made in the background so the app stays usable, on several cores at once. `signal` ends that work. */
export async function encodeMp3(buffer: AudioBuffer, kbps: Mp3Bitrate = 320, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<Blob> {
  const { sampleRate, length } = buffer;
  if (![32000, 44100, 48000].includes(sampleRate)) throw new Error('MP3 files need a sample rate of 44.1 or 48 kHz. Choose one of those and export again.');
  const gain = 32767 / (TURNED_DOWN[kbps] ?? 1);
  const workers = typeof Worker === 'undefined' ? 1 : Math.min(8, navigator.hardwareConcurrency || 2);
  const cuts = split(length, workers);
  const done = cuts.map(() => 0);
  // One part that fails ends the others as well.
  const failed = new AbortController();
  const stop = signal ? AbortSignal.any([signal, failed.signal]) : failed.signal;
  const parts = await Promise.all(cuts.map(async ({ start, end, drop, keep }, i) => {
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => {
      const data = buffer.getChannelData(c).slice(start, end);
      for (let s = 0; s < data.length; s++) data[s] = Math.max(-1, Math.min(1, data[s]!)) * gain;
      return data;
    });
    const job: Mp3Job = { channels, sampleRate, kbps, drop, keep };
    const tell = (fraction: number) => { done[i] = fraction; onProgress(done.reduce((a, b) => a + b) / done.length); };
    return workers === 1 ? (await import('./mp3-core.ts')).encode(job, tell) : inWorker(job, tell, stop);
  })).catch((e) => { failed.abort(); throw e; });
  return new Blob(parts.flat(), { type: 'audio/mpeg' });
}

function inWorker(job: Mp3Job, onProgress: (fraction: number) => void, stop: AbortSignal): Promise<Uint8Array<ArrayBuffer>[]> {
  stop.throwIfAborted();
  const worker = new Worker(new URL('./mp3-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Uint8Array<ArrayBuffer>[]>((resolve, reject) => {
    stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    worker.onmessage = ({ data }: MessageEvent<number | Uint8Array<ArrayBuffer>[]>) => (typeof data === 'number' ? onProgress(data) : resolve(data));
    worker.onerror = () => reject(new Error('Making the MP3 failed. Export as WAV instead, or reload the page and try again.'));
    worker.postMessage(job, job.channels.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

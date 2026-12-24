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
/** Frames that two parts share after that, to find one where the second can take over. */
const SHARED = 98;
/** Frames whose sound reaches into the ones after them. */
const AFTER = 4;

/** Where to cut a song, in samples, so that every part can be encoded by itself and `join` can put them together. */
export function split(length: number, parts: number): { start: number; end: number }[] {
  const frames = Math.ceil(length / FRAME);
  const each = Math.max(4, Math.ceil(frames / parts / WARM)) * WARM;
  const out = [];
  for (let from = 0, last = false; !last; from += each) {
    last = from + each + SHARED >= frames;
    out.push({ start: Math.max(0, from - WARM) * FRAME, end: last ? length : Math.min(length, (from + each + SHARED + AFTER) * FRAME) });
  }
  return out;
}

/** Where each frame begins, and at the end where the last one is over. */
function framesOf(bytes: Uint8Array, sampleRate: number, kbps: number): number[] {
  const size = Math.floor(FRAME / 8 * kbps * 1000 / sampleRate);
  const out = [0];
  for (let at = 0; at < bytes.length; out.push(at)) at += size + (bytes[at + 2]! >> 1 & 1);
  return out;
}
/** How many bytes of a frame's sound are in the frames before it, where they had room to spare. */
const borrowed = (bytes: Uint8Array, at: number): number => bytes[at + 4]! << 1 | bytes[at + 5]! >> 7;

/**
 * One stream from encoded parts, without a gap. A part takes over at a frame that needs no more room in the frames
 * before it than the part before left there. Null when there is no such frame, which hardly ever happens.
 */
export function join(parts: Uint8Array<ArrayBuffer>[], cuts: { start: number }[], sampleRate: number, kbps: number): Uint8Array<ArrayBuffer>[] | null {
  // Before the sound, a frame has 4 bytes of header and a table that is shorter for one channel.
  const head = 4 + (parts[0]![3]! >> 6 === 3 ? 17 : 32);
  const starts = parts.map((bytes) => framesOf(bytes, sampleRate, kbps));
  const out: Uint8Array<ArrayBuffer>[] = [];
  let from = 0;
  for (let i = 1; i < parts.length; i++) {
    const [a, b] = [parts[i - 1]!, parts[i]!];
    const [atB, shift] = [starts[i]!, (cuts[i]!.start - cuts[i - 1]!.start) / FRAME];
    const atA = starts[i - 1]!.slice(shift);
    let k = WARM;
    while (k < WARM + SHARED && borrowed(b, atB[k]!) > borrowed(a, atA[k]!)) k++;
    if (k === WARM + SHARED) return null;
    // What it has in those frames comes along.
    for (let left = borrowed(b, atB[k]!), j = k; left > 0; j--) {
      const n = Math.min(left, atB[j]! - atB[j - 1]! - head);
      a.set(b.subarray(atB[j]! - n, atB[j]), atA[j]! - n);
      left -= n;
    }
    out.push(a.subarray(from, atA[k]));
    from = atB[k]!;
  }
  return [...out, parts.at(-1)!.subarray(from)];
}

/** An MP3 file, made in the background so the app stays usable, on several cores at once. `signal` ends that work. */
export async function encodeMp3(buffer: AudioBuffer, kbps: Mp3Bitrate = 320, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<Blob> {
  const { sampleRate, length } = buffer;
  if (![32000, 44100, 48000].includes(sampleRate)) throw new Error('MP3 files need a sample rate of 44.1 or 48 kHz. Choose one of those and export again.');
  const gain = 1 / (TURNED_DOWN[kbps] ?? 1);
  const cores = typeof Worker === 'undefined' ? 1 : Math.min(8, navigator.hardwareConcurrency || 2);
  // One part that fails ends the others as well.
  const failed = new AbortController();
  let told = 0;
  const stop = signal ? AbortSignal.any([signal, failed.signal]) : failed.signal;
  const make = async (count: number) => {
    const cuts = split(length, count);
    const done = cuts.map(() => 0);
    const parts = await Promise.all(cuts.map(async ({ start, end }, i) => {
      const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c).slice(start, end));
      const job: Mp3Job = { channels, sampleRate, kbps, gain };
      const tell = (fraction: number) => {
        done[i] = fraction;
        // Made a second time, in one piece, it starts over. Whoever is watching shouldn't see that.
        onProgress(told = Math.max(told, done.reduce((a, b) => a + b) / done.length));
      };
      // For the tests, which have no workers. The build leaves it out, because it would be a second copy of the encoder.
      if (import.meta.env.DEV && typeof Worker === 'undefined') return (await import('./mp3-core.ts')).encode(job, tell);
      return inWorker(job, tell, stop);
    })).catch((e) => { failed.abort(); throw e; });
    return join(parts, cuts, sampleRate, kbps);
  };
  return new Blob((await make(cores) ?? await make(1))!, { type: 'audio/mpeg' });
}

function inWorker(job: Mp3Job, onProgress: (fraction: number) => void, stop: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  stop.throwIfAborted();
  const worker = new Worker(new URL('./mp3-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    worker.onmessage = ({ data }: MessageEvent<number | Uint8Array<ArrayBuffer>>) => (typeof data === 'number' ? onProgress(data) : resolve(data));
    worker.onerror = () => reject(new Error('Making the MP3 failed. Export as WAV instead, or reload the page and try again.'));
    worker.postMessage(job, job.channels.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

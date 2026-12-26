import { pacer } from '../engine/pacer.ts';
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
  const head = infoAt(parts[0]!);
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

/** Silence the encoder puts before the sound, and what every decoder adds to that. */
const DELAY = 576;
const DECODER = 529;
const MADE_BY = 'LAME3.100';
/** Where the Info frame has its parts: after the header and an empty table, which is shorter for one channel. */
const infoAt = (header: Uint8Array): number => 4 + (header[3]! >> 6 === 3 ? 17 : 32);

/**
 * The silent frame at the start of a file that says how much of it is the encoder's padding, so that players leave
 * that out. It is laid out as LAME writes it. `first` is the first frame with sound; `frames` and `bytes` count those.
 */
function infoFrame(first: Uint8Array, frames: number, bytes: number, length: number, sampleRate: number, kbps: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(Math.floor(FRAME / 8 * kbps * 1000 / sampleRate));
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => out.set(new TextEncoder().encode(s), at);
  out.set(first.subarray(0, 4));
  // This one has no extra byte.
  out[2]! &= ~2;
  const info = infoAt(out);
  // "Info" stands for a constant bitrate, "Xing" for a variable one.
  text(info, 'Info');
  view.setUint32(info + 4, 15);
  view.setUint32(info + 8, frames);
  view.setUint32(info + 12, bytes + out.length);
  // Where to jump to for each percent of the song.
  for (let i = 0; i < 100; i++) out[info + 16 + i] = Math.floor(i * 256 / 100);
  const lame = info + 120;
  text(lame, MADE_BY);
  // Constant bitrate. What stays 0 is unknown, such as the checksum of the sound.
  out[lame + 9] = 1;
  out[lame + 20] = Math.min(255, kbps);
  const padding = frames * FRAME - DELAY - length;
  out.set([DELAY >> 4, (DELAY & 15) << 4 | padding >> 8, padding & 255], lame + 21);
  view.setUint32(lame + 28, bytes + out.length);
  let sum = 0;
  for (const byte of out.subarray(0, lame + 34)) {
    sum ^= byte;
    for (let i = 0; i < 8; i++) sum = sum & 1 ? sum >> 1 ^ 0xa001 : sum >> 1;
  }
  view.setUint16(lame + 34, sum);
  return out;
}

/**
 * For browsers that play the padding of an MP3 made here: which of the decoded frames are the song. Null for all other
 * files, because clips of those are already placed by how they were read.
 */
export function mp3Trim(file: ArrayBuffer): ((decoded: number, sampleRate: number) => { from: number; length: number }) | null {
  const bytes = new Uint8Array(file, 0, Math.min(file.byteLength, 200));
  if (bytes.length < 200 || bytes[0] !== 0xff) return null;
  const view = new DataView(file);
  const info = infoAt(bytes);
  const lame = info + 120;
  // LAME itself fills in the sound's checksum.
  if (String.fromCharCode(...bytes.subarray(info, info + 4), ...bytes.subarray(lame, lame + 9)) !== `Info${MADE_BY}` || view.getUint16(lame + 32)) return null;
  const total = view.getUint32(info + 8) * FRAME;
  const real = total - DELAY - ((bytes[lame + 22]! & 15) << 8 | bytes[lame + 23]!);
  const rate = [44100, 48000, 32000][bytes[2]! >> 2 & 3]!;
  return (decoded, sampleRate) => {
    const k = sampleRate / rate;
    const near = (frames: number) => Math.abs(decoded - frames * k) <= 64;
    // With the silent frame played as well, without it, or with only the start left out.
    const from = near(total + FRAME) ? FRAME + DELAY + DECODER : near(total) ? DELAY + DECODER : near(total - DELAY - DECODER) ? 0 : null;
    return near(real) || from === null ? { from: 0, length: decoded } : { from: Math.round(from * k), length: Math.round(real * k) };
  };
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
    const rest = pacer();
    let turn: Promise<unknown> = Promise.resolve();
    const parts = await Promise.all(cuts.map(async ({ start, end }, i) => {
      // One copy after the other, because all of them at once would hold up the page.
      await (turn = turn.then(rest));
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
  const sound = (await make(cores) ?? await make(1))!;
  const frames = sound.reduce((n, part) => n + framesOf(part, sampleRate, kbps).length - 1, 0);
  const bytes = sound.reduce((n, part) => n + part.length, 0);
  return new Blob([infoFrame(sound[0]!, frames, bytes, length, sampleRate, kbps), ...sound], { type: 'audio/mpeg' });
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

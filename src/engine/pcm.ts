/** Reading 16-bit WAV files a slice at a time, on the page or in a worker (see files.ts). */
import { free } from './memory.ts';
import type { Clip } from './regions.ts';

/** Silences at least this long are left out of renders. */
export const LONG_SILENCE = 1;

/** Where the sound of a WAV file is, in bytes, and how much. */
export interface Pcm { at: number; frames: number; channels: number }

/** Where there is sound: told of every frame that isn't silent, it leaves out silences longer than `min`. */
export function listenFor(min: number) {
  const segments: Clip['segments'] = [];
  let kept = 0;
  let start = -1;
  let lastSound = -1;
  const close = () => {
    segments.push({ at: start, from: kept, frames: lastSound + 1 - start });
    kept += lastSound + 1 - start;
  };
  return {
    hear(i: number): void {
      if (start < 0) start = i;
      else if (i - lastSound > min) {
        close();
        start = i;
      }
      lastSound = i;
    },
    end() {
      if (start >= 0) close();
      return { segments, kept };
    },
  };
}

/** Frames of a file read at a time. */
const SLICE = 1 << 20;

/** Where the sound of a stereo or mono 16-bit WAV file is. Null for anything else, and for files whose sizes don't add up. */
export async function findPcm(blob: Blob, sampleRate: number): Promise<Pcm | null> {
  const view = async (at: number, size: number) => new DataView(await blob.slice(at, at + size).arrayBuffer());
  const tag = (v: DataView, at: number) => String.fromCharCode(...new Uint8Array(v.buffer, at, 4));
  const head = await view(0, 12);
  if (head.byteLength < 12 || tag(head, 0) !== 'RIFF' || tag(head, 8) !== 'WAVE') return null;
  let channels = 0;
  for (let at = 12; at + 8 <= blob.size;) {
    const chunk = await view(at, 24);
    const size = chunk.getUint32(4, true);
    if (tag(chunk, 0) === 'fmt ') {
      if (chunk.byteLength < 24 || chunk.getUint16(8, true) !== 1 || chunk.getUint32(12, true) !== sampleRate || chunk.getUint16(22, true) !== 16) return null;
      channels = chunk.getUint16(10, true);
      if (channels !== 1 && channels !== 2) return null;
    } else if (tag(chunk, 0) === 'data') {
      const frames = size / (2 * channels);
      return channels && frames > 0 && Number.isInteger(frames) && at + 8 + size <= blob.size ? { at: at + 8, frames, channels } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Read a 16-bit WAV file a slice at a time and keep it as it is, without its long silences. Decoding needs the whole file and
 * twice as much again for its sound, for each of several files at once. Goes through the file twice: first to see how
 * much there is to keep, so that nothing has to be moved.
 */
export async function readPcm(blob: Blob, { at, frames, channels }: Pcm, sampleRate: number): Promise<Clip> {
  const each = async (use: (data: Int16Array, from: number) => void) => {
    for (let from = 0; from < frames; from += SLICE) {
      const byte = at + from * channels * 2;
      const bytes = await blob.slice(byte, byte + Math.min(SLICE, frames - from) * channels * 2).arrayBuffer();
      use(new Int16Array(bytes), from);
      // Several files at once would pile up.
      free(bytes);
    }
  };
  const { hear, end } = listenFor(LONG_SILENCE * sampleRate);
  // Many mono recordings are saved as stereo; one side is enough.
  let twins = true;
  await each((data, from) => {
    for (let i = 0, n = data.length / channels; i < n; i++) {
      const left = data[i * channels]!, right = data[(i + 1) * channels - 1]!;
      if (left !== right) twins = false;
      if (left || right) hear(from + i);
    }
  });
  let { segments, kept } = end();
  if (frames - kept < LONG_SILENCE * sampleRate) [segments, kept] = [[{ at: 0, from: 0, frames }], frames];
  const out = Array.from({ length: twins ? 1 : 2 }, () => new Int16Array(kept));
  let first = 0;
  await each((data, from) => {
    const to = from + data.length / channels;
    while (first < segments.length && segments[first]!.at + segments[first]!.frames <= from) first++;
    for (let k = first; k < segments.length && segments[k]!.at < to; k++) {
      const s = segments[k]!;
      const [a, b] = [Math.max(from, s.at), Math.min(to, s.at + s.frames)];
      out.forEach((into, c) => { for (let i = a, o = s.from + a - s.at; i < b; i++, o++) into[o] = data[(i - from) * channels + c]!; });
    }
  });
  return { channels: out, sampleRate, length: frames, segments };
}

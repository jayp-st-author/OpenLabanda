import { Mp3Encoder } from '@breezystack/lamejs';

export interface Mp3Job {
  channels: Float32Array<ArrayBuffer>[];
  sampleRate: number;
  kbps: number;
  /** For a part of a song: how many frames at the start only warm the encoder up, and how many after them to keep. */
  drop: number;
  keep: number;
}

/** Samples in a frame. */
const FRAME = 1152;

/** Takes samples of -32767..32767. Encodes in small steps and reports 0..1. */
export function encode({ channels, sampleRate, kbps, drop, keep }: Mp3Job, onProgress: (fraction: number) => void): Uint8Array<ArrayBuffer>[] {
  const encoder = new Mp3Encoder(channels.length, sampleRate, kbps);
  // Its types ask for whole numbers, but it calculates in floating point and takes that as well.
  const [left, right] = channels as unknown as [Int16Array, Int16Array?];
  const out: Uint8Array<ArrayBuffer>[] = [];
  const step = FRAME * 100;
  for (let at = 0; at < left.length; at += step) {
    out.push(new Uint8Array(encoder.encodeBuffer(left.subarray(at, at + step), right?.subarray(at, at + step))));
    onProgress(Math.min(1, (at + step) / left.length));
  }
  out.push(new Uint8Array(encoder.flush()));
  return drop || keep < Infinity ? [cut(out, drop, keep, sampleRate, kbps)] : out;
}

/** This encoder never lets a frame borrow room from the ones before it, so frames can be left out freely. */
function cut(parts: Uint8Array<ArrayBuffer>[], drop: number, keep: number, sampleRate: number, kbps: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let end = 0;
  for (const p of parts) { bytes.set(p, end); end += p.length; }
  const size = Math.floor(FRAME / 8 * kbps * 1000 / sampleRate);
  let at = 0;
  let from = 0;
  for (let frame = 0; frame < drop + keep && at < bytes.length; frame++) {
    if (frame === drop) from = at;
    at += size + (bytes[at + 2]! >> 1 & 1);
  }
  return bytes.subarray(from, at);
}

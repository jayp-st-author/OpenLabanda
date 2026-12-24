import { Mp3Encoder } from '@breezystack/lamejs';

export interface Mp3Job { channels: Float32Array<ArrayBuffer>[]; sampleRate: number; kbps: number }

/** Takes samples of -32767..32767. Encodes in small steps and reports 0..1. */
export function encode({ channels, sampleRate, kbps }: Mp3Job, onProgress: (fraction: number) => void): Uint8Array<ArrayBuffer>[] {
  const encoder = new Mp3Encoder(channels.length, sampleRate, kbps);
  // Its types ask for whole numbers, but it calculates in floating point and takes that as well.
  const [left, right] = channels as unknown as [Int16Array, Int16Array?];
  const out: Uint8Array<ArrayBuffer>[] = [];
  const step = 1152 * 100;
  for (let at = 0; at < left.length; at += step) {
    out.push(new Uint8Array(encoder.encodeBuffer(left.subarray(at, at + step), right?.subarray(at, at + step))));
    onProgress(Math.min(1, (at + step) / left.length));
  }
  out.push(new Uint8Array(encoder.flush()));
  return out;
}

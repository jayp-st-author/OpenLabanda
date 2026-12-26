import { pacer } from '../engine/pacer.ts';

export type WavBits = 16 | 24 | 32;

type Options = { dither?: boolean };

/**
 * A WAV file: whole numbers at 16 and 24 bits, floating point at 32. `dither` hides the rounding of
 * quiet passages under a little noise; leave it off to pass audio of the same depth through unchanged.
 */
export function encodeWav(buffer: AudioBuffer, bits: WavBits, options: Options = {}): Blob {
  const work = encoding(buffer, bits, options);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** The same file, while the page goes on answering. For sound that may be long. */
export async function encodeLongWav(buffer: AudioBuffer, bits: WavBits, { signal, ...options }: Options & { signal?: AbortSignal } = {}): Promise<Blob> {
  const work = encoding(buffer, bits, options);
  const rest = pacer();
  for (;;) {
    signal?.throwIfAborted();
    const step = work.next();
    if (step.done) return step.value;
    await rest();
  }
}

/** Frames between two places where the work can pause: a few milliseconds. */
const STEP = 1 << 14;

function* encoding(buffer: AudioBuffer, bits: WavBits, { dither = false }: Options): Generator<undefined, Blob> {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const frame = (channels.length * bits) / 8;
  const size = buffer.length * frame;
  if (size + 44 > 0xffffffff) throw new Error('This is too long for one WAV file. Export a shorter range or use 16 bits.');

  // Chunks take up an even number of bytes; the size of the sound itself doesn't count the one that fills it up.
  const pad = size % 2;
  const float = bits === 32;
  const head = new DataView(new ArrayBuffer(float ? 58 : 44));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => head.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  head.setUint32(4, head.byteLength - 8 + size + pad, true);
  text(8, 'WAVEfmt ');
  head.setUint32(16, float ? 18 : 16, true);
  head.setUint16(20, float ? 3 : 1, true);
  head.setUint16(22, channels.length, true);
  head.setUint32(24, buffer.sampleRate, true);
  head.setUint32(28, buffer.sampleRate * frame, true);
  head.setUint16(32, frame, true);
  head.setUint16(34, bits, true);
  if (float) {
    text(38, 'fact');
    head.setUint32(42, 4, true);
    head.setUint32(46, buffer.length, true);
  }
  text(head.byteLength - 8, 'data');
  head.setUint32(head.byteLength - 4, size, true);

  // In pieces, so a long song doesn't need one huge block of memory. The browser can put each on the disk at once.
  const parts: BlobPart[] = [head.buffer as ArrayBuffer];
  const step = 1 << 18;
  for (let from = 0; from < buffer.length; from += step) {
    const to = Math.min(buffer.length, from + step);
    const count = channels.length;
    const full = 2 ** (bits - 1);
    const value = (v: number): number => {
      const noise = dither ? Math.random() - Math.random() : 0;
      return Math.max(-full, Math.min(full - 1, Math.round(v * full + noise)));
    };
    const size = (to - from) * count;
    const out = float ? new Float32Array(size) : bits === 16 ? new Int16Array(size) : new Uint8Array(size * 3);
    for (let at = from; at < to; at += STEP) {
      const end = Math.min(to, at + STEP);
      channels.forEach((data, c) => {
        if (float) for (let i = at; i < end; i++) out[(i - from) * count + c] = data[i]!;
        else if (bits === 16) for (let i = at; i < end; i++) out[(i - from) * count + c] = value(data[i]!);
        else {
          for (let i = at, o = ((at - from) * count + c) * 3; i < end; i++, o += count * 3) {
            const v = value(data[i]!);
            out[o] = v;
            out[o + 1] = v >> 8;
            out[o + 2] = v >> 16;
          }
        }
      });
      yield;
    }
    parts.push(new Blob([out]));
  }
  if (pad) parts.push(new Uint8Array(1));
  return new Blob(parts, { type: 'audio/wav' });
}

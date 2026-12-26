/**
 * WAV files as FLAC, for their way to the others (see online/sounds.ts). A small envelope keeps what FLAC has no place
 * for, so the very same file comes out again:
 *
 *     'OLABFLAC'  8 bytes
 *     version     1 byte, 1
 *     width       1 byte: how a sample is kept in the WAV. 2 and 3: whole numbers of so many bytes, 4: 32-bit float
 *     nothing     2 bytes
 *     size        4 bytes, of the whole WAV
 *     checksum    4 bytes, the CRC-32 of the whole WAV
 *     before      4 bytes, how much stands before the sound
 *     after       4 bytes, and behind it
 *     then those two, and the sound as a FLAC stream
 */
import { crc32 } from './crc.ts';
import { BLOCK, createEncoder, FASTEST, flacHead, type Form, readFlac } from './flac.ts';

const MAGIC = 'OLABFLAC';
const HEAD = 28;
/** Frames read at a time, whole blocks. */
const SLICE = 64 * BLOCK;

/** `at` and `size`: where the sound is, in bytes. */
interface Wav { at: number; size: number; width: number; sides: 1 | 2; sampleRate: number }

/** Where the sound is in a WAV file that fits in the envelope, even one that was cut off or has something behind it. */
async function look(file: Blob): Promise<Wav | null> {
  const view = async (at: number, size: number) => new DataView(await file.slice(at, at + size).arrayBuffer());
  const head = await view(0, 12);
  if (head.byteLength < 12 || head.getUint32(0) !== 0x52494646 || head.getUint32(8) !== 0x57415645) return null;
  let found: Omit<Wav, 'at' | 'size'> | null = null;
  for (let at = 12; at + 8 <= file.size;) {
    const chunk = await view(at, 34);
    const [name, size] = [chunk.getUint32(0), chunk.getUint32(4, true)];
    if (name === 0x666d7420) {
      if (chunk.byteLength < 24) return null;
      const u16 = (i: number) => chunk.getUint16(i, true);
      // The longer kind of head says further back what is in it.
      const format = u16(8) === 0xfffe && size >= 26 && chunk.byteLength === 34 ? u16(32) : u16(8);
      const [sides, sampleRate, width] = [u16(10), chunk.getUint32(12, true), u16(22) / 8];
      if ((sides !== 1 && sides !== 2) || sampleRate > FASTEST || !(format === 1 ? width === 2 || width === 3 : format === 3 && width === 4)) return null;
      found = { sides, sampleRate, width };
    } else if (name === 0x64617461) {
      if (!found) return null;
      const there = Math.min(size, file.size - at - 8);
      return { ...found, at: at + 8, size: there - there % (found.sides * found.width) };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/** The samples as whole numbers of 24 bits, 16-bit ones as they are. Null when a float isn't exactly such a number. */
function numbers(bytes: Uint8Array<ArrayBuffer>, width: number): Int16Array | Int32Array | null {
  if (width === 2) return new Int16Array(bytes.buffer);
  const out = new Int32Array(bytes.length / width);
  if (width === 3) {
    for (let i = 0, o = 0; i < out.length; i++, o += 3) out[i] = bytes[o]! | bytes[o + 1]! << 8 | bytes[o + 2]! << 24 >> 8;
    return out;
  }
  const [floats, raw] = [new Float32Array(bytes.buffer), new Int32Array(bytes.buffer)];
  for (let i = 0; i < out.length; i++) {
    const v = floats[i]! * 2 ** 23;
    out[i] = v;
    // -0 is another number of its own: it equals 0, but has other bytes.
    if (out[i] !== v || v >= 2 ** 23 || v < -(2 ** 23) || (v === 0 && raw[i])) return null;
  }
  return out;
}

const bytesOf = async (file: Blob, from: number, to: number) => new Uint8Array(await file.slice(from, to).arrayBuffer());

/** The file in its envelope, or null when that isn't possible or doesn't give back the very same bytes. */
export async function packWav(file: Blob): Promise<Blob | null> {
  const wav = await look(file);
  if (!wav?.size || file.size > 0xffffffff) return null;
  const { at, size, width, sides, sampleRate } = wav;
  const step = SLICE * sides * width;
  // 24 bits often hold only 16.
  let bits: Form['bits'] = 16;
  if (width > 2) for (let from = at; from < at + size; from += step) {
    const values = numbers(await bytesOf(file, from, Math.min(from + step, at + size)), width);
    if (!values) return null;
    if (bits === 16) for (let i = 0; i < values.length; i++) if (values[i]! & 255) { bits = 24; break; }
  }

  const form: Form = { sides, bits, sampleRate };
  const encode = createEncoder(form);
  const parts: Blob[] = [];
  const sound = Array.from({ length: sides }, () => new Int32Array(BLOCK));
  const down = width > 2 && bits === 16 ? 8 : 0;
  let crc = 0;
  const pass = async (from: number, to: number) => { const bytes = await bytesOf(file, from, to); crc = crc32(crc, bytes); return bytes; };
  const before = await pass(0, at);
  for (let from = at; from < at + size; from += step) {
    const values = numbers(await pass(from, Math.min(from + step, at + size)), width)!;
    const blocks: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < values.length; i += BLOCK * sides) {
      const n = Math.min(BLOCK, (values.length - i) / sides);
      for (let c = 0; c < sides; c++) { const into = sound[c]!; for (let k = 0, o = i + c; k < n; k++, o += sides) into[k] = values[o]! >> down; }
      blocks.push(encode(sound, n).slice());
    }
    // Browsers can move blobs out of memory, loose pieces they can't.
    parts.push(new Blob(blocks));
  }
  const after = await pass(at + size, file.size);

  const head = new DataView(new ArrayBuffer(HEAD));
  [...MAGIC].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
  head.setUint8(8, 1);
  head.setUint8(9, width);
  [file.size, crc, before.length, after.length].forEach((v, i) => head.setUint32(12 + 4 * i, v, true));
  const packed = new Blob([head, before, after, flacHead(form, size / sides / width), ...parts]);

  // Nobody may lose a sound, so nothing leaves before it was opened again and every byte compared.
  let same = 0;
  for await (const bytes of openWav(packed)) {
    const mine = await bytesOf(file, same, same + bytes.length);
    if (mine.length !== bytes.length) return null;
    for (let i = 0; i < bytes.length; i++) if (mine[i] !== bytes[i]) return null;
    same += bytes.length;
  }
  return same === file.size ? packed : null;
}

const damaged = () => new Error('This sound is damaged.');

export const isPacked = async (file: Blob): Promise<boolean> => await file.slice(0, 8).text() === MAGIC;

/** What `packWav` was given, piece by piece. Fails at the end if anything in it isn't as it was. */
async function* openWav(packed: Blob, limit = Infinity): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const head = new DataView(await packed.slice(0, HEAD).arrayBuffer());
  if (head.byteLength < HEAD || !await isPacked(packed)) throw damaged();
  if (head.getUint8(8) !== 1) throw new Error('This sound was sent by a newer version of the studio. Reload the page to get it.');
  const width = head.getUint8(9);
  const [size, crc, before, after] = [12, 16, 20, 24].map((i) => head.getUint32(i, true)) as [number, number, number, number];
  if (size > limit) throw new Error('This sound is too large to open.');
  const start = HEAD + before + after;
  const { sides, bits, frames, blocks } = await readFlac(packed.slice(start));
  // From here on nothing can grow beyond the size that was allowed.
  if (width < 2 || width > 4 || start > packed.size || before + after + frames * sides * width !== size) throw damaged();

  let sum = 0;
  const pass = (bytes: Uint8Array<ArrayBuffer>) => { sum = crc32(sum, bytes); return bytes; };
  yield pass(await bytesOf(packed, HEAD, HEAD + before));
  const up = width > 2 && bits === 16 ? 8 : 0;
  let left = frames;
  let [out, at] = [new Uint8Array(0), 0];
  for await (const { sound, n } of blocks) {
    if (at === out.length) [out, at] = [new Uint8Array(Math.min(SLICE, left) * sides * width), 0];
    const count = n * sides;
    if (at + count * width > out.length) throw damaged();
    if (width === 3) for (let c = 0; c < sides; c++) {
      const from = sound[c]!;
      for (let i = 0, o = at + 3 * c; i < n; i++, o += 3 * sides) {
        const v = from[i]! << up;
        out[o] = v;
        out[o + 1] = v >> 8;
        out[o + 2] = v >> 16;
      }
    } else {
      const into = width === 2 ? new Int16Array(out.buffer, at, count) : new Float32Array(out.buffer, at, count);
      const scale = width === 2 ? 1 : 2 ** (up - 23);
      for (let c = 0; c < sides; c++) { const from = sound[c]!; for (let i = 0, o = c; i < n; i++, o += sides) into[o] = from[i]! * scale; }
    }
    at += count * width;
    left -= n;
    if (at === out.length) yield pass(out);
  }
  yield pass(await bytesOf(packed, HEAD + before, start));
  if (left || at !== out.length || sum !== crc) throw damaged();
}

export async function unpackWav(packed: Blob, limit: number): Promise<Blob> {
  const parts: Blob[] = [];
  for await (const bytes of openWav(packed, limit)) parts.push(new Blob([bytes]));
  return new Blob(parts);
}

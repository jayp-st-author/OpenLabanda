/** The checksum of ZIP files, on the page or in a worker (see files.ts). */
import { free } from './memory.ts';

/** What each byte does to the checksum, and after it, in rows of 256, what it still does 1 to 15 bytes later. */
const table = new Uint32Array(16 * 256);
for (let i = 0; i < table.length; i++) {
  let n = i < 256 ? i : table[i - 256]!;
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  table[i] = n;
}

/** Continue a checksum; start with 0. */
export function crc32(crc: number, bytes: Uint8Array): number {
  const t = table;
  const { length } = bytes;
  let c = ~crc;
  let i = 0;
  // Sixteen at a time, because a song has hundreds of megabytes and the page waits for them.
  for (; i + 16 <= length; i += 16) {
    c = t[3840 + ((c ^ bytes[i]!) & 255)]! ^ t[3584 + (((c >>> 8) ^ bytes[i + 1]!) & 255)]!
      ^ t[3328 + (((c >>> 16) ^ bytes[i + 2]!) & 255)]! ^ t[3072 + ((c >>> 24) ^ bytes[i + 3]!)]!
      ^ t[2816 + bytes[i + 4]!]! ^ t[2560 + bytes[i + 5]!]! ^ t[2304 + bytes[i + 6]!]! ^ t[2048 + bytes[i + 7]!]!
      ^ t[1792 + bytes[i + 8]!]! ^ t[1536 + bytes[i + 9]!]! ^ t[1280 + bytes[i + 10]!]! ^ t[1024 + bytes[i + 11]!]!
      ^ t[768 + bytes[i + 12]!]! ^ t[512 + bytes[i + 13]!]! ^ t[256 + bytes[i + 14]!]! ^ t[bytes[i + 15]!]!;
  }
  for (; i < length; i++) c = t[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return ~c >>> 0;
}

const SLICE = 4 << 20;

export async function blobCrc(blob: Blob): Promise<number> {
  let crc = 0;
  for (let at = 0; at < blob.size; at += SLICE) {
    const bytes = await blob.slice(at, at + SLICE).arrayBuffer();
    crc = crc32(crc, new Uint8Array(bytes));
    // Several files at once would pile up.
    free(bytes);
  }
  return crc;
}

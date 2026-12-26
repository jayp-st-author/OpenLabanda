/**
 * ZIP files without loading them: the writer keeps blobs as they are, the reader fetches only the parts
 * it needs. Entries are written uncompressed unless asked otherwise. Handles ZIP64.
 */
import { crc32 } from '../engine/crc.ts';
import { checksum } from '../engine/files.ts';
import { isNoMemory } from '../engine/memory.ts';

export { crc32 };

export interface ZipEntry {
  name: string;
  data: Blob | Uint8Array<ArrayBuffer> | string;
  /** Compress it if that saves more than a tenth. */
  smaller?: boolean;
}

export interface Zip {
  /** Files only, folders left out, in the order of the archive. */
  names: string[];
  read(name: string): Promise<Blob>;
}

const SLICE = 4 << 20;

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** Little-endian record from [bytes per value, value] pairs. */
function record(...fields: [2 | 4 | 8, number][]): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  return new Uint8Array(view.buffer);
}

const toBlob = (data: ZipEntry['data']): Blob => (data instanceof Blob ? data : new Blob([data]));

/** The entries that are worth compressing, four at a time: browsers do each on another core. */
async function deflate(entries: ZipEntry[]): Promise<Map<ZipEntry, Blob>> {
  const out = new Map<ZipEntry, Blob>();
  const queue = globalThis.CompressionStream ? entries.filter((e) => e.smaller) : [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      const blob = toBlob(entry.data);
      // Should it fail, the entry goes in as it is. Browsers that don't know the format throw right here.
      let packed = blob;
      try { packed = await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob(); } catch { /* As it is. */ }
      if (packed.size < blob.size * 0.9) out.set(entry, packed);
    }
  }));
  return out;
}

/** `zip64` forces the large-file format, which is otherwise used only where needed. */
export async function writeZip(entries: ZipEntry[], { zip64 = false } = {}): Promise<Blob> {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let directorySize = 0;
  const deflated = await deflate(entries);
  for (const each of entries) {
    const { name, data } = each;
    if (seen.has(name)) throw new Error(`Two files are both called "${name}". Rename one of them.`);
    seen.add(name);
    const path = new TextEncoder().encode(name);
    const blob = toBlob(data);
    const packed = deflated.get(each) ?? blob;
    const crc = await checksum(blob);
    const { size } = blob;
    const big = zip64 || size >= MAX32 || offset >= MAX32;
    // UTF-8 names, stored or deflated.
    const common: [2 | 4 | 8, number][] = [
      [2, big ? 45 : 20], [2, 0x800], [2, packed === blob ? 0 : 8], [2, time], [2, date], [4, crc], [4, big ? MAX32 : packed.size], [4, big ? MAX32 : size], [2, path.length],
    ];
    const local = record([4, 0x04034b50], ...common, [2, big ? 20 : 0]);
    const localExtra = big ? record([2, 1], [2, 16], [8, size], [8, packed.size]) : record();
    const extra = big ? record([2, 1], [2, 24], [8, size], [8, packed.size], [8, offset]) : record();
    const entry = record([4, 0x02014b50], [2, big ? 45 : 20], ...common, [2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, big ? MAX32 : offset]);
    parts.push(local, path, localExtra, packed);
    directory.push(entry, path, extra);
    offset += local.length + path.length + localExtra.length + packed.size;
    directorySize += entry.length + path.length + extra.length;
  }
  const count = entries.length;
  const big = zip64 || count >= MAX16 || offset >= MAX32 || directorySize >= MAX32;
  const end: BlobPart[] = big ? [
    record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, directorySize], [8, offset]),
    record([4, 0x07064b50], [4, 0], [8, offset + directorySize], [4, 1]),
  ] : [];
  end.push(record(
    [4, 0x06054b50], [2, 0], [2, 0], [2, big ? MAX16 : count], [2, big ? MAX16 : count],
    [4, big ? MAX32 : directorySize], [4, big ? MAX32 : offset], [2, 0],
  ));
  return new Blob([...parts, ...directory, ...end], { type: 'application/zip' });
}

interface Entry { method: number; flags: number; crc: number; packed: number; size: number; offset: number }

const damaged = (what = 'It may not have been copied or downloaded completely') => new Error(`This ZIP file is damaged. ${what}; try getting it again.`);

/** A path that stays inside the folder it is unpacked to, with forward slashes. */
function safePath(raw: string): string {
  const path = raw.replaceAll('\\', '/');
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.includes('\0') || path.split('/').includes('..')) {
    throw new Error(`This ZIP file contains an unsafe file name ("${raw.slice(0, 80).replaceAll('\0', '?')}"), so it was not opened.`);
  }
  return path;
}

export async function openZip(blob: Blob): Promise<Zip> {
  const bytes = async (from: number, to: number): Promise<DataView> => {
    if (from < 0 || to > blob.size || from > to) throw damaged();
    return new DataView(await blob.slice(from, to).arrayBuffer());
  };
  const big = (view: DataView, at: number): number => {
    if (at + 8 > view.byteLength) throw damaged();
    const v = view.getBigUint64(at, true);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
    return Number(v);
  };

  // The end record is last, followed only by an optional comment.
  const tailAt = Math.max(0, blob.size - 22 - MAX16);
  const tail = await bytes(tailAt, blob.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && !(tail.getUint32(at, true) === 0x06054b50 && at + 22 + tail.getUint16(at + 20, true) <= tail.byteLength)) at--;
  if (at < 0) {
    const start = blob.size >= 4 ? (await bytes(0, 4)).getUint32(0, true) : 0;
    throw start === 0x04034b50 ? damaged('Its end is missing') : new Error('This is not a ZIP file.');
  }
  let count = tail.getUint16(at + 10, true);
  let size = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  let end = tailAt + at;
  if (count === MAX16 || size === MAX32 || offset === MAX32) {
    const locator = end >= 20 ? await bytes(end - 20, end) : null;
    if (locator?.getUint32(0, true) === 0x07064b50) {
      // Data in front of the archive shifts the stated position; the record normally sits right before.
      for (const from of [big(locator, 8), end - 76]) {
        const rec = from >= 0 && from + 56 <= blob.size ? await bytes(from, from + 56) : null;
        if (rec?.getUint32(0, true) !== 0x06064b50) continue;
        [count, size, offset, end] = [big(rec, 32), big(rec, 40), big(rec, 48), from];
        break;
      }
    }
  }
  // Tools may put something in front of the archive; every position is then off by the same amount.
  const shift = end - size - offset;
  if (shift < 0) throw damaged();
  const directory = await bytes(end - size, end);

  const entries = new Map<string, Entry>();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > size || directory.getUint32(p, true) !== 0x02014b50) throw damaged('Its list of files can\'t be read');
    const u16 = (o: number) => directory.getUint16(p + o, true);
    const u32 = (o: number) => directory.getUint32(p + o, true);
    const [nameLength, extraLength, commentLength] = [u16(28), u16(30), u16(32)];
    const next = p + 46 + nameLength + extraLength + commentLength;
    if (next > size) throw damaged('Its list of files can\'t be read');
    const entry: Entry = { flags: u16(8), method: u16(10), crc: u32(16), packed: u32(20), size: u32(24), offset: u32(42) };
    const extraEnd = p + 46 + nameLength + extraLength;
    for (let x = p + 46 + nameLength; x + 4 <= extraEnd; x += 4 + directory.getUint16(x + 2, true)) {
      if (directory.getUint16(x, true) !== 1) continue;
      let v = x + 4;
      for (const key of ['size', 'packed', 'offset'] as const) {
        if (entry[key] !== MAX32) continue;
        entry[key] = big(directory, v);
        v += 8;
      }
    }
    const raw = new Uint8Array(directory.buffer, p + 46, nameLength);
    const name = safePath(new TextDecoder().decode(raw));
    if (!name.endsWith('/')) entries.set(name, entry);
    p = next;
  }

  return {
    names: [...entries.keys()],
    async read(name) {
      const e = entries.get(name);
      if (!e) throw new Error(`"${name}" is not in this file.`);
      if (e.flags & 1) throw new Error('This ZIP file is protected with a password. Unpack it and zip it again without one.');
      if (e.method !== 0 && e.method !== 8) throw new Error(`"${name}" is compressed in a way browsers can't open. Zip the files again with the standard method.`);
      const from = e.offset + shift;
      const local = await bytes(from, from + 30);
      if (local.getUint32(0, true) !== 0x04034b50) throw damaged();
      const start = from + 30 + local.getUint16(26, true) + local.getUint16(28, true);
      if (start + e.packed > blob.size || (e.method === 0 && e.packed !== e.size)) throw damaged();
      const packed = blob.slice(start, start + e.packed);
      const wrong = () => damaged(`"${name}" doesn't match its checksum`);
      if (e.method === 0) {
        if (await checksum(packed) !== e.crc) throw wrong();
        return packed;
      }
      const { data, crc } = await inflate(packed, e.size).catch((error: unknown) => { throw isNoMemory(error) ? error : wrong(); });
      if (crc !== e.crc || data.size !== e.size) throw wrong();
      return data;
    },
  };
}

/** Stops as soon as there is more than promised, so a small file can't fill the memory. */
async function inflate(packed: Blob, size: number): Promise<{ data: Blob; crc: number }> {
  const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let parts: BlobPart[] = [];
  const blobs: Blob[] = [];
  let [crc, total, waiting] = [0, 0, 0];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > size) {
      await reader.cancel();
      throw damaged();
    }
    crc = crc32(crc, value);
    parts.push(value);
    waiting += value.length;
    // Browsers can move blobs out of memory, loose pieces they can't.
    if (waiting < 4 * SLICE) continue;
    blobs.push(new Blob(parts));
    [parts, waiting] = [[], 0];
  }
  return { data: new Blob([...blobs, ...parts]), crc };
}

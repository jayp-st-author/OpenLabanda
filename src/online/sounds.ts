import { checked, client, rpc } from './client.ts';

const PART = 8 * 1024 * 1024;
const LIMIT = 1_000_000_000;
export type Progress = (done: number, total: number) => void;
interface FileInfo { bytes: number; parts: number; type: string; packed: boolean }

/** In bytes. `most`: what I may use of it, null when only the total counts. */
export const room = () => rpc<{ used: number; mine: number; total: number; most: number | null } | null>('room');
/** `ready`: all of it is there. */
export interface OnlineSound { asset: string; file: string; bytes: number; ready: boolean }
export const sounds = (s: string) => rpc<OnlineSound[]>('song_sounds', { s });

/** Preserve the original WAV header, sample representation and metadata byte for byte. */
export async function pack(file: Blob): Promise<Blob> {
  if (file.size > LIMIT) throw new Error('This sound is too large for the available online storage.');
  if (!globalThis.CompressionStream || await file.slice(8, 12).text() !== 'WAVE') return file;
  const packed = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return packed.size < file.size ? packed : file;
}

export async function unpack(file: Blob, type: string): Promise<Blob> {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks, { type });
    size += value.length;
    if (size > LIMIT) { await reader.cancel(); throw new Error('This sound is too large to open.'); }
    chunks.push(value);
  }
}

/** Call it again with the same file to go on where it stopped. */
export async function upload(s: string, a: string, file: Blob, progress?: Progress, signal?: AbortSignal): Promise<string> {
  const bucket = (await client()).storage.from('sounds');
  const data = await pack(file);
  const f = await rpc<string>('reserve_sound', { s, a, size: data.size, mime: file.type, compressed: data !== file });
  const there = checked(await bucket.list(f, { limit: Math.ceil(LIMIT / PART) }));
  for (let offset = 0; offset < data.size; offset += PART) {
    signal?.throwIfAborted();
    const i = String(offset / PART);
    const piece = data.slice(offset, offset + PART);
    const path = f + '/' + i;
    if (there?.some((item) => item.name === i)) {
      // Never splice a different file into a half-finished upload.
      const old = checked(await bucket.download(path));
      if (!old || !await equal(old, piece)) throw new Error('This upload was started with a different file.');
    } else checked(await bucket.upload(path, piece, { contentType: 'application/octet-stream' }));
    progress?.(offset + piece.size, data.size);
  }
  signal?.throwIfAborted();
  await rpc('finish_sound', { f });
  return f;
}

async function equal(a: Blob, b: Blob) {
  if (a.size !== b.size) return false;
  const x = new Uint8Array(await a.arrayBuffer());
  const y = new Uint8Array(await b.arrayBuffer());
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

export async function download(f: string, progress?: Progress): Promise<Blob> {
  const info = await rpc<FileInfo | null>('read_sound', { f });
  if (!info) throw new Error('This sound is unavailable or still uploading.');
  const bucket = (await client()).storage.from('sounds');
  const parts: Blob[] = [];
  for (let i = 0; i < info.parts; i++) {
    const part = checked(await bucket.download(f + '/' + i));
    if (!part || part.size !== Math.min(PART, info.bytes - i * PART)) throw new Error('The sound did not download completely.');
    parts.push(part);
    progress?.(i * PART + part.size, info.bytes);
  }
  const data = new Blob(parts, { type: info.type });
  return info.packed ? unpack(data, info.type) : data;
}

export async function cleanup() {
  const bucket = (await client()).storage.from('sounds');
  const unused = () => rpc<{ id: string; parts: number }[]>('unused_sounds');
  for (const { id, parts } of await unused()) {
    checked(await bucket.remove(Array.from({ length: parts }, (_, i) => id + '/' + i)));
  }
  await unused();
}

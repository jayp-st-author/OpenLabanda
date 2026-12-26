import { packSound, unpackSound } from '../engine/files.ts';
import { isPacked } from '../engine/packed.ts';
import { ask, read } from './client.ts';

const LIMIT = 1_000_000_000;
/** `there`: how much of it had already arrived for good. */
export type Progress = (done: number, total: number, there: number) => void;

/** In bytes, of everybody together. `queued`: how much of `total` songs that go online by themselves may fill. `day`: what was sent today, and when the next day begins. An older doorman doesn't say. */
export const room = () => ask<{ used: number; total: number; queued?: number; day?: { used: number; total: number; again: number } }>('room');
/** The owner's app asks after saving a state without this sound. The doorman checks every version first. */
export const dropSound = (song: string, asset: string) => ask<{ dropped: boolean }>('drop', { song, asset });
/** `ready`: all of it is there. */
export interface OnlineSound { asset: string; bytes: number; ready: boolean }
/** Names in the database can't have points, so there they are commas. */
export const sounds = async (song: string): Promise<OnlineSound[]> => (
  Object.entries(await read<Record<string, { bytes: number; ready: boolean }>>(`sounds/${song}`) ?? {}).map(([key, { bytes, ready }]) => ({ asset: key.replaceAll(',', '.'), bytes, ready }))
);

/** How a file is packed: not at all, with gzip, or as FLAC in an envelope (see engine/packed.ts). */
export type Packed = boolean | 'flac';

/**
 * Makes a WAV file smaller so that the very same bytes come out again. The same file always becomes the same bytes:
 * going on with an upload and storing a sound only once both compare the fingerprint of the packed file. Whoever changes
 * how it is packed makes uploads that are on their way start anew, and sounds that are there already take room twice.
 */
export async function pack(file: Blob): Promise<{ data: Blob; packed: Packed }> {
  if (file.size > LIMIT) throw new Error('This sound is too large for the online studio.');
  if (await file.slice(8, 12).text() !== 'WAVE') return { data: file, packed: false };
  // It has been opened again and compared by then. Whatever goes wrong, gzip still works.
  const flac = await packSound(file).catch((error: unknown) => { console.error(error); return null; });
  if (flac && flac.size < file.size) return { data: flac, packed: 'flac' };
  if (!globalThis.CompressionStream) return { data: file, packed: false };
  const data = await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return data.size < file.size ? { data, packed: true } : { data: file, packed: false };
}

export async function unpack(file: Blob, type: string): Promise<Blob> {
  // Asked of the file itself: a doorman from before there was FLAC says that such a file isn't packed.
  if (await isPacked(file)) return (await unpackSound(file, LIMIT)).slice(0, undefined, type);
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

export const fingerprint = async (file: Blob): Promise<string> => (
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('')
);

/** An old kind of request, but the only one that says how much of a file is on its way. */
const put = (link: string, piece: Blob, progress: (done: number) => void, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const request = new XMLHttpRequest();
  const stop = () => request.abort();
  request.open('PUT', link);
  request.upload.onprogress = (e) => progress(e.loaded);
  request.onload = () => { if (request.status < 300) resolve(); else reject(new Error(`The sound wasn't taken (${request.status}). It is sent again later.`)); };
  request.onerror = () => reject(new Error('Failed to fetch'));
  request.onabort = () => reject(signal?.reason ?? new Error('Failed to fetch'));
  request.onloadend = () => signal?.removeEventListener('abort', stop);
  signal?.addEventListener('abort', stop);
  request.send(piece);
});

/** Where a sound belongs online: in a song or among someone's own ones, and then only while that person is signed in. */
type Place = string | { as: string | null };
const placed = (place: Place, asset: string) => (typeof place === 'string' ? { song: place, asset } : { mine: true, asset });
const asked = (place: Place, signal?: AbortSignal) => ({ ...(typeof place === 'string' ? {} : place), signal });

interface Reserved { ready: boolean; left: number; from: number; size: number; link: string }
/**
 * Call it again with the same file to go on where it stopped. The doorman says which part is next and gives a link for just
 * that. `queued`: nobody asked for it now, so it is refused when everybody together has sent enough today.
 */
export async function upload(song: Place, asset: string, file: Blob, progress?: Progress, signal?: AbortSignal, queued = false): Promise<void> {
  const { data, packed } = await pack(file);
  const about = { ...placed(song, asset), bytes: data.size, sha: await fingerprint(data), type: file.type, packed };
  for (;;) {
    signal?.throwIfAborted();
    const { ready, left, from, size, link } = await ask<Reserved>('reserve', queued ? { ...about, queued } : about, asked(song, signal));
    signal?.throwIfAborted();
    if (ready) return;
    // Without a type of its own, so that nothing is sent that the link doesn't know of.
    if (left) await put(link, data.slice(from, from + size, ''), (done) => progress?.(from + Math.min(done, size), data.size, from), signal);
    if (left <= 1) break;
  }
  signal?.throwIfAborted();
  await ask('finish', placed(song, asset), asked(song, signal));
}

export const download = async (song: Place, asset: string, progress?: Progress, signal?: AbortSignal): Promise<Blob> => fetchParts(await ask<Links>('link', placed(song, asset), asked(song, signal)), progress, signal);
export interface Links { bytes: number; type: string; packed: Packed; sha: string; links: string[] }
export async function fetchParts({ bytes, type, packed, sha, links }: Links, progress?: Progress, signal?: AbortSignal): Promise<Blob> {
  const parts: Blob[] = [];
  let done = 0;
  for (const link of links) {
    signal?.throwIfAborted();
    const got = await fetch(link, { signal });
    if (!got.ok) throw new Error('The sound did not download completely.');
    const part = await got.blob();
    parts.push(part);
    done += part.size;
    progress?.(done, bytes, done);
  }
  signal?.throwIfAborted();
  const data = new Blob(parts, { type });
  if (data.size !== bytes || await fingerprint(data) !== sha) throw new Error('The sound did not download completely.');
  return packed || await isPacked(data) ? unpack(data, type) : data;
}

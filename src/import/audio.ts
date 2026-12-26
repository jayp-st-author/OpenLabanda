import type { AudioStore } from '../engine/audio-store.ts';
import { isNoMemory } from '../engine/memory.ts';
import type { Id } from '../model/types.ts';

/** Seconds of sound in a file, or undefined when it can't be read as audio. If it has to be decoded for that, `audio` keeps it as `id`. */
export async function audioDuration(blob: Blob, audio: AudioStore, id: Id): Promise<number | undefined> {
  return (await wavDuration(blob)) ?? decodedDuration(blob, audio, id);
}

/** Reads headers only, so a song's worth of renders costs nothing. */
export async function wavDuration(blob: Blob): Promise<number | undefined> {
  const view = async (at: number, size: number) => new DataView(await blob.slice(at, at + size).arrayBuffer());
  const tag = (v: DataView, at: number) => String.fromCharCode(...new Uint8Array(v.buffer, at, 4));
  const head = await view(0, 12);
  if (head.byteLength < 12 || tag(head, 0) !== 'RIFF' || tag(head, 8) !== 'WAVE') return undefined;
  let bytesPerSecond = 0;
  for (let at = 12; at + 8 <= blob.size;) {
    const chunk = await view(at, 20);
    const size = chunk.getUint32(4, true);
    if (tag(chunk, 0) === 'fmt ' && chunk.byteLength === 20) bytesPerSecond = chunk.getUint32(16, true);
    if (tag(chunk, 0) === 'data') {
      // Files written as a stream can carry a wrong size, so the real one is the limit.
      const bytes = Math.min(size || Infinity, blob.size - at - 8);
      return bytesPerSecond && bytes ? bytes / bytesPerSecond : undefined;
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** Decodes the way playback does, so the padding inside M4A files isn't counted here either. */
async function decodedDuration(blob: Blob, audio: AudioStore, id: Id): Promise<number | undefined> {
  audio.put(id, blob);
  try {
    return await audio.duration(id) || undefined;
  } catch (error) {
    if (isNoMemory(error)) throw error;
    return undefined;
  }
}

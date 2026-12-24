/** Sounds that belong to the open song: kept in memory at once, and in this browser with the next save. */
import type { Asset, Id } from '../model/types.ts';
import { encodeWav } from '../export/wav.ts';
import { audio, db } from './session.ts';

/** Files the storage doesn't have yet. */
const unsaved = new Map<Id, Blob>();
export const unsavedSounds = (): ReadonlyMap<Id, Blob> => new Map(unsaved);
export const soundsSaved = (saved: ReadonlyMap<Id, Blob>): void => { for (const [id, blob] of saved) if (unsaved.get(id) === blob) unsaved.delete(id); };

export function keepFile(id: Id, blob: Blob): void {
  unsaved.set(id, blob);
  audio.put(id, blob);
}
export const soundFile = async (id: Id): Promise<Blob | undefined> => unsaved.get(id) ?? await db.asset(id);

/** Keep a recording or a render, at full quality. Add the returned asset to the song's `assets`. */
export async function storeSound(id: Id, name: string, buffer: AudioBuffer): Promise<Asset> {
  audio.put(id, buffer);
  keepFile(id, encodeWav(buffer, 32));
  return { id, name, kind: 'audio', ext: 'wav', duration: buffer.duration };
}

/** Read an audio file someone chose. Add the returned asset to the song's `assets`. */
export async function readSound(file: File): Promise<Asset> {
  const id = crypto.randomUUID();
  audio.put(id, file);
  let duration: number;
  try {
    ({ duration } = await audio.load(id));
  } catch {
    throw new Error(`"${file.name}" can't be read as sound. Convert it to WAV or MP3 and add it again.`);
  }
  unsaved.set(id, file);
  const [, name = file.name, ext = 'wav'] = /^(.*)\.([a-z0-9]{1,8})$/i.exec(file.name) ?? [];
  return { id, name, kind: 'audio', ext: ext.toLowerCase(), duration };
}

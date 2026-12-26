/** Sounds that belong to the open song: kept in memory at once, and in this browser with the next save. */
import type { Asset, Id } from '../model/types.ts';
import { inWords, isNoMemory } from '../engine/memory.ts';
import { encodeLongWav } from '../export/wav.ts';
import { audio, db } from './session.ts';
import { during } from './toast.ts';

/** Files the storage doesn't have yet. */
const unsaved = new Map<Id, Blob>();
export const unsavedSounds = (): ReadonlyMap<Id, Blob> => new Map(unsaved);
export const soundsSaved = (saved: ReadonlyMap<Id, Blob>): void => { for (const [id, blob] of saved) if (unsaved.get(id) === blob) unsaved.delete(id); };

export function keepFile(id: Id, blob: Blob): void {
  unsaved.set(id, blob);
  audio.put(id, blob);
}
export const soundFile = async (id: Id): Promise<Blob | undefined> => unsaved.get(id) ?? await db.asset(id);

/** Keep a recording or a render with every sample as it is. Add the returned asset to the song's `assets`. */
export async function storeSound(id: Id, name: string, buffer: AudioBuffer): Promise<Asset> {
  const bits = await audio.bitsFor(buffer);
  audio.put(id, buffer);
  keepFile(id, await encodeLongWav(buffer, bits));
  return { id, name, kind: 'audio', ext: 'wav', duration: buffer.duration };
}

const VIDEO = /\.(mp4|m4v|mov|3gp|webm)$/i;

/** Read an audio file someone chose, or the sound of a video, without keeping it for the open song. */
export async function openSound(file: File): Promise<{ asset: Asset; blob: Blob; sound: AudioBuffer }> {
  const id = crypto.randomUUID();
  audio.put(id, file);
  const video = VIDEO.test(file.name) || file.type.startsWith('video/');
  let sound: AudioBuffer;
  try {
    sound = await audio.load(id);
  } catch (error) {
    if (isNoMemory(error)) throw inWords(error, `There isn't enough free memory for "${file.name}", so it was not added.`);
    if (video) throw new Error(`This browser finds no sound it can read in "${file.name}". Save its sound as WAV or MP3 and add that.`);
    throw new Error(`"${file.name}" can't be read as sound. Convert it to WAV or MP3 and add it again.`);
  }
  // The pictures of a video would only fill the storage.
  const small = video && sound.length * sound.numberOfChannels * 4 < file.size;
  const [, name = file.name, ext = 'wav'] = /^(.*)\.([a-z0-9]{1,8})$/i.exec(file.name) ?? [];
  return { asset: { id, name, kind: 'audio', ext: small ? 'wav' : ext.toLowerCase(), duration: sound.duration }, blob: small ? await encodeLongWav(sound, 32) : file, sound };
}
/** The same for the open song. Add the returned asset to its `assets`. */
export async function readSound(file: File): Promise<Asset> {
  const { asset, blob, sound } = await during(() => openSound(file));
  if (blob !== file) return storeSound(asset.id, asset.name, sound);
  unsaved.set(asset.id, file);
  return asset;
}

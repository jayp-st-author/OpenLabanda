/** The user's own audio files for all songs, kept in this browser. */
import { create } from 'zustand';
import { findKey, findTempo, soundsLikeDrums } from '../../analysis/index.ts';
import type { MySound } from '../../storage/db.ts';
import type { Recording } from '../../sounds/types.ts';
import { chooseFiles } from '../files.ts';
import { plural } from '../format.ts';
import { audio, db, toast, toastError } from '../session.ts';
import { openSound } from '../sounds.ts';
import { inBackground } from '../toast.ts';

export const useMine = create<{ stored: MySound[]; sounds: Recording[] }>(() => ({ stored: [], sounds: [] }));

const asSound = ({ id, name, tags, bpm, key, follows = true, duration, ext, file }: MySound): Recording => (
  { type: 'audio', id, name, pack: 'Your sounds', kind: null, genres: [], moods: tags, bpm, key, follows, seconds: duration, ext, file: async () => file }
);
export async function readMine(): Promise<void> {
  const stored = await db.sounds();
  useMine.setState({ stored, sounds: stored.map(asSound) });
}

/** Shorter ones are single hits: any tempo found in them would be made up, and a stretched hit sounds worse. */
const HAS_TEMPO = 1.5;
/** What the first minute and a half shows is as good as the whole. */
const LISTEN = 90;
/** Below this it is a guess that would do more harm than an empty field. */
const SURE = 0.5;

async function guess(sound: AudioBuffer, signal: AbortSignal): Promise<Pick<MySound, 'bpm' | 'key' | 'follows'>> {
  if (sound.duration < HAS_TEMPO) return { bpm: null, key: null };
  const channels = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c).slice(0, LISTEN * sound.sampleRate));
  const drums = soundsLikeDrums(channels, sound.sampleRate);
  // Each gets a copy, because the worker takes it away.
  const [tempo, key] = await Promise.all([
    findTempo(channels.map((c) => c.slice()), sound.sampleRate, signal), findKey(channels, sound.sampleRate, signal),
  ]);
  return { bpm: tempo.confidence >= SURE ? Math.round(tempo.bpm * 100) / 100 : null, key: key.confidence >= SURE ? key.key : null, ...(drums && { follows: false }) };
}

/** Add files. One that can't be read or stored says so and doesn't hold up the others. */
export async function addFiles(files: File[]): Promise<number> {
  if (!files.length) return 0;
  let added = 0;
  await inBackground(`Adding ${plural(files.length, 'sound')}`, async (signal, tell) => {
    for (const [i, file] of files.entries()) {
      tell(i / files.length);
      signal.throwIfAborted();
      try {
        const { asset: { id, name, ext = 'wav' }, blob, sound } = await openSound(file);
        // Without a guess it is still worth keeping.
        const found = await guess(sound, signal).catch((e: unknown) => { signal.throwIfAborted(); console.error(e); return { bpm: null, key: null }; });
        await db.saveSound({ id, name, tags: [], ...found, duration: sound.duration, ext, addedAt: Date.now(), file: blob });
        added++;
      } catch (e) { signal.throwIfAborted(); toastError(e); }
    }
  }).finally(() => { audio.tidy(); return readMine(); });
  if (added) toast({ text: `${plural(added, 'sound')} added for all your songs. Tempo and key are guessed; you can change them.` });
  return added;
}
export const chooseSounds = async (): Promise<number> => addFiles(await chooseFiles('audio/*'));

export async function changeSound(id: string, to: Partial<Pick<MySound, 'name' | 'tags' | 'bpm' | 'key' | 'follows'>>): Promise<void> {
  const old = useMine.getState().stored.find((s) => s.id === id);
  if (!old) return;
  await db.saveSound({ ...old, ...to });
  await readMine();
}
export async function deleteSound(id: string): Promise<void> {
  const old = useMine.getState().stored.find((s) => s.id === id);
  if (!old) return;
  await db.deleteSound(id);
  await readMine();
  toast({ text: `“${old.name}” deleted. Songs that use it keep it.`, actions: [{ label: 'Undo', run: () => { db.saveSound(old).then(readMine).catch(toastError); } }] });
}

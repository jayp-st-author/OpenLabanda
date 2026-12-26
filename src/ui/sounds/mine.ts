/** The user's own audio files for all songs, kept in this browser and, if they want that, online for their other devices (sync.ts). */
import { create } from 'zustand';
import { findKey, findTempo, soundsLikeDrums } from '../../analysis/index.ts';
import { type AboutSound, endMine, keepMine, type SoundOnline } from '../../online/mine.ts';
import type { MySound } from '../../storage/db.ts';
import type { Recording } from '../../sounds/types.ts';
import { chooseFiles } from '../files.ts';
import { plural } from '../format.ts';
import { audio, db, toast, toastError } from '../session.ts';
import { openSound } from '../sounds.ts';
import { inBackground } from '../toast.ts';
import { changedAt, fetchMine, forgetGone, isOn, later, mayGoUp, noteGone, syncMine, who } from './sync.ts';

/** `there`: only online so far. */
// ponytail: `there` is known only once "Your sounds" was opened, so until then a favourite from another device is missing. Remember the list if that bothers somebody.
export const useMine = create<{ stored: MySound[]; there: SoundOnline[]; sounds: Recording[] }>(() => ({ stored: [], there: [], sounds: [] }));

const asSound = ({ id, name, tags, bpm, key, follows = true, duration, ext }: AboutSound, pack: string, file: () => Promise<Blob>): Recording => (
  { type: 'audio', id, name, pack, kind: null, genres: [], moods: tags, bpm, key, follows, seconds: duration, ext, file }
);
function show(stored: MySound[], others: SoundOnline[]): void {
  const there = others.filter((s) => !stored.some((x) => x.id === s.id));
  const sounds = [
    ...stored.map((s) => [s.addedAt, asSound(s, 'Your sounds', async () => s.file)] as const),
    ...there.map((s) => [s.addedAt, asSound(s, 'Your sounds, not on this device yet', () => fetchMine(s.id, s.name))] as const),
  ].sort(([a], [b]) => b - a).map(([, s]) => s);
  useMine.setState({ stored, there, sounds });
}
export async function readMine(): Promise<void> {
  const stored = await db.sounds();
  show(stored, useMine.getState().there);
}
export const showThere = (there: SoundOnline[]): void => show(useMine.getState().stored, there);

/** Shorter ones are single hits: any tempo found in them would be made up, and a stretched hit sounds worse. */
export const HAS_TEMPO = 1.5;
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

/** Add files, and tell the ids they got. One that can't be read or stored says so and doesn't hold up the others. */
export async function addFiles(files: File[]): Promise<string[]> {
  const added: string[] = [];
  if (!files.length) return added;
  await inBackground(`Adding ${plural(files.length, 'sound')}`, async (signal, tell) => {
    for (const [i, file] of files.entries()) {
      tell(i / files.length);
      signal.throwIfAborted();
      try {
        const { asset: { id, name, ext = 'wav' }, blob, sound } = await openSound(file);
        // Without a guess it is still worth keeping.
        const found = await guess(sound, signal).catch((e: unknown) => { signal.throwIfAborted(); console.error(e); return { bpm: null, key: null }; });
        await db.saveSound({ id, name, tags: [], ...found, duration: sound.duration, ext, addedAt: Date.now(), file: blob });
        added.push(id);
      } catch (e) { signal.throwIfAborted(); toastError(e); } finally { audio.tidy(); }
    }
  }).finally(readMine);
  void syncMine();
  if (added.length) toast({ text: `${plural(added.length, 'sound')} added for all your songs. Tempo and key are guessed; you can change them.` });
  return added;
}
export const chooseSounds = async (): Promise<string[]> => addFiles(await chooseFiles('audio/*'));

export async function changeSound(id: string, to: Partial<Pick<MySound, 'name' | 'tags' | 'bpm' | 'key' | 'follows'>>): Promise<void> {
  const { stored, there } = useMine.getState();
  const old = stored.find((s) => s.id === id);
  if (old) {
    // Deleted by a comparison just now, it comes back: the change is the later one.
    await db.changeSound(id, (now = old) => ({ ...now, ...to, changedAt: later(now) }));
    await readMine();
    void syncMine();
    return;
  }
  const other = there.find((s) => s.id === id);
  if (!other) return;
  const answer = await keepMine({ ...other, ...to, changedAt: later(other) }, who());
  if (answer.kept) showThere(useMine.getState().there.map((s) => (s.id === id ? { ...s, ...to, changedAt: answer.changedAt } : s)));
  else void syncMine();
}
export async function deleteSound(id: string): Promise<void> {
  let old = useMine.getState().stored.find((s) => s.id === id);
  if (!old) return;
  const at = later(old);
  // That of another account is deleted only here.
  const everywhere = isOn() && mayGoUp(old, who());
  // First, so that it isn't taken for a new one from another device.
  if (everywhere) noteGone(id, at);
  try { await db.changeSound(id, (now) => { old = now ?? old; return null; }); } catch (e) { forgetGone(id); throw e; }
  await readMine();
  void syncMine();
  const was = old;
  const back = async () => {
    forgetGone(id);
    await db.saveSound({ ...was, changedAt: Math.max(Date.now(), at + 1, changedAt(was) + 1) });
    await readMine();
    void syncMine();
  };
  toast({ text: `“${was.name}” deleted${everywhere ? ', on your other devices too' : ''}. Songs that use it keep it.`, actions: [{ label: 'Undo', run: () => { back().catch(toastError); } }] });
}
/** One that isn't on this device. There is no way back. */
export async function deleteThere(id: string): Promise<void> {
  const old = useMine.getState().there.find((s) => s.id === id);
  if (!old) return;
  await endMine(id, later(old), who());
  await syncMine();
}

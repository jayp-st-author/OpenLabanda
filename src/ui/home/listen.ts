/** Playing songs in the Library without opening them, one at a time. */
import { create } from 'zustand';
import type { Id, Project } from '../../model/types.ts';
import { usableMix } from '../../model/ops.ts';
import type { SongAbout } from '../../storage/about.ts';
import { mixOf } from '../exporting.ts';
import { db, toastError } from '../session.ts';

export interface Heard { id: Id; name: string; savedAt: number; about?: SongAbout }
interface Listening {
  song: Heard | null;
  /** How far its mix is, 0..1, while it is being made. */
  progress: number | null;
  playing: boolean;
  at: number;
  length: number;
}
const NOTHING: Listening = { song: null, progress: null, playing: false, at: 0, length: 0 };
export const useListening = create<Listening>(() => NOTHING);

/** Mixes made here, the last one at the end. A song of four minutes takes 42 MB. */
const mixes: { id: Id; savedAt: number; file: Blob }[] = [];
const MOST_MIXES = 3;

/** Always the same one, because iPhones only play an element that a finger has started before. */
let sound: HTMLAudioElement | null = null;
let address = '';
let job: AbortController | null = null;

function player(): HTMLAudioElement {
  if (sound) return sound;
  const el = sound = new Audio();
  const on = (type: string, change: () => Partial<Listening>) => el.addEventListener(type, () => { if (address) useListening.setState(change()); });
  on('play', () => ({ playing: true }));
  on('pause', () => ({ playing: false }));
  on('ended', () => ({ playing: false }));
  on('timeupdate', () => ({ at: el.currentTime }));
  on('loadedmetadata', () => (Number.isFinite(el.duration) ? { length: el.duration } : {}));
  return el;
}

const TYPES: Record<string, string> = { m4a: 'audio/mp4', mp3: 'audio/mpeg' };
/** BandLab's finished mix as a file, if that is what the song sounds like. A master fader that was turned up needs a mix of our own, and so does a fade-out. */
async function finished(project: Project): Promise<{ file: Blob; volume: number } | null> {
  const mix = usableMix(project);
  if (!mix || project.fadeOut || !(mix.masterVolume > 0) || project.masterVolume > mix.masterVolume) return null;
  const file = await db.asset(mix.assetId);
  const { ext = 'wav' } = project.assets[mix.assetId] ?? {};
  // Some browsers don't play a file that doesn't say what it is.
  return file ? { file: file.type ? file : new Blob([file], { type: TYPES[ext] ?? `audio/${ext}` }), volume: project.masterVolume / mix.masterVolume } : null;
}

async function fileOf(song: Heard, mine: AbortController): Promise<{ file: Blob; volume: number }> {
  const old = mixes.find((m) => m.id === song.id && m.savedAt === song.savedAt);
  if (old) return { file: old.file, volume: 1 };
  const project = await db.load(song.id);
  const ready = await finished(project);
  if (ready) return ready;
  const tell = (progress: number) => { if (job === mine) useListening.setState({ progress }); };
  mine.signal.throwIfAborted();
  tell(0);
  const file = await mixOf(project, mine.signal, tell);
  mixes.splice(0, mixes.length, ...mixes.filter((m) => m.id !== song.id).slice(1 - MOST_MIXES), { id: song.id, savedAt: song.savedAt, file });
  return { file, volume: 1 };
}

const start = async (el: HTMLAudioElement): Promise<void> => {
  try { await el.play(); } catch (e) {
    // Stopped again before it began, or the browser wants another press: the player bar is there for that.
    if (!['AbortError', 'NotAllowedError'].includes((e as Error).name)) throw new Error('This browser can\'t play the sound of this song here. Open the song to hear it.', { cause: e });
  }
};

export function stopListening(): void {
  job?.abort();
  job = null;
  const old = address;
  address = '';
  if (old) {
    sound!.pause();
    sound!.removeAttribute('src');
    URL.revokeObjectURL(old);
  }
  useListening.setState(NOTHING);
}

export function playOrPause(): void {
  if (!address) return;
  if (sound!.paused) start(sound!).catch(toastError); else sound!.pause();
}
export function seekTo(at: number): void {
  if (!address) return;
  sound!.currentTime = at;
  useListening.setState({ at });
}

/** Play a song, or pause it and go on when it is the one in the player. */
export async function listen(song: Heard): Promise<void> {
  if (useListening.getState().song?.id === song.id) { playOrPause(); return; }
  stopListening();
  const mine = job = new AbortController();
  useListening.setState({ song, length: song.about?.length ?? 0 });
  try {
    if (song.about && !song.about.length) throw new Error(`There is nothing to hear in "${song.name}" yet.`);
    const { file, volume } = await fileOf(song, mine);
    if (job !== mine) return;
    const el = player();
    address = URL.createObjectURL(file);
    el.src = address;
    el.volume = volume;
    useListening.setState({ progress: null });
    await start(el);
  } catch (e) {
    if (job !== mine) return;
    stopListening();
    toastError(e);
  }
}

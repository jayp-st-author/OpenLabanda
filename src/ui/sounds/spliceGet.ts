/** Hearing a sound of Splice, and getting it: once it is paid for it is one of the user's own sounds. */
import { createElement } from 'react';
import { create } from 'zustand';
import { ask, isSure, SpliceError } from '../../splice/account.ts';
import type { Found } from '../../splice/answers.ts';
import type { Recording } from '../../sounds/types.ts';
import { showDialog } from '../dialogs/ask.tsx';
import { isRecording } from '../inputs.ts';
import { audio, db, toast, toastError } from '../session.ts';
import { openSound } from '../sounds.ts';
import { during } from '../toast.ts';
import { splicePreview, stopListening } from './listen.ts';
import { readMine, useMine } from './mine.ts';
import { CreditDialog } from './CreditDialog.tsx';
import { useSounds } from './state.ts';
import { syncMine } from './sync.ts';

/** `playing`: whose preview is heard. `getting`: those on their way here. */
export const useSpliceSounds = create<{ playing: string | null; getting: string[] }>(() => ({ playing: null, getting: [] }));

// --- Hearing -----------------------------------------------------------------------------------

let player: HTMLAudioElement | null = null;
useSounds.subscribe((s) => { if (player) player.volume = s.volume; });
splicePreview.pause = () => {
  player?.pause();
  player = null;
  if (useSpliceSounds.getState().playing) useSpliceSounds.setState({ playing: null });
};
/** An element of the page and nothing of the studio's sound, so that no preview can get into a song or an export. */
export function hear({ id, preview }: Found): void {
  // Also ends the one before.
  stopListening();
  // The microphone would hear it.
  if (!preview || isRecording()) return;
  const mine = player = new Audio(preview);
  mine.volume = useSounds.getState().volume;
  useSpliceSounds.setState({ playing: id });
  const over = () => { if (player === mine) splicePreview.pause(); };
  mine.onended = over;
  mine.play().catch((e: unknown) => {
    if (player !== mine) return;
    over();
    console.debug('Splice preview:', e);
    toast({ text: 'This preview can\'t be played right now.', tone: 'error' });
  });
}
export const hearOrStop = (found: Found): void => { if (useSpliceSounds.getState().playing === found.id) stopListening(); else hear(found); };

// --- Getting -----------------------------------------------------------------------------------

const mayUse = (name: string): Promise<boolean> => (isSure() ? Promise.resolve(true) : new Promise((done) => { showDialog(createElement(CreditDialog, { name, done })); }));
/** It is here already, or on another device of theirs and comes from our own studio. */
const own = (id: string): Recording | undefined => useMine.getState().sounds.find((s) => s.id === id);
const EXT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/aiff': 'aif', 'audio/x-aiff': 'aif', 'audio/flac': 'flac', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' };
const DRUMS = /\b(drums?|percussion|kicks?|snares?|hi-?hats?|hats?|claps?|cymbals?|toms?|shakers?|rims?|breakbeats?)\b/i;
const isDrums = ({ tags }: Found): boolean => tags.some((t) => DRUMS.test(t));

/** Asks Splice for it. What fails from there on may have cost the credit all the same, so that is said, and nothing tries again by itself. */
async function fetchFile(found: Found): Promise<File> {
  try {
    const got = await ask({ do: 'get', asset_uuid: found.id });
    const blob = await got.blob();
    const named = /filename\*=UTF-8''([^;]+)/.exec(got.headers.get('content-disposition') ?? '')?.[1] ?? '';
    const ext = /\.([a-z0-9]{1,8})$/i.exec(decodeURIComponent(named))?.[1]?.toLowerCase() ?? EXT[blob.type] ?? 'wav';
    return new File([blob], `${found.name}.${ext}`, { type: blob.type });
  } catch (e) {
    if (e instanceof SpliceError && e.status > 0 && e.status < 500) throw e;
    const why = e instanceof SpliceError ? e.message : 'The sound broke off on its way here.';
    throw new Error(`${why} This may already have used a credit. Asking for the same sound again is free.`, { cause: e });
  }
}

async function get(found: Found): Promise<Recording | null> {
  const { id } = found;
  if (!own(id)) await readMine();
  if (own(id)) return own(id)!;
  if (!await mayUse(found.name)) return null;
  const work = async (): Promise<Recording> => {
    // Another tab may have got it while this one waited.
    await readMine();
    if (own(id)) return own(id)!;
    const file = await fetchFile(found);
    const { asset: { ext = 'wav' }, blob, sound } = await openSound(file).catch((e: Error) => { throw new Error(`${e.message} Asking Splice for the same sound again is free.`, { cause: e }); });
    const { duration } = sound;
    audio.tidy();
    // The tempo of a single hit would only stretch it.
    const mine = { id, name: found.name, tags: [...new Set([...found.tags, 'Splice'])], bpm: found.type === 'oneshot' ? null : found.bpm, key: found.key, follows: !isDrums(found), duration, ext };
    // It is paid for: without room to keep it, it can still be used now.
    await db.saveSound({ ...mine, addedAt: Date.now(), file: blob }).then(readMine).catch(toastError);
    void syncMine();
    const { bpm, key, follows, name, tags } = mine;
    return own(id) ?? { type: 'audio', id, name, pack: 'Splice', kind: null, genres: [], moods: tags, bpm, key, follows, seconds: duration, ext, file: async () => blob };
  };
  useSpliceSounds.setState((s) => ({ getting: [...s.getting, id] }));
  try {
    return await during(async () => (navigator.locks ? navigator.locks.request(`openlab-splice-${id}`, work) : work()));
  } finally { useSpliceSounds.setState((s) => ({ getting: s.getting.filter((x) => x !== id) })); }
}
const running = new Map<string, Promise<Recording | null>>();
/** The sound as one of the user's own; null when they'd rather not. Only ever call this for a press or a drop. */
export function getSound(found: Found): Promise<Recording | null> {
  let one = running.get(found.id);
  if (!one) running.set(found.id, one = get(found).finally(() => running.delete(found.id)));
  return one;
}

/**
 * For putting it into the song, by a press or by dragging: asks for the file only then. It asks once and remembers how
 * that went, because a pad of the Looper wants the file again whenever the tempo changes.
 */
export function recordingOf(found: Found): Recording {
  let file: Promise<Blob> | undefined;
  const sound: Recording = {
    type: 'audio', id: found.id, name: found.name, pack: found.pack || 'Splice', kind: null, genres: [], moods: found.tags, bpm: found.type === 'oneshot' ? null : found.bpm, key: found.key,
    follows: !isDrums(found), given: true, seconds: found.seconds ?? 0, ext: 'wav',
    // Only whoever uses it asks for this. A glance must not cost anything.
    measure: async (glance = false) => { if (!glance) await sound.file(); },
    file: () => file ??= (async () => {
      const got = await getSound(found);
      // Cancelled: whoever waits for the file never goes on, so nothing happens and nothing is reported.
      if (!got) return new Promise<Blob>(() => {});
      const blob = await got.file();
      // Its measured length, and what the user changed about it since.
      const { name, bpm, key, follows, seconds, ext } = got;
      Object.assign(sound, { name, bpm, key, follows, seconds, ext });
      return blob;
    })(),
  };
  return sound;
}

/** The Sounds panel: whether it is open, and what this browser remembers for it. The studio loads this at once, the rest when it opens. */
import { create } from 'zustand';
import type { Id } from '../../model/types.ts';
import { clamp } from '../../model/ops.ts';
import { showChat } from '../online/room.ts';
import { useOnline } from '../online/state.ts';
import { useNotes } from '../notes.ts';

const KEY = 'openlab:sounds';
export const WIDTH = { min: 280, max: 720 };

/** Sounds are remembered by id. One that no longer exists is left out where they are shown. */
export interface Collection { id: Id; name: string; sounds: string[] }
interface Kept {
  width: number;
  /** Of what is heard from the panel, 0 to 1. */
  volume: number;
  /** Moving through the list plays each one. */
  listening: boolean;
  favourites: string[];
  collections: Collection[];
  /** Put into a song, the last first. */
  recent: string[];
  /** The view for Splice was opened once, so it has its tab. Nobody else hears of it. */
  splice: boolean;
}

const number = (v: unknown, usual: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : usual);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
function read(): Kept {
  let saved: Partial<Record<keyof Kept, unknown>> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* As if there were nothing. */ }
  const collections = Array.isArray(saved.collections) ? saved.collections as Partial<Collection>[] : [];
  return {
    width: number(saved.width, 380, WIDTH.min, WIDTH.max), volume: number(saved.volume, 0.8, 0, 1), listening: saved.listening !== false,
    favourites: ids(saved.favourites), recent: ids(saved.recent), splice: saved.splice === true,
    collections: collections.flatMap((c) => (typeof c?.id === 'string' && typeof c.name === 'string' ? [{ id: c.id, name: c.name, sounds: ids(c.sounds) }] : [])),
  };
}
export const useSounds = create<Kept & { open: boolean }>(() => ({ open: false, ...read() }));

function keep(change: Partial<Kept>): void {
  useSounds.setState(change);
  const { open: _, ...kept } = useSounds.getState();
  localStorage.setItem(KEY, JSON.stringify(kept));
}
// What another tab adds would be lost with the next heart given here.
globalThis.addEventListener?.('storage', (e) => { if ((e as StorageEvent).key === KEY) useSounds.setState(read()); });

// One panel at a time beside the song.
useNotes.subscribe((s) => { if (s.open) closeSounds(); });
useOnline.subscribe((s) => { if (s.chat) closeSounds(); });
export function closeSounds(): void { if (useSounds.getState().open) useSounds.setState({ open: false }); }
export const toggleSounds = (): void => (useSounds.getState().open ? closeSounds() : showSounds());
export function showSounds(): void {
  useNotes.setState({ open: false });
  if (useOnline.getState().chat) showChat(false);
  useSounds.setState({ open: true });
}

export const setSoundsWidth = (width: number): void => keep({ width: Math.round(clamp(width, WIDTH.min, WIDTH.max)) });
export const setVolume = (volume: number): void => keep({ volume: clamp(volume, 0, 1) });
export const showSplice = (): void => keep({ splice: true });
export const setListening = (listening: boolean): void => keep({ listening });

const toggled = (list: readonly string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [id, ...list]);
export const toggleFavourite = (id: string): void => keep({ favourites: toggled(useSounds.getState().favourites, id) });
export const usedSound = (id: string): void => keep({ recent: [id, ...useSounds.getState().recent.filter((x) => x !== id)].slice(0, 50) });

const changeCollections = (change: (all: Collection[]) => Collection[]): void => keep({ collections: change(useSounds.getState().collections) });
export function addCollection(name: string, sounds: string[] = []): Id {
  const id = crypto.randomUUID();
  changeCollections((all) => [...all, { id, name, sounds }]);
  return id;
}
export const renameCollection = (id: Id, name: string): void => changeCollections((all) => all.map((c) => (c.id === id ? { ...c, name } : c)));
export const toggleInCollection = (id: Id, sound: string): void => (
  changeCollections((all) => all.map((c) => (c.id === id ? { ...c, sounds: toggled(c.sounds, sound) } : c)))
);
/** Returns what brings it back, in its place. */
export function deleteCollection(id: Id): () => void {
  const at = useSounds.getState().collections.findIndex((c) => c.id === id);
  const old = useSounds.getState().collections[at];
  changeCollections((all) => all.filter((c) => c.id !== id));
  return () => { if (old) changeCollections((all) => (all.some((c) => c.id === id) ? all : all.toSpliced(at, 0, old))); };
}

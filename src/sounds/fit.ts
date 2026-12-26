/** Bringing a sound into the key and tempo of a song. */
import type { AudioRegion, Note, Project, Track } from '../model/types.ts';
import { newAudioRegion } from '../model/ops.ts';
import type { InstrumentCategory } from '../instruments/types.ts';
import { instrumentById } from '../instruments/registry.ts';
import { keyName, parseKey } from '../ui/dock/music.ts';
import type { Loop, Recording, Single, Sound } from './types.ts';

/** Lowest and highest note that still sounds like the instrument. */
export const RANGE: Partial<Record<InstrumentCategory, readonly [number, number]>> = {
  bass: [24, 67], guitar: [36, 90], keys: [28, 108], organ: [28, 108], mallet: [28, 108], pad: [36, 96], strings: [36, 96], brass: [40, 91], synth: [36, 100], pluck: [36, 100],
};
export const rangeOf = (on: string): readonly [number, number] => RANGE[instrumentById(on)?.category ?? 'keys'] ?? [0, 127];

const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * Key and tempo of the song once the sound is in it. The first loop of a song without clips brings its own tempo. The
 * first one with a key brings that too, unless the song has one or something with a pitch in it. Everything after that follows the song.
 */
export function settingFor(sound: Sound, { bpm, key, tracks }: Project): Pick<Project, 'bpm' | 'key'> {
  if (!brings(sound)) return { bpm, key };
  return { bpm: isBare(tracks) ? sound.bpm : bpm, key: key ?? (hasPitch(tracks) ? null : keyBrought(sound)) };
}
const brings = (sound: Sound): sound is (Loop | Recording) & { bpm: number } => sound.type === 'loop' || (sound.type === 'audio' && !!sound.given && !!sound.bpm);
/** The key it gives a song that has none. */
export const keyBrought = (sound: Loop | Recording): string | null => (brings(sound) && (sound.type === 'loop' || sound.follows) ? sound.key : null);
const isUsed = (t: Track): boolean => t.regions.length > 0 || !!t.exact;
export const isBare = (tracks: readonly Track[]): boolean => !tracks.some(isUsed);
/** Whether anything but drums is in the song. */
export const hasPitch = (tracks: readonly Track[]): boolean => tracks.some((t) => t.kind !== 'drums' && isUsed(t));

/**
 * The key a loop is played in. A major loop in a minor song goes to the major key with the same notes, and the other way round,
 * unless it fits both. Without a key in the song it keeps its own, and drums have none.
 */
export function keyInSong(loop: Pick<Loop, 'key'> & { both?: boolean }, songKey: string | null): string | null {
  const [own, song] = [parseKey(loop.key), parseKey(songKey)];
  if (!own || !song) return loop.key;
  if (loop.both || own.scale === song.scale) return keyName(songKey!);
  return keyName(own.scale === 'major' ? KEYS[(song.tonic + 3) % 12]! : `${KEYS[(song.tonic + 9) % 12]}m`);
}

/** The shortest way from one key note to another, in semitones: -5 to 6. */
const way = (from: number, to: number): number => ((to - from + 17) % 12) - 5;

/** Semitones a loop moves by in a song. The other way round when the shortest would leave what its instrument can play. */
export function shiftOf(loop: Loop, songKey: string | null): number {
  const [own, to] = [parseKey(loop.key), parseKey(keyInSong(loop, songKey))];
  if (!own || !to) return 0;
  const shift = way(own.tonic, to.tonic);
  const [low, high] = rangeOf(loop.on);
  const pitches = loop.notes.map((n) => n.pitch);
  const fits = (by: number) => Math.min(...pitches) + by >= low && Math.max(...pitches) + by <= high;
  return fits(shift) ? shift : [shift + 12, shift - 12].find(fits) ?? shift;
}

/** The loop's notes in seconds, as a song in this key and tempo plays them. */
export function loopNotes(loop: Loop, songKey: string | null, bpm: number): Note[] {
  const beat = 60 / bpm, shift = shiftOf(loop, songKey);
  return loop.notes.map((n) => ({ ...n, start: n.start * beat, duration: n.duration * beat, pitch: n.pitch + shift }));
}
/** Of a new track for a loop, about -9 dB: some drum loops reach full level by themselves, and all eight of a pack have to fit together. */
export const LOOP_VOLUME = 0.35;
export const loopLength = (loop: Loop, bpm: number): number => loop.bars * 4 * 60 / bpm;

/** A single sound as a note. An instrument plays the key note of the song. */
export function singleNote(single: Single, songKey: string | null, bpm: number): Note {
  const drum = !!instrumentById(single.on)?.pads;
  const pitch = single.pitch + (drum ? 0 : way(0, parseKey(songKey)?.tonic ?? 0));
  return { start: 0, duration: (drum ? 1 : 2) * 60 / bpm, pitch, velocity: 0.85 };
}

/** How much faster a recording has to go. A song at half or double its tempo has the same beats, so that counts as fitting. */
export function speedFor(own: number | null, bpm: number): number {
  if (!own) return 1;
  const rate = [1, 0.5, 2].map((k) => k * bpm / own).reduce((a, b) => (Math.abs(Math.log(b)) < Math.abs(Math.log(a)) ? b : a));
  return Math.abs(rate - 1) < 1e-9 ? 1 : rate;
}
/** Files often end a little after their last beat, or before. */
export const wholeBeats = (seconds: number, bpm: number): number => Math.max(1, Math.round(seconds * bpm / 60)) * 60 / bpm;
/** Semitones to the song's key the shortest way, which is six at most. */
export function recordingShift(sound: Recording, songKey: string | null): number {
  const [own, to] = [parseKey(sound.key), parseKey(keyInSong(sound, songKey))];
  return sound.follows && own && to ? way(own.tonic, to.tonic) : 0;
}
export function recordingClip(sound: Recording, start: number, bpm: number, songKey: string | null): AudioRegion {
  const playbackRate = speedFor(sound.bpm, bpm);
  return { ...newAudioRegion(sound.id, start, sound.seconds / playbackRate, sound.name), playbackRate, pitchShift: recordingShift(sound, songKey), ...(sound.bpm && { inTempo: true }) };
}

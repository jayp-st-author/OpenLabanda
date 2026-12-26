/** What the Sounds panel offers. Loops and single sounds are notes for our own instruments, so nothing here is a recording. */
import type { Note } from '../model/types.ts';

export const KINDS = ['Drums', 'Percussion', 'Bass', 'Keys', 'Guitar', 'Synth', 'Pad', 'Strings', 'Brass', 'Melody'] as const;
export type Kind = (typeof KINDS)[number];

interface Common {
  /** Stays the same for ever: favourites and collections remember it. */
  id: string;
  name: string;
  /** Name of the pack, kit or group it belongs to. */
  pack: string;
  kind: Kind | null;
  genres: string[];
  moods: string[];
  /** Quarter notes a minute where it feels at home, if it has a tempo. */
  bpm: number | null;
  /** Such as "F#m"; null for drums, and when nobody knows. */
  key: string | null;
}

/** Notes, counted in beats (quarter notes) and written in the loop's own key. */
export interface Loop extends Common {
  type: 'loop';
  bpm: number;
  /** Id of the instrument or drum kit. */
  on: string;
  notes: Note[];
  /** Bars of four beats. */
  bars: number;
  /** It has no third, sixth or seventh, so that it fits major and minor alike. */
  both: boolean;
  /** Notes outside its scale that belong there, in semitones above the key note. */
  outside: number[];
}

/** One drum, or one note of an instrument. */
export interface Single extends Common {
  type: 'single';
  on: string;
  /** For instruments the C to play; the song's key moves it. */
  pitch: number;
}

/** A recording: the user's own, or one of a pack of audio files. */
export interface Recording extends Common {
  type: 'audio';
  /** 0 while it isn't known, see `measure`. */
  seconds: number;
  /** Goes into the song's key when its own is known. Off for drums, which have none. */
  follows: boolean;
  /** Tempo and key came with it and weren't guessed, so in an empty song it sets them as a loop does. */
  given?: true;
  /** File extension without the dot. */
  ext: string;
  file(): Promise<Blob>;
  /** There if the length may not be known yet: finds it out, as `file` does too. A glance leaves it at 0 if it isn't at the beginning of the file. */
  measure?(glance?: boolean): Promise<void>;
}

export type Sound = Loop | Single | Recording;

export interface Pack {
  id: string;
  name: string;
  genre: string;
  about: string;
  bpm: number;
  key: string | null;
  sounds: Sound[];
}

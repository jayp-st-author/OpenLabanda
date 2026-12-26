/**
 * The OpenLabanda.Studio project format, version 1.
 *
 * Units, everywhere, without exception:
 *   time   seconds (float). Changing the tempo rescales positions; see `setTempo` in ops.ts.
 *   gain   linear (1 = unchanged). Never dB.
 *   pan    -1 (left) to 1 (right)
 *   pitch  semitones
 *
 * A project is plain JSON. Audio lives beside it, addressed by asset id.
 */

export type Id = string;

export interface Project {
  format: 'openlab-project';
  version: 1;
  id: Id;
  name: string;
  bpm: number;
  /** [beats per bar, beat unit], e.g. [6, 8]. */
  timeSignature: [number, number];
  /** e.g. "C", "F#m"; null when unknown. */
  key: string | null;
  masterVolume: number;
  /** Seconds over which the end of the whole song fades out, after mastering and the master volume. Absent when it doesn't. */
  fadeOut?: number;
  mastering: Mastering | null;
  tracks: Track[];
  groups: TrackGroup[];
  buses: Bus[];
  markers: Marker[];
  loop: { start: number; end: number; enabled: boolean };
  notes: string;
  assets: Record<Id, Asset>;
  /**
   * The original app's own finished mix. It is what you hear while `soundSignature(project)` equals
   * `signature`, so an imported song sounds untouched until something audible changes, and again
   * after undoing that change. Null or absent for songs started here.
   */
  exactMix?: ExactMix | null;
  /** Where an imported project came from. Absent for songs started here. */
  origin?: Origin;
  /** A small square picture as a data address, made by `coverFrom` in src/ui/cover.ts. Never heard, so no signature knows it. */
  cover?: string;
}

export interface ExactMix {
  assetId: Id;
  /** Seconds the mix runs behind the tracks; playback skips this much. */
  delay: number;
  signature: string;
  /** Master fader when the mix was made. Moving that fader only scales the mix, so it stays in use. */
  masterVolume: number;
  /** What of it our mixer can't make again. Absent when the tracks have too little in common with the mix. */
  rest?: MixRest | null;
  /** The song as it was imported, without this field's owner. The rest is measured from it, also after an edit and again when our mixer changes. */
  untouched?: Project;
}

/**
 * The finished mix minus our own mix of the untouched song. Played along with the tracks it completes them to
 * that very mix, so an edit changes only what was edited. The file also says, for every moment and band, how
 * much of it belongs to which track (see src/engine/rest.ts); a track that changes loses its part.
 */
export interface MixRest {
  assetId: Id;
  /** Which version of our mixer it completes to the finished mix; see `MIXER` in src/engine/rest.ts. */
  mixer?: number;
  /** How much louder it plays than its file, which is stored at full level. */
  gain: number;
  /** Whether it was measured behind a learned mastering, or without any. */
  mastered: boolean;
  tracks: RestTrack[];
  /** Tracks whose own file doesn't have what the finished mix has of them, the one that matters most first. Absent when there are none, or when nobody looked yet. */
  unlike?: UnlikeTrack[];
}

export interface UnlikeTrack {
  id: Id;
  /** `cut`: the peaks of its file are cut off at full scale. `other`: most of its waveform isn't in the mix. */
  why: 'cut' | 'other';
}

/** What a track sounded like when the rest was measured. */
export interface RestTrack {
  id: Id;
  volume: number;
  pan: number;
  volumes: AutomationPoint[];
  pans: AutomationPoint[];
  /** Seconds its effects may go on after a sound. */
  ring: number;
  /** What sounds from when to when. */
  sounds: { from: number; to: number; what: string }[];
}

export interface Origin {
  app: 'bandlab';
  revisionId: string;
  /** The song there, the same for every version of it, as `songHash` makes it. Absent in songs from before that was kept. */
  song?: string;
  importedAt: string;
  /** The other app's own finished mix, for comparison. */
  mixdownAssetId: Id | null;
  /** Anything that could not be carried over exactly, in plain words. */
  notes: ImportNote[];
  /** When the song was last changed there, as an ISO date. */
  modifiedAt?: string;
  /** Names of the people who worked on it there, its owner first. */
  people?: string[];
}

export interface ImportNote {
  level: 'info' | 'approximate' | 'missing';
  trackId: Id | null;
  text: string;
}

export interface Asset {
  id: Id;
  name: string;
  kind: 'audio' | 'midi';
  /** File extension without the dot; decides the name inside a project file. */
  ext: string;
  /** Seconds, when known. */
  duration?: number;
  /**
   * On recordings that others can be alternative takes of: where this sound begins, in seconds, in the time that
   * all takes of the group share. Which takes belong together is in their ids; see `takesOf` in src/ui/edits.ts.
   */
  takeAt?: number;
  /** On the sound of a clip without its noise: the sound it was made from, and at which second of that it begins. */
  cleaned?: { assetId: Id; at: number };
}

export interface Mastering {
  /** Id in src/engine/mastering.ts, `learned` for an imported song's mix, or `reference` for another song's curve. */
  preset: string;
  /** 0..1 */
  intensity: number;
  bypass: boolean;
  /** Level going in. */
  input: number;
  /** Tone, in dB. */
  low: number;
  mid: number;
  high: number;
  learned?: LearnedMastering | null;
  reference?: ReferenceMastering | null;
}

/** Smoothed tone curve and loudness offset measured from another song's file; the audio itself is never kept. */
export interface ReferenceMastering {
  name: string;
  /** Broad-band tone curve in dB, clamped to -6..6. */
  curve: number[];
  /** Loudness offset in dB, clamped to -12..12. */
  gain: number;
  /** 0..1: how far to move towards the reference. */
  amount: number;
}

/** Measured by comparing the original app's finished mix with ours before mastering. */
export interface LearnedMastering {
  /** The original app's name for it. */
  name: string;
  /** The intensity it was measured at. */
  intensity: number;
  /** Loudest peak it let through. */
  ceiling: number;
  /** Gain for each band and level; the layout is in src/engine/mastering.ts. */
  table: number[];
  /** Seconds that each band comes later than in our mix; fractions of a sample. */
  delays?: number[];
}

export interface TrackGroup {
  id: Id;
  name: string;
  color: string;
  collapsed: boolean;
}

export interface Bus {
  id: Id;
  name: string;
  returnLevel: number;
  effects: Effect[];
}

export interface Marker {
  id: Id;
  time: number;
  name: string;
}

export type TrackKind = 'audio' | 'instrument' | 'drums';

export interface Track {
  id: Id;
  name: string;
  kind: TrackKind;
  /** CSS hex colour. */
  color: string;
  /** Fader, 0..2. */
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  groupId: Id | null;
  regions: Region[];
  /** Imported drum patterns that have no clip on the timeline. */
  sparePatterns?: { name: string; duration: number; notes: Note[] }[];
  /** Instrument and drum tracks only. */
  instrument: InstrumentRef | null;
  autoPitch: AutoPitch | null;
  effects: Effect[];
  /** Wet/dry of the whole effect chain, 0..1. */
  fxMix: number;
  sends: Send[];
  /** Keys come from `lane` below. */
  automation: Record<string, AutomationPoint[]>;
  /**
   * `exact` plays `exact.assetId`, the original app's own render of this track with instrument,
   * tuning and effects already in it, straight into the fader. Instrument, autoPitch and effects are then
   * silent but stay editable. An edit to the effects is heard as the difference it makes to the render, as told by
   * `exact.was` (see `isGuided` in ops.ts); one to instrument, tuning or pitch effects switches the track to
   * `editable`. Effects added after those in `exact.fx` play on top of the render; see `layers` in ops.ts. After an edit to its regions
   * the render goes on wherever they still are as they were in `exact.made`; see src/engine/kept.ts. Volume,
   * pan, mute, solo and sends work the same way in both modes.
   *
   * With `exact.before` the track is frozen: `assetId` is then our own render of it, and `before` the original app's
   * render it had, or null. See `thawed` in ops.ts. `of` is the `fingerprint` of what our render was made from.
   */
  playback: 'exact' | 'editable';
  exact: {
    assetId: Id;
    before?: Id | null;
    of?: string;
    /** Unless there is too much of it; see `withOriginals`. */
    made?: MadeFrom;
    /** The song's tempo, if it is no longer the one the render was made at. */
    tempo?: number;
    /** It only plays our own sound because the tempo was changed, and goes back to the render with it. */
    left?: boolean;
    /** The effects that are in the original app's render. */
    fx?: Id[];
    /** How they were set when it was made, if there are any and that is known; see `remembering` in ops.ts. */
    was?: Chain;
  } | null;
}

/** All of a track's effects, their wet/dry mix, and the automation of both. */
export type Chain = Pick<Track, 'effects' | 'fxMix' | 'automation'>;

/** What the original app's render of a track was made from. */
export interface MadeFrom {
  /** It only fits a song at this tempo. */
  bpm: number;
  regions: Region[];
}

/** Names of automation lanes. */
export const lane = {
  volume: 'volume',
  pan: 'pan',
  fxMix: 'fxMix',
  send: (busId: Id) => `send:${busId}`,
  effect: (effectId: Id, param: string) => `fx:${effectId}:${param}`,
} as const;

export interface AutomationPoint {
  time: number;
  /** In the unit of the thing being automated. */
  value: number;
}

export interface Send {
  busId: Id;
  level: number;
}

export type Region = AudioRegion | MidiRegion;

interface RegionBase {
  id: Id;
  name: string;
  /** Position on the timeline. */
  start: number;
  /** Length on the timeline, always > 0. */
  duration: number;
  /**
   * Where in the content playback begins, in content time. May be negative, which means silence
   * until the content starts.
   */
  offset: number;
  /** Timeline length of one repeat; 0 means the region does not loop. */
  loopLength: number;
  /** Timeline seconds of the first repeat that lie before the clip begins, 0 if not given. More than one repeat counts as the rest. */
  loopPhase?: number;
  gain: number;
  /** Seconds of the whole fades, which may reach beyond the clip: a cut inside one leaves its slope as it is. */
  fadeIn: number;
  fadeOut: number;
  /** Seconds of the fade-in that lie before the clip begins, 0 if not given. */
  fadeInCut?: number;
  /** Seconds of the fade-out that lie after the clip ends, 0 if not given. */
  fadeOutCut?: number;
  muted: boolean;
}

export interface AudioRegion extends RegionBase {
  type: 'audio';
  assetId: Id;
  /** Speed. 2 = twice as fast. */
  playbackRate: number;
  /** Semitones, applied without changing the length. */
  pitchShift: number;
  /** When true, `playbackRate` changes speed but not pitch. */
  preservePitch: boolean;
  /** Its sound has a known tempo and was put in at the song's, so it always follows when that changes. */
  inTempo?: boolean;
  reversed: boolean;
  /**
   * Sung notes that were moved, steadied or sliced. In order, never overlapping. They belong to the sound and not
   * to the clip, so splits and trims leave the list as it is.
   */
  pitchEdits?: PitchEdit[];
  /** On clips of an imported song: change speed and pitch as the original app does, which depends on where the clip began. */
  stretch?: StretchStart;
}

/** Where a stretched sound began. Cut and moved clips go on with the same one, so that no cut is heard. */
export interface StretchStart {
  /** Timeline second, and what the clip had there for `offset` and `loopLength`. */
  start: number;
  offset: number;
  loopLength: number;
  /** Seconds between there and where the clip begins now. */
  into: number;
}

export interface PitchEdit {
  /** Seconds of the sound played forwards, also when the clip is reversed. */
  start: number;
  end: number;
  /** Semitones, -12..12, with cents as decimals. 0 only marks where the note was sliced. */
  shift: number;
  /** 0..1: how much of the wobble and sliding inside the note is flattened. */
  drift?: number;
}

export interface MidiRegion extends RegionBase {
  type: 'midi';
  /** Sorted by `start`. */
  notes: Note[];
  /** The drum machine's slot, A to H, that its pattern stays in. */
  slot?: string;
}

export interface Note {
  /** Seconds from the start of the content (not of the region). */
  start: number;
  duration: number;
  /** MIDI note number. On drum tracks, the pad. */
  pitch: number;
  /** 0..1 */
  velocity: number;
}

export interface InstrumentRef {
  /** Id in the instrument registry. */
  id: string;
  params: Record<string, ParamValue>;
  /** Sampler pads: MIDI note to audio. */
  pads?: SamplerPad[];
  /** The other app's sound that this stands in for. */
  importedName?: string;
}

export interface SamplerPad {
  pitch: number;
  name: string;
  assetId: Id;
  gain: number;
  pan: number;
  /** Semitones. */
  tune: number;
  /** Seconds into the sample, and how much of it to play (0 = to the end). */
  offset: number;
  length: number;
  /** Pads sharing a non-zero group cut each other off, like open and closed hi-hats. */
  chokeGroup: number;
  /** Plays to the end, however long it is held. */
  oneShot: boolean;
  /** Repeats its part while it is held. Does nothing with `oneShot`. */
  loop?: boolean;
  /** Plays its part from the end to the start. */
  reversed?: boolean;
  /** Plays the part so loud that its loudest moment is as loud as a pad can be. The sound itself stays as it is. */
  normalised?: boolean;
  /** Seconds, seconds and Hz, instead of what the sampler has for all its pads. */
  attack?: number;
  release?: number;
  tone?: number;
  /** CSS hex colour, only to look at. */
  color?: string;
}

export type ParamValue = number | string | boolean;

export interface Effect {
  id: Id;
  /** Id in the effect registry. Unknown types are kept, shown as unavailable, and pass sound through. */
  type: string;
  bypass: boolean;
  params: Record<string, ParamValue>;
  /** Original values where the editor uses different units, limits or choices. */
  importedParams?: Record<string, ParamValue>;
}

export interface AutoPitch {
  /** Name of the tuning preset on the original recording. */
  importedName?: string;
  bypass: boolean;
  /** Tonic, 0 = C .. 11 = B. */
  tonic: number;
  /** Semitones above the tonic that belong to the scale, sorted, starting at 0. */
  scale: number[];
  /** 0 = natural and slow, 1 = instant and hard. */
  strength: number;
  mix: number;
  // Without what follows it sounds as it did before there was any of it.
  /** How it goes after the notes. 'tight' is fast and firm, 'gentle' only corrects notes that are clearly off. */
  way?: 'natural' | 'tight' | 'gentle';
  /** How much of the voice's own vibrato stays, 0..1. */
  vibrato?: number;
  /** Up to two more voices, some steps of the scale above or below. */
  voices?: TuningVoice[];
  /** The same line an octave higher or lower. */
  octave?: { up: boolean; level: number };
  /** Semitones that the size of the voice moves without its pitch: below 0 is a bigger singer. */
  formant?: number;
  /** Effects that belong to the character, after the tuning. */
  colour?: { type: string; params: Record<string, ParamValue> }[];
  /** Which character all this came from. Only for showing it; the sound is in the settings. */
  character?: string;
  /** What the track had before its first character, null for no tuning at all. Only there while it has one. */
  before?: Omit<AutoPitch, 'character' | 'before'> | null;
}

export interface TuningVoice {
  /**
   * Steps of the scale, -12..12. Two make a third. Unless the scale has seven notes, they are those of a major scale,
   * moved to the nearest note of this one.
   */
  interval: number;
  level: number;
  /** -1..1 */
  pan: number;
}

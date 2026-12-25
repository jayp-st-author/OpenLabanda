/** Keys, scales, chords, arpeggios and note lengths. Pure music theory; nothing here knows the screen. */
import type { Note } from '../../model/types.ts';
import { MIN_LENGTH, sortNotes } from '../../model/ops.ts';
import { KEYS } from '../music.ts';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const mod12 = (n: number): number => ((n % 12) + 12) % 12;
export const pitchClass = (pitch: number): string => NOTE_NAMES[mod12(pitch)]!;
/** Middle C (60) is C4. */
export const noteName = (pitch: number): string => `${pitchClass(pitch)}${Math.floor(pitch / 12) - 1}`;
export const isBlackKey = (pitch: number): boolean => [1, 3, 6, 8, 10].includes(mod12(pitch));

// --- Scales ---------------------------------------------------------------------------------

export const SCALES = [
  { id: 'major', name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'minor', name: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'harmonic-minor', name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'melodic-minor', name: 'Melodic minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'phrygian', name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { id: 'lydian', name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: 'mixolydian', name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: 'major-pentatonic', name: 'Major pentatonic', steps: [0, 2, 4, 7, 9] },
  { id: 'minor-pentatonic', name: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { id: 'blues', name: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
  { id: 'chromatic', name: 'Every note', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
] as const;

export const scaleById = (id: string): readonly number[] => (SCALES.find((s) => s.id === id) ?? SCALES[0]).steps;

/** The named scale with exactly these steps, or null for one the user made. */
export const scaleName = (steps: readonly number[]): string | null => (
  SCALES.find((s) => s.steps.length === steps.length && s.steps.every((n, i) => n === steps[i]))?.id ?? null
);

const NATURALS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "F#m" to { tonic: 6, scale: 'minor' }. */
export function parseKey(key: string | null): { tonic: number; scale: 'major' | 'minor' } | null {
  const m = /^\s*([A-G])([#b♯♭]?)\s*(?:(m|min(?:or)?)|maj(?:or)?)?\s*$/i.exec(key ?? '');
  if (!m) return null;
  const natural = NATURALS[m[1]!.toUpperCase()]!;
  const shift = m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0;
  return { tonic: mod12(natural + shift), scale: m[3] ? 'minor' : 'major' };
}

const MAJOR = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR = ['C', 'C#', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'G#', 'A', 'B♭', 'B'];
export const tonics = (scale: string | null) => scale?.includes('minor') ? MINOR : MAJOR;

export function keyName(key: string): string {
  const found = parseKey(key);
  return found ? tonics(found.scale)[found.tonic]! + (found.scale === 'minor' ? 'm' : '') : key;
}

export function keyOptions(current: string) {
  const selected = keyName(current);
  const options = KEYS.map((key) => {
    const label = keyName(key);
    return { value: label === selected ? current : key, label };
  });
  if (current && !options.some((o) => o.value === current)) options.unshift({ value: current, label: selected });
  return options;
}

export const inScale = (pitch: number, tonic: number, steps: readonly number[]): boolean => steps.includes(mod12(pitch - tonic));

/** The nearest pitch in the scale; a tie goes down. */
export function toScale(pitch: number, tonic: number, steps: readonly number[]): number {
  for (let d = 0; d < 12; d++) {
    if (pitch - d >= 0 && inScale(pitch - d, tonic, steps)) return pitch - d;
    if (pitch + d <= 127 && inScale(pitch + d, tonic, steps)) return pitch + d;
  }
  return pitch;
}

// --- Chords ---------------------------------------------------------------------------------

export const CHORDS = [
  { id: 'maj', name: 'Major', suffix: '', steps: [0, 4, 7] },
  { id: 'min', name: 'Minor', suffix: 'm', steps: [0, 3, 7] },
  { id: '7', name: 'Seventh', suffix: '7', steps: [0, 4, 7, 10] },
  { id: 'maj7', name: 'Major seventh', suffix: 'maj7', steps: [0, 4, 7, 11] },
  { id: 'm7', name: 'Minor seventh', suffix: 'm7', steps: [0, 3, 7, 10] },
  { id: 'sus2', name: 'Suspended second', suffix: 'sus2', steps: [0, 2, 7] },
  { id: 'sus4', name: 'Suspended fourth', suffix: 'sus4', steps: [0, 5, 7] },
  { id: 'dim', name: 'Diminished', suffix: 'dim', steps: [0, 3, 6] },
  { id: 'aug', name: 'Augmented', suffix: 'aug', steps: [0, 4, 8] },
] as const;

export const chordById = (id: string): readonly number[] => (CHORDS.find((c) => c.id === id) ?? CHORDS[0]).steps;

/** The names of the chords that are held at the same time, in order: "Am", "F". What has no name is left out. */
export function chordNames(notes: readonly Note[]): string[] {
  const names: string[] = [];
  const sorted = sortNotes(notes);
  for (let i = 0; i < sorted.length; i++) {
    // Once every note that begins here has begun; strings are struck one after the other.
    const at = sorted[i]!.start + 0.1;
    if (sorted[i + 1] && sorted[i + 1]!.start < at) continue;
    const held = sorted.filter((n) => n.start <= at && n.start + n.duration > at).map((n) => n.pitch).sort((a, b) => a - b);
    const classes = new Set(held.map(mod12));
    const named = held.flatMap((root) => CHORDS.filter((c) => c.steps.length === classes.size && c.steps.every((s) => classes.has(mod12(root + s))))
      .map((c) => tonics(c.steps[1] === 3 ? 'minor' : 'major')[mod12(root)]! + c.suffix));
    if (named[0] && named[0] !== names.at(-1)) names.push(named[0]);
  }
  return names;
}

/** The triad on each note of a seven-note scale, e.g. C, Dm, Em, F, G, Am, Bdim in C major. */
export function diatonicChords(tonic: number, steps: readonly number[]): { name: string; root: number; steps: number[] }[] {
  if (steps.length !== 7) return [];
  const first = tonics(scaleName(steps))[mod12(tonic)]![0]!;
  const letters = 'CDEFGAB';
  return steps.map((step, i) => {
    const above = (n: number) => steps[(i + n) % 7]! + (i + n >= 7 ? 12 : 0) - step;
    const chord = [0, above(2), above(4)];
    const kind = CHORDS.find((c) => c.steps.length === 3 && c.steps.every((s, j) => s === chord[j]));
    const root = mod12(tonic + step);
    // Each degree has its own letter, e.g. G♭ rather than F# in B♭ minor.
    const letter = letters[(letters.indexOf(first) + i) % 7]!;
    const shift = mod12(root - NATURALS[letter]!);
    const name = shift === 0 ? letter : shift === 1 ? letter + '#' : shift === 11 ? letter + '♭' : pitchClass(root);
    return { name: name + (kind?.suffix ?? '*'), root, steps: chord };
  });
}

/** The scale of a song's key, or null without one. */
export function keyScale(key: string | null): { tonic: number; steps: readonly number[] } | null {
  const found = parseKey(key);
  return found && { tonic: found.tonic, steps: scaleById(found.scale) };
}

export const LIVE_CHORDS = [
  { value: 'off', label: 'Off' }, { value: 'key', label: 'In key' }, { value: 'maj', label: 'Major' }, { value: 'min', label: 'Minor' },
  { value: 'sus4', label: 'Sus4' }, { value: 'dim', label: 'Diminished' }, { value: 'power', label: 'Power' },
] as const;
export type LiveChord = (typeof LIVE_CHORDS)[number]['value'];
export const CHORD_SIZES = [{ value: 'triad', label: 'Triad' }, { value: '7', label: '7th' }, { value: '9', label: '9th' }] as const;
export type ChordSize = (typeof CHORD_SIZES)[number]['value'];
/** Each ends with its seventh and ninth. */
const STACKS = { maj: [0, 4, 7, 11, 14], min: [0, 3, 7, 10, 14], sus4: [0, 5, 7, 10, 14], dim: [0, 3, 6, 9, 14], power: [0, 7, 10, 14] };

/**
 * What one key plays, from the bottom up. In key, a key of the scale plays the chord on that step, and any other key
 * that of its nearest neighbour in the scale.
 */
export function liveChord(pitch: number, chord: LiveChord, size: ChordSize, key: ReturnType<typeof keyScale>): number[] {
  if (chord === 'off' || (chord === 'key' && !key)) return [pitch];
  const more = CHORD_SIZES.findIndex((s) => s.value === size);
  let notes: number[];
  if (chord === 'key') {
    const { tonic, steps } = key!;
    const root = toScale(pitch, tonic, steps);
    const degree = steps.indexOf(mod12(root - tonic));
    const above = (n: number) => steps[(degree + n) % steps.length]! + 12 * Math.floor((degree + n) / steps.length) - steps[degree]!;
    notes = Array.from({ length: 3 + more }, (_, i) => root + above(2 * i));
  } else notes = STACKS[chord].slice(0, STACKS[chord].length - 2 + more).map((s) => pitch + s);
  return notes.filter((p) => p <= 127);
}

/** Build a chord upward from every note, skipping pitches already there. */
export function stampChord(notes: readonly Note[], steps: readonly number[]): Note[] {
  const seen = new Set<string>();
  return notes.flatMap((n) => steps.map((s) => ({ ...n, pitch: n.pitch + s }))).filter((n) => {
    const key = `${n.start}:${n.pitch}`;
    if (n.pitch > 127 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- Arpeggios ------------------------------------------------------------------------------

export const ARP_PATTERNS = [
  { value: 'up', label: 'Up' }, { value: 'down', label: 'Down' }, { value: 'up-down', label: 'Up, then down' },
  { value: 'down-up', label: 'Down, then up' }, { value: 'random', label: 'Random' },
] as const;
export type ArpPattern = (typeof ARP_PATTERNS)[number]['value'];

export interface ArpOptions {
  pattern: ArpPattern;
  /** Seconds between notes. */
  rate: number;
  /** Note length as a share of `rate`. */
  length: number;
  /** 0..1; delays every second note by up to a third of `rate`, like Quantize. */
  swing: number;
}

/** The note of a chord that step `i` of an arpeggio plays, counted from its first. */
export function arpNote<T extends { pitch: number }>(chord: readonly T[], pattern: ArpPattern, i: number, random: () => number = Math.random): T {
  const up = [...chord].sort((a, b) => a.pitch - b.pitch);
  if (pattern === 'random') return up[Math.floor(random() * up.length)]!;
  const down = up.toReversed();
  const order = pattern === 'down' ? down
    : pattern === 'up-down' ? [...up, ...down.slice(1, -1)]
      : pattern === 'down-up' ? [...down, ...up.slice(1, -1)] : up;
  return order[i % order.length]!;
}
/** When step `i` comes, in seconds from step 0. */
export const arpTime = (i: number, { rate, swing }: Pick<ArpOptions, 'rate' | 'swing'>): number => (i + (i % 2 ? swing / 3 : 0)) * rate;

/** Play each chord one note at a time for as long as it was held. Single notes repeat. */
export function arpeggiate(notes: readonly Note[], options: ArpOptions, random: () => number = Math.random): Note[] {
  const { pattern, rate, length } = options;
  const chords: Note[][] = [];
  for (const n of sortNotes(notes)) {
    const chord = chords.at(-1);
    // Played chords are never perfectly together; 30 ms still counts as one.
    if (chord && n.start - chord[0]!.start < Math.min(0.03, rate / 2)) chord.push(n);
    else chords.push([n]);
  }
  return chords.flatMap((chord) => {
    const start = chord[0]!.start;
    const end = Math.max(...chord.map((n) => n.start + n.duration));
    const count = Math.max(1, Math.ceil((end - start) / rate - 1e-6));
    return Array.from({ length: count }, (_, i) => (
      { ...arpNote(chord, pattern, i, random), start: start + arpTime(i, options), duration: Math.max(MIN_LENGTH, rate * length) }
    ));
  });
}

// --- Note lengths ---------------------------------------------------------------------------

export const NOTE_LENGTHS = [1, 2, 4, 8, 16, 32, 64].flatMap((n) => [
  { value: `1/${n}`, label: `1/${n}` }, { value: `1/${n}T`, label: `1/${n} triplet` },
]);

/** Seconds of "1/16" or "1/16T" at a tempo; 0 for anything else, which means no snapping. */
export function noteLength(id: string, bpm: number): number {
  const m = /^1\/(\d+)(T?)$/.exec(id);
  return m ? (240 / bpm / Number(m[1])) * (m[2] ? 2 / 3 : 1) : 0;
}

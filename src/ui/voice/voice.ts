/** Voice training without its screen: what counts as sung, voice types, warm-ups, and the times of breathing. */
import { create } from 'zustand';
import { detectPitch } from '../../analysis/index.ts';
import { plural } from '../format.ts';

// --- Your range -----------------------------------------------------------------------------

/** What people sing, as note numbers: C2 to C7. Below it is mostly the hum of the mains. */
const LOWEST = 36;
const HIGHEST = 96;
/** The least level that counts as singing, about -50 dB. Microphones differ: lower it if quiet notes are missed. */
const QUIET = 0.003;

/** The note being sung, with its fraction, or null when nothing clear is. */
export function sungNote(frame: Float32Array, rate: number): number | null {
  let power = 0;
  for (const v of frame) power += v * v / frame.length;
  if (Math.sqrt(power) < QUIET) return null;
  const pitch = detectPitch(frame, rate);
  if (!pitch || pitch.clarity < 0.8) return null;
  const note = 69 + 12 * Math.log2(pitch.hz / 440);
  return note >= LOWEST && note <= HIGHEST ? note : null;
}

/**
 * Whether the sound itself says that a note heard in it is not a wrong octave or twelfth. Taken for too high, the true
 * note leaves partials at halves and thirds of the frequency; taken for too low, the note has only every second or
 * third of its own.
 */
export function isSure(frame: Float32Array, rate: number, note: number): boolean {
  const hz = 440 * 2 ** ((note - 69) / 12);
  const power = (times: number): number => {
    let re = 0, im = 0;
    for (let i = 0; i < frame.length; i++) {
      const v = frame[i]! * (1 - Math.cos((2 * Math.PI * i) / frame.length)), turn = (2 * Math.PI * hz * times * i) / rate;
      re += v * Math.cos(turn);
      im += v * Math.sin(turn);
    }
    return re * re + im * im;
  };
  const own = [1, 2, 3, 4, 5, 6].map(power);
  const sum = (powers: number[]) => powers.reduce((a, v) => a + v, 0);
  const without = (n: number) => sum(own.filter((_, i) => (i + 1) % n));
  const all = sum(own);
  // The detector goes up an octave when less than about 1.5 % of the power says otherwise.
  return [1 / 3, 1 / 2, 2 / 3, 3 / 2].every((t) => power(t) < 0.001 * all) && without(2) > 0.01 * all && without(3) > 0.01 * all;
}

/** Seconds a note has to be held, and for how long a reading may be missing within one breath. */
const HELD = 0.4;
const BREAK = 0.2;
/** The hum of the mains, 100 and 120 Hz, as notes. That of 50 and 60 Hz is below the lowest note anyway. */
const HUMS = [100, 120].map((hz) => 69 + 12 * Math.log2(hz / 440));
const isHum = (note: number): boolean => HUMS.some((h) => Math.abs(note - h) < 0.06);
/** Semitones from what was held that are a step to the next note, and more than anybody glides between two readings. */
const STEP = 4;
const LEAP = 7;

export interface Range { low: number; high: number }

/**
 * Takes one reading after the other, with its time in seconds and whether its octave is sure, and gives the lowest and
 * highest note held so far. A note is held while all readings stay within 50 cents of their middle. One that is an
 * octave or a twelfth from a held note may be a mistake of the detector: it counts only when it is sure, or when the
 * voice came there from the range without a leap.
 */
export function rangeFinder() {
  let found: Range | null = null;
  /** Whether a sure note is in what was found. */
  let proven = false;
  const counted = new Set<number>();
  let held: { at: number; note: number; sure: boolean }[] = [];
  let last = { at: -Infinity, note: 0 };
  // About the notes since the last breath or leap.
  let linked = false;
  let doubtful = false;
  const isOctaveOff = (note: number) => [...counted].some((c) => [12, 19, 24].some((o) => Math.abs(Math.abs(note - c) - o) <= 1));
  return (note: number | null, at: number, sure = false): Range | null => {
    if (note === null) { held = []; return found; }
    const breath = at - last.at > BREAK;
    if (breath) held = [];
    if (breath || Math.abs(note - last.note) > LEAP) linked = doubtful = false;
    last = { at, note };
    // ponytail: a wrong octave that begins within a step of the range passes as linked; only the sound could tell.
    if (found && !isHum(note) && note >= found.low - STEP && note <= found.high + STEP) { linked = true; doubtful = false; }
    // It stays in doubt while it glides on from there.
    if (!linked && isOctaveOff(note)) doubtful = true;
    held.push({ at, note, sure });
    while (held.length > 1 && at - held[1]!.at >= HELD) held.shift();
    const notes = held.map((h) => h.note);
    const [low, high] = [Math.min(...notes), Math.max(...notes)];
    if (at - held[0]!.at < HELD || high - low > 1) return found;
    const most = (is: (h: typeof held[number]) => boolean) => held.filter(is).length > held.length / 2;
    // No voice stays within a few cents of the mains for so long. Most readings, because the one where a voice begins is off.
    if (most((h) => isHum(h.note))) return found;
    const certain = most((h) => h.sure);
    if (doubtful && !certain) return found;
    const middle = Math.round((low + high) / 2);
    // The first note was the wrong one, when it was in doubt and this one isn't.
    if (certain && !proven && found && found.high - found.low < 3 && !linked && isOctaveOff(middle)) { found = null; counted.clear(); }
    proven ||= certain;
    linked = true;
    doubtful = false;
    counted.add(middle);
    if (!found || middle < found.low || middle > found.high) found = { low: Math.min(middle, found?.low ?? middle), high: Math.max(middle, found?.high ?? middle) };
    return found;
  };
}

/** Where these voices usually sing, as choirs are divided. Each is two octaves. */
const VOICES = [
  { name: 'Bass', low: 40 }, { name: 'Baritone', low: 45 }, { name: 'Tenor', low: 48 },
  { name: 'Alto', low: 53 }, { name: 'Mezzo-soprano', low: 57 }, { name: 'Soprano', low: 60 },
];
/** The voice that shares most notes with a range, or two when they share as many. The one whose middle is nearer comes first. */
export function closestVoices({ low, high }: Range): string[] {
  const all = VOICES.map((v) => ({
    name: v.name, shared: Math.max(0, Math.min(high, v.low + 24) - Math.max(low, v.low)), away: Math.abs((low + high) / 2 - v.low - 12),
  }));
  const most = Math.max(...all.map((v) => v.shared));
  return all.filter((v) => v.shared === most).sort((a, b) => a.away - b.away).slice(0, 2).map((v) => v.name);
}

export function sizeOf({ low, high }: Range): string {
  const octaves = Math.floor((high - low) / 12), rest = (high - low) % 12;
  return [octaves && plural(octaves, 'octave'), (rest || !octaves) && plural(rest, 'semitone')].filter(Boolean).join(' and ');
}

export interface Measured extends Range { /** When, in milliseconds. */ at: number }
const KEY = 'openlab:voice';
const KEPT = 10;
const isMeasured = (x: Partial<Measured> | null): x is Measured => (
  Number.isInteger(x?.low) && Number.isInteger(x?.high) && x!.low! >= LOWEST && x!.high! <= HIGHEST && x!.low! < x!.high! && Number.isFinite(x!.at)
);
function saved(): Measured[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(all) ? all.filter(isMeasured).slice(0, KEPT) : [];
  } catch { return []; }
}
/** The last measurements in this browser, the newest first. */
export const useRanges = create<{ ranges: Measured[] }>(() => ({ ranges: saved() }));
export function setRanges(all: Measured[]): void {
  const ranges = all.slice(0, KEPT);
  useRanges.setState({ ranges });
  try { localStorage.setItem(KEY, JSON.stringify(ranges)); } catch { /* Storage can be disabled. */ }
}

// --- Warm-ups -------------------------------------------------------------------------------

/** In semitones above the first note, and beats. With `to` it glides there. */
interface Step { note: number; beats: number; to?: number }
export interface WarmUp { id: string; name: string; about: string; steps: readonly Step[] }
const evenly = (notes: number[], beats: number): Step[] => notes.map((note, i) => ({ note, beats: i === notes.length - 1 ? 2 : beats }));

export const WARM_UPS: readonly WarmUp[] = [
  { id: 'five', name: 'Five-note scale', about: 'Up five notes and back down, on "ah" or "mah".', steps: evenly([0, 2, 4, 5, 7, 5, 4, 2, 0], 0.5) },
  { id: 'arpeggio', name: 'Major arpeggio', about: 'The notes of a chord up to the octave and back, light and even.', steps: evenly([0, 4, 7, 12, 7, 4, 0], 0.5) },
  { id: 'glide', name: 'Octave glide', about: 'Slide up an octave and back like a siren, on "oo" or a hum.', steps: [{ note: 0, beats: 1 }, { note: 0, beats: 2, to: 12 }, { note: 12, beats: 1 }, { note: 12, beats: 2, to: 0 }, { note: 0, beats: 1 }] },
  { id: 'thirds', name: 'Descending thirds', about: 'Small steps down in pairs, each note clearly apart.', steps: evenly([7, 4, 5, 2, 4, 0], 0.5) },
  { id: 'long', name: 'Long note', about: 'One note, held as evenly as you can.', steps: [{ note: 0, beats: 8 }] },
];
export const TEMPOS = { slow: 60, normal: 84, fast: 112 };
export type Tempo = keyof typeof TEMPOS;
/** For who hasn't measured a range. */
export const USUAL = { low: { low: 40, high: 64 }, middle: { low: 48, high: 72 }, high: { low: 57, high: 81 } };

export const spanOf = ({ steps }: WarmUp): number => Math.max(...steps.map((s) => Math.max(s.note, s.to ?? 0)));
/** The first note of every round: up a semitone at a time for as long as the whole pattern fits, then back down. */
export function roundsIn(warmUp: WarmUp, { low, high }: Range): number[] {
  const up = Array.from({ length: Math.max(0, high - spanOf(warmUp) - low + 1) }, (_, i) => low + i);
  return [...up, ...up.slice(0, -1).reverse()];
}

/** Beats between rounds, to breathe. */
const REST = 2;
export interface Timed { note: number; to: number; at: number; seconds: number }
/** One round in seconds, with its notes still counted from the first one. */
export function timesOf({ steps }: WarmUp, tempo: Tempo): { notes: Timed[]; seconds: number } {
  const beat = 60 / TEMPOS[tempo];
  let at = 0;
  const notes = steps.map(({ note, beats, to = note }) => {
    const timed = { note, to, at, seconds: beats * beat };
    at += timed.seconds;
    return timed;
  });
  return { notes, seconds: at + REST * beat };
}
/** What should be sung this many seconds into a round, or null between rounds. */
export function noteAt(notes: readonly Timed[], at: number): number | null {
  const n = notes.find((x) => at >= x.at && at < x.at + x.seconds);
  return n ? n.note + (n.to - n.note) * ((at - n.at) / n.seconds) : null;
}

/** Closer than this many cents nobody hears a difference while singing along. */
const CLOSE = 15;
export const isClose = (cents: number): boolean => Math.abs(cents) <= CLOSE;
export const centsWords = (cents: number): string => {
  const c = Math.round(cents);
  return isClose(c) ? `On the note (${c > 0 ? '+' : ''}${c || 0} cents)` : `${Math.abs(c)} cents too ${c < 0 ? 'low' : 'high'}`;
};

// --- Breathing ------------------------------------------------------------------------------

export interface Breath { word: 'In' | 'Hold' | 'Out'; seconds: number }
export const SSS = [12, 15, 18, 21, 24, 27, 30];
/** `sss` is how long the last pattern breathes out. */
export const breathing = (sss: number): { id: string; name: string; steps: Breath[] }[] => [
  { id: 'box', name: 'In 4, hold 4, out 4, hold 4', steps: [{ word: 'In', seconds: 4 }, { word: 'Hold', seconds: 4 }, { word: 'Out', seconds: 4 }, { word: 'Hold', seconds: 4 }] },
  { id: 'long', name: 'In 4, hold 7, out 8', steps: [{ word: 'In', seconds: 4 }, { word: 'Hold', seconds: 7 }, { word: 'Out', seconds: 8 }] },
  { id: 'sss', name: 'In 4, then a long "sss"', steps: [{ word: 'In', seconds: 4 }, { word: 'Out', seconds: sss }] },
];
/** Where in the pattern somebody is after so many seconds: seconds left to count, and how full the lungs are, 0..1. */
export function breathAt(steps: readonly Breath[], elapsed: number): { index: number; left: number; full: number } {
  let at = Math.max(0, elapsed) % steps.reduce((sum, s) => sum + s.seconds, 0);
  let index = 0;
  while (index < steps.length - 1 && at >= steps[index]!.seconds) at -= steps[index++]!.seconds;
  const { word, seconds } = steps[index]!;
  const full = word === 'In' ? at / seconds : word === 'Out' ? 1 - at / seconds : steps[index - 1]?.word === 'In' ? 1 : 0;
  return { index, left: Math.ceil(seconds - at), full };
}

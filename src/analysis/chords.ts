import type { Note } from '../model/types.ts';
import { basicPitch, FRAMES, HOP, LOWEST, PITCHES, RATE, SAMPLES } from './basic-pitch/network.ts';
import { sampleAt, toMono } from './signal.ts';

/** The network hears two seconds at a time and is less good at their edges, so they overlap and this much is left out. */
const EDGE = 15;
const USED = FRAMES - 2 * EDGE;

// The limits below were found by measuring on our own instruments, see test/chords.test.ts. All are likelihoods.
/** A note goes on while it is at least this likely, and for this many rows (0.13 s) after. */
const HOLD = 0.3;
const GAP = 11;
/** Rows a note lasts at least, 0.07 s. */
const LEAST = 6;
/** Where a note might begin, and where it certainly does. In between it is one that swells, or that others shake. */
const BEGIN = 0.5;
const STRUCK = 0.7;
/** How likely the whole of a note has to be: one with a clear beginning, and one without. */
const SURE = 0.35;
const SURE_SOFT = 0.5;
/** Rows within which notes that swell belong together, 0.2 s. */
const TOGETHER = 17;
/** Semitones to the harmonics of a note. */
const OVERTONES = [12, 19, 24, 28, 31, 34, 36];

/** How likely each note sounds, and begins, at every moment: rows of 88, `HOP` samples apart. */
interface Likely { note: Float32Array; onset: Float32Array; rows: number; sides: Float32Array[] }
/** Times in rows. `sure` is how likely it sounds and `start` how likely it begins. */
interface Found { from: number; to: number; pitch: number; sure: number; start: number }

export interface Chords {
  /** Times in seconds. */
  notes: Note[];
  /** 0..1. Below 0.3 the notes are mostly wrong, above 0.6 mostly right. */
  confidence: number;
}

/** All notes of one instrument that plays several at a time. Not for drums or full mixes. */
export function soundToChords(channels: Float32Array[], sampleRate: number, weights: Float32Array, tell?: (fraction: number) => void): Chords {
  const heard = listen(channels, sampleRate, weights, tell);
  const all = joined(follow(heard)), kept = withoutOvertones(all);
  const notes = together(kept.map((n) => timed(heard, n)));
  const loudest = notes.reduce((m, n) => Math.max(m, n.level), 0);
  const seconds = HOP / RATE;
  return {
    notes: notes.map((n) => ({
      start: n.from * seconds, duration: (n.to - n.from) * seconds, pitch: n.pitch, velocity: Math.max(0.1, 0.9 * Math.sqrt(n.level / loudest)),
    })).sort((a, b) => a.start - b.start || a.pitch - b.pitch),
    // Unsure is a sound with much in it that could be a note and probably isn't, or notes that nobody hears beginning.
    confidence: kept.length ? (lasting(kept) / lasting(all)) * (kept.reduce((sum, n) => sum + n.start, 0) / kept.length) : 0,
  };
}

const lasting = (notes: Found[]) => notes.reduce((sum, n) => sum + n.to - n.from, 0);

function listen(channels: Float32Array[], sampleRate: number, weights: Float32Array, tell?: (fraction: number) => void): Likely {
  const sides = channels.slice(0, 2).map((channel) => {
    const { data, rate } = toMono([channel], sampleRate, RATE);
    const step = rate / RATE;
    return step === 1 ? data : new Float32Array(Math.floor(data.length / step)).map((_, i) => sampleAt(data, i * step));
  });
  const sound = sides[1] ? sides[0]!.map((v, i) => (v + (sides[1]![i] ?? 0)) / 2) : sides[0] ?? new Float32Array(0);
  const rows = Math.ceil(sound.length / HOP);
  const note = new Float32Array(rows * PITCHES), onset = new Float32Array(rows * PITCHES);
  // The network turns every two seconds up to the same level, so without this it hears notes in the hiss between them.
  const loudest = sound.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const hear = basicPitch(weights);
  const part = new Float32Array(SAMPLES);
  for (let row = 0; row < rows; row += USED) {
    const from = (row - EDGE) * HOP;
    part.fill(0);
    part.set(sound.subarray(Math.max(0, from), from + SAMPLES), Math.max(0, -from));
    if (part.some((v) => Math.abs(v) > Math.max(1e-4, 0.02 * loudest))) {
      const heard = hear(part);
      const end = (Math.min(USED, rows - row) + EDGE) * PITCHES;
      note.set(heard.note.subarray(EDGE * PITCHES, end), row * PITCHES);
      onset.set(heard.onset.subarray(EDGE * PITCHES, end), row * PITCHES);
    }
    tell?.(Math.min(1, (row + USED) / rows));
  }
  return { note, onset, rows, sides };
}

/** Follows every note from where it begins to where it is no longer likely. */
function follow({ note, onset, rows }: Likely): Found[] {
  const left = note.slice();
  const found: Found[] = [];
  const add = (from: number, to: number, p: number) => {
    // What a note a semitone away takes from this one is the same sound.
    for (let r = from; r < to; r++) left.fill(0, r * PITCHES + Math.max(0, p - 1), r * PITCHES + Math.min(PITCHES, p + 2));
    if (to - from < LEAST) return;
    let sum = 0, start = 0;
    for (let r = from; r < to; r++) sum += note[r * PITCHES + p]!;
    for (let r = Math.max(0, from - 2); r < Math.min(rows, from + 3); r++) start = Math.max(start, onset[r * PITCHES + p]!);
    found.push({ from, to, pitch: p + LOWEST, sure: sum / (to - from), start });
  };
  /** Where the note that sounds at a row is over, in one direction. */
  const over = (r: number, p: number, step: 1 | -1) => {
    let last = r;
    for (let i = r + step; i >= 0 && i < rows && Math.abs(i - last) <= GAP; i += step) if (left[i * PITCHES + p]! >= HOLD) last = i;
    return last;
  };

  // From the end, so that a note is over where the next one on its pitch begins.
  for (let r = rows - 2; r > 0; r--) {
    for (let p = PITCHES - 1; p >= 0; p--) {
      const i = r * PITCHES + p, v = onset[i]!;
      if (v < BEGIN || v <= onset[i - PITCHES]! || v < onset[i + PITCHES]!) continue;
      // Another note that begins shakes the ones that go on. To be struck again takes more.
      if (v < STRUCK && r > 4 && Math.min(note[i - 2 * PITCHES]!, note[i - 3 * PITCHES]!, note[i - 4 * PITCHES]!) > HOLD) continue;
      const to = over(r, p, 1) + 1;
      if (to - r >= LEAST) add(r, to, p);
    }
  }
  // Then what nobody heard beginning, the most likely first.
  const rest = Array.from(left.keys()).filter((i) => left[i]! > HOLD).sort((a, b) => left[b]! - left[a]!);
  for (const i of rest) {
    if (left[i]! <= HOLD) continue;
    const r = Math.floor(i / PITCHES), p = i % PITCHES;
    add(over(r, p, -1), over(r, p, 1) + 1, p);
  }
  return found.sort((a, b) => a.from - b.from || a.pitch - b.pitch);
}

/** Puts together what is one note with a short doubt in it. */
function joined(found: Found[]): Found[] {
  const whole: Found[] = [];
  const latest = new Map<number, Found>();
  for (const n of found) {
    const before = latest.get(n.pitch);
    if (before && n.start < STRUCK && n.from - before.to <= GAP) {
      const [a, b] = [before.to - before.from, n.to - n.from];
      before.sure = (before.sure * a + n.sure * b) / (a + b);
      before.to = n.to;
    } else {
      whole.push(n);
      latest.set(n.pitch, n);
    }
  }
  return whole;
}

/** Leaves out what is unlikely, and more so where it could be an overtone of a note below. */
function withoutOvertones(found: Found[]): Found[] {
  return found.filter((n) => n.sure >= (n.start < STRUCK ? SURE_SOFT : SURE) && (3 * n.sure + n.start >= 2.05 || !found.some((low) => (
    OVERTONES.includes(n.pitch - low.pitch) && low.sure > n.sure && Math.min(low.to, n.to) - Math.max(low.from, n.from) > 0.5 * (n.to - n.from)))));
}

/** How loud a note is, and where one that swells begins: the network only notices once it is well under way. */
function timed({ sides, rows }: Likely, n: Found): Found & { level: number } {
  const hz = 440 * 2 ** ((n.pitch - 69) / 12);
  // Each side by itself: together, the voices of a wide sound cancel each other out now and then.
  const level = (r: number) => sides.reduce((sum, side) => sum + loudness(side, r * HOP, hz) + loudness(side, r * HOP, 2 * hz), 0);
  const after = Array.from({ length: Math.min(12, rows - n.from) }, (_, i) => level(n.from + i));
  const top = Math.max(...after);
  if (n.start >= STRUCK) return { ...n, level: top };
  // Up to 0.3 s earlier, back from its loudest moment to where it rises from what was there before.
  const first = Math.max(0, n.from - 26);
  const all = [...Array.from({ length: n.from - first }, (_, i) => level(first + i)), ...after];
  const low = Math.min(...all.slice(0, n.from - first + 1));
  let from = all.lastIndexOf(top);
  while (from > 0 && all[from - 1]! > low + 0.03 * (top - low)) from--;
  return { ...n, from: Math.min(first + from, n.to - LEAST), level: top };
}

/** Notes that swell up at nearly the same time were begun together; the quicker ones only show it sooner. */
function together<T extends Found>(notes: T[]): T[] {
  let first = -Infinity;
  return notes.toSorted((a, b) => a.from - b.from).map((n) => {
    if (n.start >= STRUCK) return n;
    if (n.from - first > TOGETHER) first = n.from;
    return { ...n, from: first };
  });
}

const REACH = 900;
const WINDOW = new Float64Array(2 * REACH).map((_, i) => 1 - Math.cos((Math.PI * i) / REACH));

/** How loud one frequency is around a place in the sound, seen through a Hann window of 80 ms. */
function loudness(sound: Float32Array, middle: number, hz: number): number {
  const c = Math.cos((2 * Math.PI * hz) / RATE), s = Math.sin((2 * Math.PI * hz) / RATE), first = middle - REACH;
  // A hand that turns a little with each sample, instead of a sine and a cosine each time.
  let x = 1, y = 0, re = 0, im = 0;
  for (let i = Math.max(0, -first), end = Math.min(2 * REACH, sound.length - first); i < end; i++) {
    const v = sound[first + i]! * WINDOW[i]!;
    re += v * x;
    im += v * y;
    const next = x * c - y * s;
    y = x * s + y * c;
    x = next;
  }
  return Math.hypot(re, im) / REACH;
}

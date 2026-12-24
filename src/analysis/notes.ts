import { measurePitch } from './pitch.ts';
import { hzToMidi, toMono, tuning } from './signal.ts';

/** Like the project's `Note`, but counted in beats: multiply by 60 / bpm for the seconds a `Note` wants. */
export interface BeatNote {
  start: number;
  length: number;
  /** MIDI note number. */
  pitch: number;
  /** 0..1 */
  velocity: number;
}

export interface NoteOptions {
  bpm: number;
  /** Shortest note to keep, in beats. */
  minNote?: number;
  /** As in `Project.key`. A pitch between two notes then goes to the one in the key. */
  key?: string | null;
}

/** Seconds between measurements, and how much sound each one hears. The second reaches down to 31 Hz. */
const HOP = 0.01;
const FRAME = 0.065;
const CLEAR = 0.8;
/** Semitones times moments that a new note has to explain better than the old one before it counts. */
const CHANGE = 5;
/** Semitones per second at which a pitch counts half, being on its way somewhere. */
const GLIDE = 5;

/** The notes of a single melody, sung, hummed or played. Chords and full mixes don't work. */
export function soundToNotes(channels: Float32Array[], sampleRate: number, options: NoteOptions): BeatNote[] {
  const { bpm, minNote = 0.125 } = options;
  if (!(bpm > 0 && Number.isFinite(bpm))) throw new Error('Set the tempo of the song first, so the notes can be placed in beats.');
  const { notes } = listen(channels, sampleRate, (0.75 * minNote * 60) / bpm, options.key);
  const loudest = notes.reduce((m, n) => Math.max(m, n.level), 0);
  return notes.map((n) => ({
    start: (n.from * HOP * bpm) / 60,
    length: ((n.to - n.from) * HOP * bpm) / 60,
    pitch: n.pitch,
    velocity: Math.max(0.1, 0.9 * Math.sqrt(n.level / loudest)),
  }));
}

/** What someone sang, for editing it note by note. Times in seconds. */
export interface Sung {
  /** Seconds between the pitches; the first is half of that into the sound. */
  hop: number;
  /** As MIDI note numbers with decimals; NaN where there is no clear pitch. */
  pitch: Float32Array;
  notes: { start: number; end: number }[];
  /** False when much of the sound has no clear pitch, as with chords and full mixes. */
  single: boolean;
}

export function soundToSung(channels: Float32Array[], sampleRate: number): Sung {
  const { notes, pitch, level, gate } = listen(channels, sampleRate, 0.06);
  // Breaths and consonants have no pitch either, but they are quiet.
  const loud = pitch.filter((_, f) => level[f]! > 6 * gate);
  return {
    hop: HOP, pitch: Float32Array.from(pitch),
    notes: notes.map(({ from, to }) => ({ start: from * HOP, end: to * HOP })),
    single: loud.filter((p) => !Number.isNaN(p)).length >= 0.7 * loud.length,
  };
}

/** The pitch in the middle of what is sung between two times, which vibrato and slides don't move. Null without a clear pitch. */
export function middlePitch({ hop, pitch }: Pick<Sung, 'hop' | 'pitch'>, start: number, end: number): number | null {
  const heard = pitch.slice(Math.max(0, Math.round(start / hop)), Math.max(0, Math.round(end / hop))).filter((p) => !Number.isNaN(p)).sort();
  // The middle half, averaged: steadier than the one in the middle.
  const half = heard.subarray(Math.floor(heard.length / 4), Math.ceil(heard.length * 0.75));
  return half.length ? half.reduce((a, b) => a + b, 0) / half.length : null;
}

/** Pitch and level every `HOP` seconds, and the notes in them as places in that list. `shortest` in seconds. */
function listen(channels: Float32Array[], sampleRate: number, shortest: number, key?: string | null) {
  const { data, rate } = toMono(channels, sampleRate, 11025);
  const size = Math.ceil(FRAME * rate);
  const count = data.length < size / 2 ? 0 : Math.floor(data.length / rate / HOP);

  const level = new Float64Array(count).map((_, f) => loudness(data, Math.round((f + 0.5) * HOP * rate), Math.round(0.0125 * rate)));
  const loud = Float64Array.from(level).sort()[Math.floor(count * 0.95)] ?? 0;
  // Relative to the recording's own level, so a quiet one works as well as a loud one.
  const gate = Math.max(1e-5, loud * 0.04);
  const pitch = new Float64Array(count).fill(NaN);
  const frame = new Float32Array(size);
  for (let f = 0; f < count; f++) {
    if (level[f]! < gate) continue;
    const from = Math.round((f + 0.5) * HOP * rate - size / 2);
    for (let i = 0; i < size; i++) frame[i] = data[from + i] ?? 0;
    const heard = measurePitch(frame, rate, 20000);
    if (heard && heard.clarity >= CLEAR) pitch[f] = hzToMidi(heard.hz);
  }

  const starts = attacks(pitch, level);
  const path = follow(pitch, starts, allowed(key));
  const found: { from: number; to: number; pitch: number; level: number }[] = [];
  for (let from = 0; from < count; from++) {
    if (Number.isNaN(pitch[from]!)) continue;
    let to = from + 1;
    while (to < count && path[to] === path[from] && !starts[to]) to++;
    let last = to;
    while (Number.isNaN(pitch[last - 1]!)) last--;
    found.push({ from, to: last, pitch: path[from]!, level: Math.max(...level.subarray(from, last)) });
    from = to - 1;
  }

  const kept = found.filter((n) => (n.to - n.from) * HOP >= Math.max(0.04, shortest));
  const notes = kept.map((n, i) => {
    // A pitch is only clear once it fills most of the frame; the sound itself begins a little earlier.
    const earliest = Math.max(kept[i - 1]?.to ?? 0, n.from - 4);
    let from = n.from;
    while (from > earliest && level[from - 1]! > n.level * 0.3) from--;
    return { ...n, from };
  });
  return { notes, pitch, level, gate };
}

function loudness(data: Float32Array, middle: number, reach: number): number {
  let sum = 0;
  for (let i = Math.max(0, middle - reach); i < Math.min(data.length, middle + reach); i++) sum += data[i]! ** 2;
  return Math.sqrt(sum / (2 * reach));
}

/**
 * Where a note begins even if the pitch stays the same: after 40 ms without a pitch (a breath, a consonant,
 * silence; anything shorter is a flaw in the measurement), or where a sound that had faded suddenly doubles.
 */
function attacks(pitch: Float64Array, level: Float64Array): Uint8Array {
  const starts = new Uint8Array(pitch.length);
  let quiet = 0, latest = 0;
  for (let f = 0; f < pitch.length; f++) {
    if (Number.isNaN(pitch[f]!)) {
      quiet++;
      continue;
    }
    if (quiet >= 4) starts[latest = f] = 1;
    quiet = 0;
    if (f - latest < 5) continue;
    const before = level.subarray(Math.max(latest, f - 50), f);
    let low = before.length - 1;
    for (let i = low; i >= before.length - 5; i--) if (before[i]! < before[low]!) low = i;
    // It has to have been louder before that, or this is one note swelling.
    if (level[f]! > 2 * before[low]! && Math.max(...before.subarray(0, low)) > 1.5 * before[low]!) starts[latest = f] = 1;
  }
  return starts;
}

/** The notes of a key by pitch class; every note when there is none. Minor has both its sevenths. */
function allowed(key: string | null | undefined): (pitch: number) => boolean {
  const parts = /^([A-G])([#b]?)(m?)$/.exec(key ?? '');
  if (!parts) return () => true;
  const tonic = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[parts[1]!]! + (parts[2] === '#' ? 1 : parts[2] === 'b' ? -1 : 0);
  const steps = parts[3] ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11];
  return (pitch) => steps.includes((pitch - tonic + 12) % 12);
}

/**
 * The note meant at every moment: the path that stays close to the pitch with as few changes as possible.
 * Vibrato comes back before a change pays off, and a slide goes by too fast to rest on the notes between.
 */
function follow(pitch: Float64Array, starts: Uint8Array, inKey: (pitch: number) => boolean): Int16Array {
  const path = new Int16Array(pitch.length);
  const clear = pitch.filter((p) => !Number.isNaN(p));
  if (!clear.length) return path;
  // Someone singing alone is often a little flat or sharp throughout. Averaged over a turn of vibrato,
  // which otherwise spends most of its time away from its note.
  const level = clear.map((_, i) => {
    const near = clear.subarray(Math.max(0, i - 9), i + 10);
    return near.reduce((a, b) => a + b, 0) / near.length;
  });
  const off = tuning(level, new Float64Array(level.length).fill(1));
  const [lowest, highest] = clear.reduce(([a, b], p) => [Math.min(a, p), Math.max(b, p)], [Infinity, -Infinity]);
  const base = Math.floor(lowest) - 1, states = Math.ceil(highest) + 2 - base;
  let cost = new Float64Array(states), next = new Float64Array(states);
  const cameFrom = new Int16Array(pitch.length * states);
  for (let f = 0; f < pitch.length; f++) {
    let cheapest = 0;
    for (let s = 1; s < states; s++) if (cost[s]! < cost[cheapest]!) cheapest = s;
    const p = pitch[f]! - off;
    const price = starts[f] ? 0 : CHANGE;
    const slope = Math.abs(pitch[f + 2]! - pitch[f - 2]!) / (4 * HOP);
    const weight = 1 / (1 + (Number.isNaN(slope) ? 0 : (slope / GLIDE) ** 2));
    for (let s = 0; s < states; s++) {
      const change = cost[cheapest]! + price < cost[s]!;
      cameFrom[f * states + s] = change ? cheapest : s;
      const miss = Number.isNaN(p) ? 0 : weight * (Math.min(3, Math.abs(p - base - s)) + (inKey(base + s) ? 0 : 0.3));
      next[s] = (change ? cost[cheapest]! + price : cost[s]!) + miss;
    }
    [cost, next] = [next, cost];
  }
  let state = cost.indexOf(Math.min(...cost));
  for (let f = pitch.length - 1; f >= 0; f--) {
    path[f] = base + state;
    state = cameFrom[f * states + state]!;
  }
  return path;
}

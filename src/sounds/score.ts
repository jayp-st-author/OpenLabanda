/**
 * How the loops are written down. A score is a row of words, each a note, a chord or a rest with its length in
 * sixteenths: `A2/4 C3/2 Am7/6! -/4`. Without a length it is as long as the one before.
 *
 *   A2+E3   notes together          !  accent       *  after a note name: outside the scale on purpose
 *   Am7     a chord of the pack     ?  soft         |  bar line, which has to be where a bar ends
 *   -       rest                    .  cut short
 */
import type { Note } from '../model/types.ts';
import { sortNotes } from '../model/ops.ts';
import { NOTE_NAMES, parseKey, scaleById } from '../ui/dock/music.ts';
import { type DrumPattern, drumNotes, drumPatterns } from '../ui/dock/drum-patterns.ts';
import { instrumentById } from '../instruments/registry.ts';
import type { Kind, Loop, Pack } from './types.ts';

const STEP = 0.25;
const mod12 = (n: number): number => ((n % 12) + 12) % 12;

function pitchOf(name: string): number {
  const m = /^([A-G][#b]?)(\d)$/.exec(name);
  if (!m) throw new Error(`"${name}" is not a note.`);
  return parseKey(m[1]!)!.tonic + 12 * (Number(m[2]) + 1);
}

/** `chords` are the pack's own, by name, each written as notes with spaces. A late sixteenth is delayed as in the drum patterns, so that both swing alike. */
export function readScore(score: string, { chords = {}, swing = 0, strum = 0 }: { chords?: Record<string, string>; swing?: number; strum?: number } = {}) {
  const notes: Note[] = [];
  const outside = new Set<number>();
  let step = 0, length = 4;
  const timeOf = (s: number) => (s + (s % 2 === 1 ? swing / 3 : 0)) * STEP;
  for (const word of score.trim().split(/\s+/)) {
    if (word === '|') {
      if (step % 16) throw new Error(`A bar ends after ${step % 16} sixteenths in: ${score}`);
      continue;
    }
    const m = /^([^/!?.]+)(?:\/(\d+))?([!?.]*)$/.exec(word);
    if (!m) throw new Error(`"${word}" can't be read.`);
    const [, what, long, how] = m as unknown as [string, string, string | undefined, string];
    if (long) length = Number(long);
    if (what !== '-') {
      const start = timeOf(step), end = timeOf(step + length);
      // Beats are played a little harder than what is between them.
      const plain = step % 4 === 0 ? 0.8 : step % 2 === 0 ? 0.72 : 0.64;
      const velocity = how.includes('!') ? 0.95 : how.includes('?') ? 0.5 : plain;
      const names = (chords[what] ?? what.replaceAll('+', ' ')).split(' ');
      // A guitar goes down through the strings on the beat and up between the beats.
      if (strum && step % 4) names.reverse();
      names.forEach((name, i) => {
        const pitch = pitchOf(name.replace('*', ''));
        if (name.endsWith('*')) outside.add(mod12(pitch));
        const late = Math.min(i * strum, (end - start) / 2);
        notes.push({ start: start + late, duration: (end - start) * (how.includes('.') ? 0.5 : 1) - late, pitch, velocity });
      });
    }
    step += length;
  }
  if (step % 16) throw new Error(`This is no whole number of bars: ${score}`);
  return { notes: sortNotes(notes), bars: step / 16, outside: [...outside] };
}

/** Rows as in drum-patterns.ts, or the name of a pattern there. */
export type Hits = string | Record<number, string>;
/** Kind, name, instrument or kit, and what it plays. */
type Part = readonly ['Drums' | 'Percussion', string, string, Hits] | readonly [Exclude<Kind, 'Drums' | 'Percussion'>, string, string, string];

export interface PackText {
  name: string;
  genre: string;
  /** More words to find it by. */
  genres?: string[];
  about: string;
  moods: string[];
  bpm: number;
  key: string;
  swing?: number;
  chords?: Record<string, string>;
  parts: Part[];
}

const idOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');

export function readHits(name: string, on: string, hits: Hits, bpm: number, swing: number) {
  const made: DrumPattern | undefined = typeof hits === 'string' ? drumPatterns.find((d) => d.name === hits) : {
    name, style: 'Hip-hop', bpm, meter: [4, 4], bars: Object.values(hits)[0]!.replaceAll(' ', '').length > 16 ? 2 : 1, steps: '16', swing, whole: true, hits,
  };
  if (!made) throw new Error(`There is no drum pattern called ${String(hits)}.`);
  // At 60 beats a minute seconds are beats.
  const notes = drumNotes(made, 4, 60, new Set(instrumentById(on)?.pads?.map((p) => p.pitch)));
  return { notes, bars: made.bars as number, outside: [] };
}

export function readPack(text: PackText): Pack {
  const { name, genre, genres = [], about, moods, bpm, key, swing = 0, chords, parts } = text;
  const { tonic } = parseKey(key)!;
  const sounds = parts.map(([kind, title, on, play]): Loop => {
    const beats = kind === 'Drums' || kind === 'Percussion';
    const read = beats ? readHits(title, on, play as Hits, bpm, swing)
      : readScore(play as string, { ...(chords && { chords }), swing, strum: kind === 'Guitar' ? 0.03 : 0 });
    const steps = new Set(read.notes.map((n) => mod12(n.pitch - tonic)));
    return {
      type: 'loop', id: `${idOf(name)}/${idOf(title)}`, name: title, pack: name, kind, genres: [genre, ...genres], moods, bpm, key: beats ? null : key, on,
      notes: read.notes, bars: read.bars, both: beats || [...steps].every((s) => [0, 2, 5, 7].includes(s)), outside: read.outside.map((p) => mod12(p - tonic)),
    };
  });
  return { id: idOf(name), name, genre, about, bpm, key, sounds };
}

/** Notes of a loop that are neither in its scale nor marked. A slip of the pen; the tests look for them. */
export function strayNotes(loop: Loop): string[] {
  const key = parseKey(loop.key);
  if (!key) return [];
  const steps = [...scaleById(key.scale), ...loop.outside];
  return [...new Set(loop.notes.filter((n) => !steps.includes(mod12(n.pitch - key.tonic))).map((n) => NOTE_NAMES[mod12(n.pitch)]!))];
}

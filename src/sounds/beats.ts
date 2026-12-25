/**
 * Finished beats to sing or rap over, and how an arrangement in text becomes tracks. The beats are in beats-*.ts.
 *
 * Every track has parts by letter, each a loop of the pack or a score of its own (see score.ts). For each section of the
 * form a row per track says what plays, one word after the other, and has to fill the section exactly:
 *
 *   A        the whole part            A*3    three times, as one clip that repeats
 *   A/1      only its first bar        A/3-4  only bars 3 and 4
 *   A+C      C on top of A             -      a bar of silence, -4 is four
 *
 * A track without a row is silent in that section.
 */
import type { Bus, Effect, MidiRegion, Note, Project, Track } from '../model/types.ts';
import { newId, newMidiRegion, newProject, newTrack, sortNotes, TRACK_COLORS } from '../model/ops.ts';
import { defaultParams, effectById } from '../effects/registry.ts';
import { defaultInstrumentParams, instrumentById } from '../instruments/registry.ts';
import { parseKey } from '../ui/dock/music.ts';
import { beatTexts } from './beats-beats.ts';
import { bandTexts } from './beats-bands.ts';
import { clubTexts } from './beats-club.ts';
import { packs } from './catalogue.ts';
import { keyInSong, shiftOf } from './fit.ts';
import { bandPacks } from './packs-bands.ts';
import { beatPacks } from './packs-beats.ts';
import { clubPacks } from './packs-club.ts';
import { type Hits, readHits, readScore } from './score.ts';
import type { Loop } from './types.ts';

/** A loop of the pack by its name, a score, or rows of a drum pattern. */
export type PartText = { loop: string } | string | Exclude<Hits, string>;
export interface Mix {
  /** Fader. */
  db: number;
  pan?: number;
  /** How much of it goes to the room, 0 to 1. */
  room?: number;
  /** dB taken away around 2.2 kHz, where words are understood. */
  dip?: number;
}
export type BeatTrack = readonly [name: string, on: string, mix: Mix, parts: Record<string, PartText>];
export type BeatSection = readonly [name: string, bars: number, rows: Record<string, string>];
export interface BeatText {
  name: string;
  /** Genre, tempo, key, swing and chords are the pack's. */
  pack: string;
  /** dB of gain in front of the ceiling, which makes all beats about equally loud. */
  drive: number;
  about: string;
  chords?: Record<string, string>;
  tracks: readonly BeatTrack[];
  form: readonly BeatSection[];
}

export interface Beat {
  id: string;
  name: string;
  genre: string;
  about: string;
  bpm: number;
  key: string;
  drive: number;
  bars: number;
  /** At its own tempo. */
  seconds: number;
  sections: { name: string; bar: number; bars: number }[];
  tracks: { name: string; on: string; mix: Mix; loop: Loop; clips: Clip[] }[];
}
/** In beats, like the notes of a loop. */
interface Clip { name: string; start: number; length: number; times: number; notes: Note[] }
interface Part { notes: Note[]; bars: number; outside: number[] }

const BAR = 4;
const packTexts = new Map([...beatPacks, ...clubPacks, ...bandPacks].map((p) => [p.name, p]));
const cut = ({ notes, outside }: Part, from: number, to: number): Part => ({
  outside, bars: to - from,
  notes: notes.filter((n) => n.start >= from * BAR - 1e-6 && n.start < to * BAR - 1e-6).map((n) => ({ ...n, start: n.start - from * BAR })),
});

export function readBeat(text: BeatText): Beat {
  const { name, about, drive } = text;
  const pack = packTexts.get(text.pack);
  const made = packs.find((p) => p.name === text.pack);
  if (!pack || !made) throw new Error(`There is no pack called ${text.pack}.`);
  const { bpm, key, swing = 0, genre } = pack;
  const chords = { ...pack.chords, ...text.chords };
  const tonic = parseKey(key)!.tonic;

  const sections: Beat['sections'] = [];
  let bars = 0;
  for (const [title, long, rows] of text.form) {
    sections.push({ name: title, bar: bars, bars: long });
    bars += long;
    for (const row of Object.keys(rows)) if (!text.tracks.some(([t]) => t === row)) throw new Error(`${name}, ${title}: there is no track ${row}.`);
  }

  const tracks = text.tracks.map(([track, on, mix, texts]) => {
    const def = instrumentById(on);
    if (!def) throw new Error(`${name}: there is no instrument ${on}.`);
    const parts = new Map(Object.entries(texts).map(([letter, part]): [string, Part] => {
      if (typeof part === 'string') return [letter, readScore(part, { chords, swing, strum: def.category === 'guitar' ? 0.03 : 0 })];
      if (!('loop' in part)) {
        if (new Set(Object.values(part).map((row) => row.replaceAll(' ', '').length)).size > 1) throw new Error(`${name}, ${track} ${letter}: its rows are not equally long.`);
        return [letter, readHits(letter, on, part, bpm, swing)];
      }
      const loop = made.sounds.find((s): s is Loop => s.type === 'loop' && s.name === part.loop);
      if (!loop) throw new Error(`${text.pack} has no loop ${part.loop}.`);
      return [letter, { ...loop, outside: loop.outside.map((s) => s + tonic) }];
    }));
    const clips: Clip[] = [];
    text.form.forEach(([title, long, rows], i) => {
      const start = sections[i]!.bar;
      let at = start;
      for (const word of (rows[track] ?? `-${long}`).split(/\s+/)) {
        const m = /^(?:-(\d*)|(\w)(?:\/(\d)(?:-(\d))?)?(?:\+(\w))?(?:\*(\d+))?)$/.exec(word);
        if (!m) throw new Error(`${name}, ${title}, ${track}: "${word}" can't be read.`);
        const [, rest, letter, first, last = first, top, times = 1] = m;
        if (!letter) { at += Number(rest || 1); continue; }
        const whole = parts.get(letter), over = top && parts.get(top);
        if (!whole || over === undefined && top || Number(last) > whole.bars) throw new Error(`${name}, ${title}, ${track}: there is no ${word}.`);
        const part = first ? cut(whole, Number(first) - 1, Number(last)) : whole;
        clips.push({
          name: title, start: at * BAR, length: part.bars * BAR, times: Number(times), notes: over ? sortNotes([...part.notes, ...over.notes]) : part.notes,
        });
        at += part.bars * Number(times);
      }
      if (at !== start + long) throw new Error(`${name}, ${title}, ${track}: ${at - start} bars instead of ${long}.`);
    });
    const drums = !!def.pads;
    // All of a track moves together into another key, and all tracks to the same one: so none counts as fitting both major and minor.
    const loop: Loop = {
      type: 'loop', id: `${made.id}/${track}`, name: track, pack: made.name, kind: null, genres: [genre], moods: [], bpm, key: drums ? null : key, on, bars, both: false,
      notes: clips.flatMap((c) => c.notes), outside: [...new Set([...parts.values()].flatMap((p) => p.outside.map((x) => (((x - tonic) % 12) + 12) % 12)))],
    };
    return { name: track, on, mix, loop, clips };
  });
  return { id: made.id, name, genre, about, bpm, key, drive, bars, seconds: bars * BAR * 60 / bpm, sections, tracks };
}

const effect = (type: string, params: Effect['params']): Effect => ({ id: newId(), type, bypass: false, params: { ...defaultParams(effectById(type)!), ...params } });
/** dB. What doesn't go through the bus comes on top of it. */
const CEILING = -5;
const gain = (db: number): number => 10 ** (db / 20);

/** The beat as a song, at its own tempo and in its own key or in those of another song, beginning at `start` seconds. */
export function beatSong(beat: Beat, { bpm, key, start = 0 }: { bpm: number; key: string | null; start?: number } = beat): Project {
  const second = 60 / bpm;
  // Our instruments are quiet next to the peaks of our drums, so faders alone would leave a beat far too soft. All tracks
  // meet in one bus that evens them out a little and stops at a ceiling. It is no mastering: a voice doesn't go through it.
  const glue: Bus = { id: newId(), name: 'Glue', returnLevel: 1, effects: [
    effect('smooth-compressor', { threshold: -10, ratio: 2, attack: 0.03, release: 0.2 }), effect('clean-limiter', { input: beat.drive, threshold: CEILING }),
  ] };
  const room: Bus = { id: newId(), name: 'Room', returnLevel: 1, effects: [effect('studio-reverb', { mix: 10, size: 1.2, color: 5 }), effect('gain', { gain: beat.drive })] };
  const tracks = beat.tracks.map(({ name, on, mix: { db, pan = 0, room: wet = 0, dip }, loop, clips }, i): Track => {
    const def = instrumentById(on)!;
    const shift = shiftOf(loop, key);
    const regions = clips.map((c): MidiRegion => ({
      ...newMidiRegion(start + c.start * second, c.length * c.times * second, c.notes.map((n) => ({
        ...n, start: n.start * second, duration: n.duration * second, pitch: n.pitch + shift,
      })), c.name),
      loopLength: c.times > 1 ? c.length * second : 0,
    }));
    return {
      ...newTrack(def.pads ? 'drums' : 'instrument', name, TRACK_COLORS[(i + 1) % TRACK_COLORS.length]), volume: gain(db), pan, regions,
      instrument: { id: def.id, params: defaultInstrumentParams(def) },
      effects: dip ? [effect('three-band-eq', { midGain: -dip, midFreq: 2200, midQ: 0.7 })] : [],
      sends: [...(wet ? [{ busId: room.id, level: wet }] : []), { busId: glue.id, level: 1 }],
    };
  });
  return {
    ...newProject(beat.name), bpm, key: keyInSong(beat, key), tracks, buses: [glue, room],
    markers: beat.sections.map((s) => ({ id: newId(), time: start + s.bar * BAR * second, name: s.name })),
  };
}

export const beats: Beat[] = [...beatTexts, ...clubTexts, ...bandTexts].map(readBeat);

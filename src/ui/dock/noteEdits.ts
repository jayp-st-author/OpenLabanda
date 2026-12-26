/**
 * Editing chosen notes inside a clip. Notes have no ids, so a selection is a set of the note objects
 * themselves: edits share what they don't touch, which keeps the set valid, also across undo.
 */
import type { MidiRegion, Note, Project, Region } from '../../model/types.ts';
import { MIN_LENGTH, clamp, loopStart, mapRegions, regionEnd, sortNotes } from '../../model/ops.ts';
import { inScale, toScale } from './music.ts';

export type Chosen = ReadonlySet<Note>;
export interface NoteEdit { notes: Note[]; chosen: Set<Note> }
export interface ScaleLock { tonic: number; steps: readonly number[] }

/** Run a change over the chosen notes, or over all of them when none are chosen. */
export function changeNotes(notes: readonly Note[], chosen: Chosen, change: (picked: Note[]) => Note[]): NoteEdit {
  const picked = chosen.size ? notes.filter((n) => chosen.has(n)) : [...notes];
  const gone = new Set(picked);
  const made = change(picked);
  return { notes: sortNotes([...notes.filter((n) => !gone.has(n)), ...made]), chosen: new Set(made) };
}

/** Move together. The group stops at the start of the content and at the ends of the keyboard. */
export function moveNotes(notes: readonly Note[], chosen: Chosen, seconds: number, semitones: number, lock?: ScaleLock | null): NoteEdit {
  if (!chosen.size) return { notes: [...notes], chosen: new Set() };
  const picked = [...chosen];
  const dt = Math.max(seconds, -Math.min(...picked.map((n) => n.start)));
  const dp = clamp(semitones, -Math.min(...picked.map((n) => n.pitch)), 127 - Math.max(...picked.map((n) => n.pitch)));
  return changeNotes(notes, chosen, (all) => all.map((n) => {
    const pitch = n.pitch + dp;
    return { ...n, start: n.start + dt, pitch: lock && dp ? toScale(pitch, lock.tonic, lock.steps) : pitch };
  }));
}

/** One step up or down the scale, or a semitone without one. */
export function stepPitch(notes: readonly Note[], chosen: Chosen, direction: 1 | -1, lock?: ScaleLock | null): NoteEdit {
  if (!lock) return moveNotes(notes, chosen, 0, direction);
  return changeNotes(notes, chosen, (all) => all.map((n) => {
    for (let p = n.pitch + direction; p >= 0 && p <= 127; p += direction) {
      if (inScale(p, lock.tonic, lock.steps)) return { ...n, pitch: p };
    }
    return n;
  }));
}

export function resizeNotes(notes: readonly Note[], chosen: Chosen, edge: 'start' | 'end', seconds: number): NoteEdit {
  if (!chosen.size) return { notes: [...notes], chosen: new Set() };
  return changeNotes(notes, chosen, (all) => all.map((n) => {
    if (edge === 'end') return { ...n, duration: Math.max(MIN_LENGTH, n.duration + seconds) };
    const start = clamp(n.start + seconds, 0, n.start + n.duration - MIN_LENGTH);
    return { ...n, start, duration: n.start + n.duration - start };
  }));
}

/** Set velocities along a straight line between two points. Only chosen notes when some are chosen. */
export function drawVelocity(
  notes: readonly Note[], chosen: Chosen, from: { time: number; velocity: number }, to: { time: number; velocity: number }, reach: number,
): NoteEdit {
  const [a, b] = from.time <= to.time ? [from, to] : [to, from];
  const kept = new Set<Note>();
  const next = notes.map((n) => {
    const hit = n.start >= a.time - reach && n.start <= b.time + reach && (!chosen.size || chosen.has(n));
    const k = b.time > a.time ? clamp((n.start - a.time) / (b.time - a.time), 0, 1) : 1;
    const out = hit ? { ...n, velocity: clamp(a.velocity + (b.velocity - a.velocity) * k, 0.01, 1) } : n;
    if (chosen.has(n)) kept.add(out);
    return out;
  });
  return { notes: next, chosen: kept };
}

export const randomVelocity = (notes: readonly Note[], amount: number, random: () => number = Math.random): Note[] => (
  notes.map((n) => ({ ...n, velocity: clamp(n.velocity + (random() * 2 - 1) * amount, 0.05, 1) }))
);

/** The notes a clip plays, without those that trimming or splitting hid. */
export function heardNotes(r: MidiRegion): Note[] {
  const end = r.offset + (r.loopLength || r.duration) - 1e-6;
  return r.notes.filter((n) => n.start < end && n.start + n.duration > r.offset + 1e-6);
}

// --- The clip around the notes --------------------------------------------------------------

/** Timeline position of content time 0, in the first round of a loop. */
export const contentOrigin = (r: Region): number => loopStart(r) - r.offset;

/** Where a timeline position lands in the clip's content, folding repeats of a loop back onto the first. */
export function toContent(r: Region, time: number): number {
  const into = time - loopStart(r);
  return r.offset + (r.loopLength > 0 && into >= 0 ? into % r.loopLength : into);
}

/** Notes that weren't in the clip at this place and length before. */
function placed(before: readonly Note[], notes: readonly Note[]): Note[] {
  const place = (n: Note) => `${Math.round(n.start * 1e6)} ${Math.round(n.duration * 1e6)}`;
  const known = new Map<string, number>();
  for (const n of before) known.set(place(n), (known.get(place(n)) ?? 0) + 1);
  return notes.filter((n) => {
    const left = known.get(place(n)) ?? 0;
    known.set(place(n), left - 1);
    return left <= 0;
  });
}

/**
 * Put notes in a clip. A clip that doesn't loop grows by whole bars to hold the ones that are new or
 * moved, but not over the next clip on its track. Notes that trimming or splitting hid stay hidden.
 */
export function withNotes(r: MidiRegion, notes: Note[], bar: number, limit = Infinity): MidiRegion {
  const end = contentOrigin(r) + Math.max(0, ...placed(r.notes, notes).map((n) => n.start + n.duration));
  if (r.loopLength > 0 || end <= regionEnd(r) + 1e-6) return { ...r, notes: sortNotes(notes) };
  const grown = Math.min(Math.ceil(end / bar - 1e-6) * bar, Math.max(limit, regionEnd(r)));
  return { ...r, notes: sortNotes(notes), duration: grown - r.start };
}

export function putNotes(p: Project, base: MidiRegion, notes: Note[], bar: number): Project {
  return mapRegions(p, new Set([base.id]), (_, t) => {
    const later = t.regions.filter((r) => r.id !== base.id && r.start >= regionEnd(base) - 1e-6).map((r) => r.start);
    return withNotes(base, notes, bar, Math.min(Infinity, ...later));
  });
}

/** Run a grid-based change with the notes placed on the song's grid rather than the clip's. */
export function onSongGrid(r: Region, notes: Note[], change: (notes: Note[]) => Note[]): Note[] {
  const by = contentOrigin(r);
  const shift = (list: Note[], d: number) => list.map((n) => ({ ...n, start: n.start + d }));
  return shift(change(shift(notes, by)), -by).map((n) => ({ ...n, start: Math.max(0, n.start) }));
}

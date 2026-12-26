/** What the piano roll's buttons and keys do to the chosen notes, or to every note when none are chosen. */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Id, MidiRegion, Note } from '../../model/types.ts';
import { barLength, clamp, humanize, legato, quantize, regionEnd, snap } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { transport, useTransportState } from '../session.ts';
import { arpeggiate, chordById, diatonicChords, inScale, noteLength, stampChord, toScale } from './music.ts';
import {
  type NoteEdit, type ScaleLock, changeNotes, contentOrigin, heardNotes, moveNotes, onSongGrid, randomVelocity, resizeNotes, stepPitch, toContent,
} from './noteEdits.ts';
import { activeScale, copiedNotes, copyNotes, rollGrid, rollSnap, useRoll } from './rollState.ts';
import { hear, saveNotes } from './shared.tsx';

export interface RollTarget { trackId: Id; clip: MidiRegion }

const project = () => useStudio.getState().project;
export const freshClip = (id: Id): MidiRegion | undefined => (
  project().tracks.flatMap((t) => t.regions).find((r): r is MidiRegion => r.id === id && r.type === 'midi')
);
/** The chosen notes: all of them, or none when some are no longer in the clip. */
export const chosenIn = (clip: MidiRegion): Set<Note> => {
  const { chosen } = useRoll.getState();
  const same = clip.notes.filter((n) => chosen.has(n));
  if (same.length === chosen.size) return new Set(same);
  // Undo and redo bring back other objects for the same notes.
  const place = (n: Note) => `${n.pitch} ${n.start}`;
  const places = new Set([...chosen].map(place));
  const there = clip.notes.filter((n) => places.has(place(n)));
  return new Set(there.length === chosen.size ? there : []);
};
export const choose = (notes: Iterable<Note>): void => useRoll.setState({ chosen: new Set(notes) });

export function commit(label: string, clip: MidiRegion, next: NoteEdit, mergeKey?: string): void {
  saveNotes(label, clip, next.notes, mergeKey);
  useRoll.setState({ chosen: next.chosen });
}

/** Run a change on the chosen notes, or on all that are heard. Leaves nothing chosen when nothing was. */
function change({ clip }: RollTarget, label: string, run: (notes: Note[]) => Note[]): void {
  const chosen = chosenIn(clip);
  const picked = chosen.size ? chosen : new Set(heardNotes(clip));
  if (!picked.size) return;
  const next = changeNotes(clip.notes, picked, run);
  commit(label, clip, chosen.size ? next : { ...next, chosen: new Set() });
}

export const lockScale = (): ScaleLock | null => {
  const s = useRoll.getState();
  return s.lock ? activeScale(s, project()) : null;
};

export function quantizeNotes(target: RollTarget): void {
  const { strength, swing } = useRoll.getState().quantize;
  change(target, 'Quantize', (notes) => onSongGrid(target.clip, notes, (n) => quantize(n, rollGrid(project()), strength, swing)));
}
export function humanizeNotes(target: RollTarget): void {
  const { time, velocity } = useRoll.getState().humanize;
  change(target, 'Humanize', (notes) => humanize(notes, time, velocity));
}
export const legatoNotes = (target: RollTarget): void => change(target, 'Legato', legato);
export const randomizeNotes = (target: RollTarget): void => (
  change(target, 'Randomise velocity', (notes) => randomVelocity(notes, useRoll.getState().randomize))
);
export function arpeggiateNotes(target: RollTarget): void {
  const { rate, ...rest } = useRoll.getState().arp;
  change(target, 'Arpeggiate', (notes) => arpeggiate(notes, { ...rest, rate: noteLength(rate, project().bpm) }));
}
export const chordOnNotes = (target: RollTarget, id: string): void => change(target, 'Add chord', (notes) => stampChord(notes, chordById(id)));
/** Give the chosen notes one velocity. */
export function setVelocity(target: RollTarget, velocity: number): void {
  if ([...chosenIn(target.clip)].every((n) => Math.abs(n.velocity - velocity) < 1e-6)) return;
  change(target, 'Change velocity', (notes) => notes.map((n) => ({ ...n, velocity })));
}

export function transposeNotes(target: RollTarget, semitones: number): void {
  const { clip, trackId } = target;
  if (!clip.notes.length) return;
  const chosen = chosenIn(clip);
  const all = chosen.size ? chosen : new Set(clip.notes);
  const lock = lockScale();
  const next = Math.abs(semitones) === 1
    ? stepPitch(clip.notes, all, semitones as 1 | -1, lock) : moveNotes(clip.notes, all, 0, semitones, lock);
  commit('Transpose', clip, chosen.size ? next : { ...next, chosen: new Set() });
  if (chosen.size) hearSome(trackId, next.chosen);
}

export function hearSome(trackId: Id, notes: Iterable<Note>): void {
  const seen = new Set<number>();
  for (const n of notes) {
    if (seen.size >= 6) return;
    if (!seen.has(n.pitch)) hear(trackId, n.pitch, n.velocity);
    seen.add(n.pitch);
  }
}

/** The chord a new note brings along, as pitches. */
export function stampFor(pitch: number): number[] {
  const { chord } = useRoll.getState();
  if (chord === 'off') return [pitch];
  if (chord !== 'key') return chordById(chord).map((s) => pitch + s).filter((p) => p <= 127);
  const scale = activeScale({ ...useRoll.getState(), scale: 'key', tonic: null }, project());
  if (!scale) return [pitch];
  const root = inScale(pitch, scale.tonic, scale.steps) ? pitch : toScale(pitch, scale.tonic, scale.steps);
  const found = diatonicChords(scale.tonic, scale.steps).find((c) => (root - c.root) % 12 === 0);
  return (found?.steps ?? [0]).map((s) => root + s).filter((p) => p <= 127);
}

/** Add notes at a content time and choose them. Returns the edit's parts, for dragging out their length. */
export function addNotes(target: RollTarget, start: number, pitches: number[], duration?: number, mergeKey?: string): NoteEdit {
  const { clip, trackId } = target;
  const length = duration ?? (useRoll.getState().length || rollGrid(project()));
  const made = pitches.map((pitch): Note => ({ start: Math.max(0, start), duration: length, pitch, velocity: 0.8 }));
  const next = { notes: [...clip.notes, ...made], chosen: new Set(made) };
  commit(made.length > 1 ? 'Add chord' : 'Add note', clip, next, mergeKey);
  hearSome(trackId, made);
  return next;
}

/** Content time to put new things at: the playhead when it is in the clip, otherwise the clip's start. */
export function insertionTime(clip: MidiRegion): number {
  const at = snap(transport.position(), rollSnap(project()));
  return at >= clip.start - 1e-6 && at < regionEnd(clip) - 1e-6 ? toContent(clip, Math.max(clip.start, at)) : Math.max(0, clip.offset);
}

/** Put a named chord at the playhead, a bar long, and move the playhead on so the next one follows. */
export function insertChord(target: RollTarget, root: number, steps: readonly number[]): void {
  const start = insertionTime(target.clip);
  const bar = barLength(project());
  addNotes(target, start, steps.map((s) => 60 + (root > 6 ? root - 12 : root) + s), bar);
  let next = contentOrigin(target.clip) + start + bar;
  // The first round may have begun before the clip.
  if (next < target.clip.start - 1e-6) next += target.clip.loopLength;
  if (!useTransportState.getState().playing && next < regionEnd(target.clip) - 1e-6) transport.seek(next);
}

export function deleteNotes({ clip }: RollTarget, label = 'Delete notes'): void {
  const chosen = chosenIn(clip);
  if (chosen.size) commit(label, clip, { notes: clip.notes.filter((n) => !chosen.has(n)), chosen: new Set() });
}
export const copyChosen = ({ clip }: RollTarget): void => copyNotes(chosenIn(clip));
export function pasteNotes(target: RollTarget): void {
  const at = insertionTime(target.clip);
  const made = copiedNotes().map((n) => ({ ...n, start: n.start + at }));
  if (made.length) commit('Paste notes', target.clip, { notes: [...target.clip.notes, ...made], chosen: new Set(made) });
}
/** Repeat the chosen notes right after themselves, on the grid. */
export function duplicateNotes({ clip }: RollTarget): void {
  const chosen = [...chosenIn(clip)];
  if (!chosen.length) return;
  const grid = rollGrid(project());
  const span = Math.max(...chosen.map((n) => n.start + n.duration)) - Math.min(...chosen.map((n) => n.start));
  const step = Math.max(grid, Math.ceil(span / grid - 0.05) * grid);
  const made = chosen.map((n) => ({ ...n, start: n.start + step }));
  commit('Duplicate notes', clip, { notes: [...clip.notes, ...made], chosen: new Set(made) });
}

/** Everything the keyboard does in the piano roll. Returns whether the key was used. */
export function rollKey(e: KeyboardEvent | ReactKeyboardEvent, target: RollTarget): boolean {
  const { clip, trackId } = target;
  const chosen = chosenIn(clip);
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (e.shiftKey) return false;
    switch (e.key.toLowerCase()) {
      case 'a': choose(clip.notes); return true;
      case 'c': copyChosen(target); return true;
      case 'x': copyChosen(target); deleteNotes(target, 'Cut notes'); return true;
      case 'v': pasteNotes(target); return true;
      case 'd': duplicateNotes(target); return true;
      case '=': case '+': zoomRoll(1.25); return true;
      case '-': zoomRoll(0.8); return true;
      default: return false;
    }
  }
  if (e.altKey) {
    if (e.key !== '=' && e.key !== '+' && e.key !== '-') return false;
    useRoll.setState((s) => ({ rowHeight: clamp(s.rowHeight + (e.key === '-' ? -2 : 2), 6, 28) }));
    return true;
  }
  const step = rollGrid(project());
  switch (e.key) {
    case 'Delete': case 'Backspace': deleteNotes(target); return true;
    case 'Escape': if (!chosen.size) return false; choose([]); return true;
    case 'ArrowUp': transposeNotes(target, e.shiftKey ? 12 : 1); return true;
    case 'ArrowDown': transposeNotes(target, e.shiftKey ? -12 : -1); return true;
    case 'ArrowLeft': case 'ArrowRight': {
      if (!chosen.size) { if (clip.notes[0]) choose([clip.notes[0]]); return true; }
      const by = e.key === 'ArrowRight' ? step : -step;
      if (!e.shiftKey) commit('Move notes', clip, moveNotes(clip.notes, chosen, by, 0));
      // Shorter than one step would leave nothing to see.
      else if (by > 0 || [...chosen].every((n) => n.duration > step * 1.01)) commit('Change note length', clip, resizeNotes(clip.notes, chosen, 'end', by));
      return true;
    }
    case ',': case '.': {
      if (!clip.notes.length) return true;
      const at = clip.notes.findIndex((n) => chosen.has(n));
      const next = clip.notes.at((at < 0 ? 0 : at + (e.key === '.' ? 1 : -1)) % clip.notes.length)!;
      choose([next]);
      hear(trackId, next.pitch, next.velocity);
      return true;
    }
    case 'n': case 'N': addNotes(target, insertionTime(clip), stampFor([...chosen][0]?.pitch ?? 60)); return true;
    case 'q': case 'Q': quantizeNotes(target); return true;
    default: return false;
  }
}

/** Zoom requests go through here so the canvas can keep the same time in view. */
export const zoomRoll = (factor: number): void => useRoll.setState((s) => ({ pps: clamp(s.pps * factor, 12, 1600) }));

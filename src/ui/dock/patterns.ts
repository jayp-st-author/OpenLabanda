/**
 * Drum patterns. A pattern is an ordinary clip: its notes from `offset`, repeated every `loopLength`.
 * The step grid is only a way of looking at those notes, so nothing extra is stored.
 */
import type { MidiRegion, Note, Region } from '../../model/types.ts';
import { clamp, newMidiRegion, phaseOf, regionEnd, sortNotes, withLoop } from '../../model/ops.ts';

export type StepKind = '16' | '32' | '16T';

export interface StepGrid {
  /** Content time of the first step. */
  origin: number;
  bars: number;
  barLength: number;
  stepLength: number;
  /** In odd meters the last step of a bar may be cut short; every bar still starts on a step. */
  perBar: number;
  /** 0..1; delays every second step of a bar by up to a third of a step. */
  swing: number;
}

export function stepGrid(origin: number, bars: number, barLength: number, bpm: number, kind: StepKind, swing = 0): StepGrid {
  const stepLength = 60 / bpm / { 16: 4, 32: 8, '16T': 6 }[kind];
  return {
    origin, bars, barLength, stepLength, perBar: Math.ceil(barLength / stepLength - 1e-6), swing: kind === '16T' ? 0 : swing,
  };
}

export const stepCount = (g: StepGrid): number => g.bars * g.perBar;

/** Content time of a step, ignoring swing. */
const plainStart = (g: StepGrid, step: number): number => (
  g.origin + Math.floor(step / g.perBar) * g.barLength + (step % g.perBar) * g.stepLength
);
const isLate = (g: StepGrid, step: number): boolean => (step % g.perBar) % 2 === 1;
export const stepStart = (g: StepGrid, step: number): number => plainStart(g, step) + (isLate(g, step) ? (g.swing / 3) * g.stepLength : 0);

/** The step whose cell covers a content time, or -1 outside the grid. */
export function stepAt(g: StepGrid, time: number): number {
  const into = time - g.origin + 1e-6;
  const bar = Math.floor(into / g.barLength);
  if (into < 0 || bar >= g.bars) return -1;
  return bar * g.perBar + Math.min(g.perBar - 1, Math.floor((into - bar * g.barLength) / g.stepLength));
}

/** How far a note may sit from a step and still be that step. Too small to hear. */
const tolerance = (g: StepGrid): number => Math.min(0.004, g.stepLength * 0.1);

/** The step a note sits on, or -1 when it is off the grid or outside it. */
export function stepOf(g: StepGrid, n: Note): number {
  const near = stepAt(g, n.start);
  // A note played a hair early belongs to the next cell's step.
  for (const step of [near, near < 0 ? 0 : near + 1]) {
    if (step >= 0 && step < stepCount(g) && Math.abs(n.start - stepStart(g, step)) <= tolerance(g)) return step;
  }
  return -1;
}

export const inGrid = (g: StepGrid, n: Note): boolean => (
  n.start >= g.origin - tolerance(g) && n.start < g.origin + g.bars * g.barLength - tolerance(g)
);

export interface RowSteps { on: Map<number, Note>; off: Note[] }

/** What one pad's row shows: notes on steps, and notes between them. */
export function readRow(g: StepGrid, notes: readonly Note[], pitch: number): RowSteps {
  const on = new Map<number, Note>();
  const off: Note[] = [];
  for (const n of notes) {
    if (n.pitch !== pitch || !inGrid(g, n)) continue;
    const step = stepOf(g, n);
    if (step < 0 || on.has(step)) off.push(n);
    else on.set(step, n);
  }
  return { on, off };
}

/** Turn one step on at a velocity, or off with null. Every other note is left exactly as it was. */
export function setStep(g: StepGrid, notes: readonly Note[], pitch: number, step: number, velocity: number | null): Note[] {
  const here = readRow(g, notes, pitch).on.get(step);
  if (velocity === null) return here ? notes.filter((n) => n !== here) : [...notes];
  const v = clamp(velocity, 0.01, 1);
  if (here) return here.velocity === v ? [...notes] : notes.map((n) => (n === here ? { ...n, velocity: v } : n));
  return sortNotes([...notes, { start: stepStart(g, step), duration: g.stepLength, pitch, velocity: v }]);
}

export const clearRow = (g: StepGrid, notes: readonly Note[], pitch: number): Note[] => (
  notes.filter((n) => n.pitch !== pitch || !inGrid(g, n))
);

/** Put a hit on every `every`th step of each bar, starting at step `from`. Hits already there stay. */
export function fillRow(g: StepGrid, notes: readonly Note[], pitch: number, every: number, from = 0, velocity = 0.8): Note[] {
  const { on } = readRow(g, notes, pitch);
  let next = [...notes];
  for (let step = 0; step < stepCount(g); step++) {
    const inBar = step % g.perBar;
    if (inBar >= from && (inBar - from) % every === 0 && !on.has(step)) next = setStep(g, next, pitch, step, velocity);
  }
  return next;
}

/** The swing the notes were made with, read from the late steps; null when no note tells. */
export function readSwing(g: StepGrid, notes: readonly Note[]): number | null {
  const straight = { ...g, swing: 0 };
  const found: number[] = [];
  for (const n of notes) {
    const step = stepAt(straight, n.start + tolerance(g));
    if (step < 0 || !isLate(g, step)) continue;
    const swing = ((n.start - plainStart(g, step)) / g.stepLength) * 3;
    if (swing > -0.05 && swing < 1.05) found.push(clamp(swing, 0, 1));
  }
  let best: { swing: number; votes: number } | null = null;
  for (const swing of found) {
    const votes = found.filter((s) => Math.abs(s - swing) < 0.04).length;
    if (!best || votes > best.votes) best = { swing, votes };
  }
  return best && best.votes * 2 > found.length ? Math.round(best.swing * 100) / 100 : null;
}

/** Move notes that sit on steps to a new swing. Notes off the grid keep their place. */
export function setSwing(g: StepGrid, notes: readonly Note[], swing: number): Note[] {
  const to = { ...g, swing };
  return sortNotes(notes.map((n) => {
    const step = stepOf(g, n);
    return step >= 0 && isLate(g, step) ? { ...n, start: stepStart(to, step) } : n;
  }));
}

/** Move notes between steps onto the nearest one. */
export function snapToSteps(g: StepGrid, notes: readonly Note[]): Note[] {
  return sortNotes(notes.map((n) => {
    if (!inGrid(g, n) || stepOf(g, n) >= 0) return n;
    const at = stepAt(g, n.start);
    const near = [at - 1, at, at + 1].filter((s) => s >= 0 && s < stepCount(g))
      .sort((a, b) => Math.abs(stepStart(g, a) - n.start) - Math.abs(stepStart(g, b) - n.start))[0]!;
    return { ...n, start: stepStart(g, near) };
  }));
}

// --- Patterns as clips ----------------------------------------------------------------------

export const patternLength = (r: Region): number => r.loopLength || r.duration;

/** A clip that starts with silence, rewritten so its content starts where it does. Sounds the same. */
export function rebase(r: MidiRegion): MidiRegion {
  return r.offset < 0 ? { ...r, offset: 0, notes: r.notes.map((n) => ({ ...n, start: n.start - r.offset })) } : r;
}

/** Make the pattern this long. A longer clip repeats it, a shorter one grows. */
export function setPatternLength(r: MidiRegion, length: number): MidiRegion {
  const phase = phaseOf(r);
  return phase || r.duration > length + 1e-6 ? withLoop(r, length, phase) : { ...r, duration: length, loopLength: 0 };
}

/** The notes of a pattern counted from its own start. */
export function patternNotes(r: MidiRegion): Note[] {
  const end = r.offset + patternLength(r) - 1e-6;
  return r.notes.filter((n) => n.start >= r.offset - 1e-6 && n.start < end).map((n) => ({ ...n, start: Math.max(0, n.start - r.offset) }));
}

/** Two clips with the same key play the same pattern. One pasted into another slot stays apart, so it can be varied. */
export const patternKey = (r: MidiRegion): string => JSON.stringify([
  r.slot ?? '',
  Math.round(patternLength(r) * 1000),
  patternNotes(r).map((n) => [Math.round(n.start * 1000), n.pitch, Math.round(n.duration * 1000), Math.round(n.velocity * 100)]),
]);

export const SLOT_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export interface Slot { name: string; key: string; clips: MidiRegion[] }

/** The track's distinct patterns in the order they are first heard. One started in a slot stays there, the others fill the rest of A to H, and then get numbers. */
export function patternSlots(regions: readonly Region[]): Slot[] {
  const slots = new Map<string, Slot>();
  for (const r of [...regions].sort((a, b) => a.start - b.start)) {
    if (r.type !== 'midi') continue;
    const key = patternKey(r);
    const slot = slots.get(key);
    if (slot) slot.clips.push(r);
    else slots.set(key, { name: '', key, clips: [r] });
  }
  const all = [...slots.values()];
  const free = new Set<string>(SLOT_NAMES);
  for (const s of all) {
    const { slot = '' } = s.clips[0]!;
    if (free.delete(slot)) s.name = slot;
  }
  let more = SLOT_NAMES.length;
  for (const s of all) {
    if (s.name) continue;
    const [letter] = free;
    s.name = letter ?? `${++more}`;
    free.delete(s.name);
  }
  return all;
}

/** The first bar at or after a time with room for a clip of this length. */
export function freeBar(regions: readonly Region[], from: number, length: number, bar: number): number {
  let at = Math.max(0, Math.floor(from / bar + 1e-6) * bar);
  for (;;) {
    const hit = regions.filter((r) => r.start < at + length - 1e-6 && regionEnd(r) > at + 1e-6);
    if (!hit.length) return at;
    at = Math.ceil(Math.max(...hit.map(regionEnd)) / bar - 1e-6) * bar;
  }
}

/** Changed clips stay in the slot they were in. When others with the same pattern stay as they were, the slot is theirs. */
export function keepSlot(regions: readonly Region[], ids: ReadonlySet<string>, run: (r: MidiRegion) => MidiRegion): (r: MidiRegion) => MidiRegion {
  const own = patternSlots(regions).find((s) => s.clips.some((c) => ids.has(c.id)));
  const whole = own?.clips.every((c) => ids.has(c.id)) && SLOT_NAMES.some((name) => name === own.name);
  return (r) => {
    const next = run(r);
    // Emptying an empty step changes nothing, and mustn't count as an edit of an imported song.
    if (JSON.stringify(next) === JSON.stringify(r)) return r;
    const { slot: _, ...rest } = next;
    return whole ? { ...rest, slot: own!.name } : rest;
  };
}

/** A new clip playing one round of the pattern. */
export const clipFromPattern = (notes: readonly Note[], length: number, start: number, name: string, slot?: string): MidiRegion => (
  { ...newMidiRegion(start, length, notes.map((n) => ({ ...n })), name), ...(slot && { slot }) }
);

/** How long a pattern of this length can be in a clip: whole bars, and not into the next clip. */
export function roomFor(regions: readonly Region[], r: Region, length: number, bar: number): number {
  const next = Math.min(...regions.filter((x) => x.start > r.start + 1e-6).map((x) => x.start));
  const room = Math.max(r.duration, next - r.start);
  return room < bar - 1e-6 ? room : Math.min(length, Math.floor(room / bar + 1e-6) * bar);
}

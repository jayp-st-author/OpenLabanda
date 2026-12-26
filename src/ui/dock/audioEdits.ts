/** Edits to an audio clip that keep it playing the same stretch of its recording. */
import { middlePitch, type Sung } from '../../analysis/index.ts';
import type { AudioRegion, PitchEdit, Region } from '../../model/types.ts';
import { slopeOf } from '../../engine/regions.ts';
import { clamp, loopStart, MIN_LOOP, phaseOf, regionEnd, stretchTo, trimStart, withFades, withLoop } from '../../model/ops.ts';
import { reverseRegion, trimWithin } from '../edits.ts';
import { inScale } from './music.ts';
import type { ScaleLock } from './noteEdits.ts';

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

/** Change the speed. The clip gets shorter or longer, so the same sound is in it. */
export const setSpeed = (r: AudioRegion, rate: number): AudioRegion => (
  stretchTo(r, (r.duration * r.playbackRate) / clamp(rate, MIN_SPEED, MAX_SPEED)) as AudioRegion
);

/** Undo every sound change: speed, pitch, single notes, level, fades, direction. Place, trim and loop stay. */
export function resetClip(r: AudioRegion, contentLength: number): AudioRegion {
  const forward = withoutEdits(r.reversed ? reverseRegion(r, contentLength) as AudioRegion : r);
  return withFades({ ...setSpeed(forward, 1), pitchShift: 0, preservePitch: true, gain: 1 }, 0, 0);
}

/** Loop on: the clip repeats what it holds and grows to twice its length, or up to the next clip. Loop off: one round is left, or the longest part of one, where it is. */
export function setLoop<R extends Region>(r: R, on: boolean, limit = Infinity): R {
  if (!on || r.duration < MIN_LOOP) {
    const rate = r.type === 'audio' ? r.playbackRate : 1;
    const phase = phaseOf(r), first = Math.min(r.duration, (r.loopLength || r.duration) - phase), second = Math.min(r.duration - first, r.loopLength);
    if (phase && second > first) return withLoop({ ...trimStart(r, r.start + first), duration: second } as R, 0);
    return withLoop({ ...r, duration: first, ...(phase && { offset: r.offset + phase * rate }) }, 0);
  }
  const end = Math.max(regionEnd(r), Math.min(regionEnd(r) + r.duration, limit));
  return { ...r, loopLength: r.duration, duration: end - r.start };
}

/** Drag a fade, which then begins at the clip's own edge. The two fades never cross. */
export function setFade<R extends Region>(r: R, side: 'in' | 'out', seconds: number): R {
  const length = clamp(seconds, 0, r.duration - slopeOf(r, side === 'in' ? 'out' : 'in').reach);
  return side === 'in' ? withFades(r, length, r.fadeOut, 0, r.fadeOutCut) : withFades(r, r.fadeIn, length, r.fadeInCut);
}

/** Choose which part of the recording the clip plays, in seconds of the recording. */
export function setPart(r: AudioRegion, edge: 'start' | 'end', to: number, contentLength: number): AudioRegion {
  if (r.loopLength > 0) {
    const from = edge === 'start' ? Math.max(0, to) : r.offset;
    const end = edge === 'end' ? Math.min(contentLength, to) : r.offset + r.loopLength * r.playbackRate;
    return end - from < Math.max(0.02, MIN_LOOP * r.playbackRate) ? r : withLoop({ ...r, offset: from }, (end - from) / r.playbackRate, phaseOf(r));
  }
  return trimWithin(r, edge === 'start' ? 'left' : 'right', r.start + (to - r.offset) / r.playbackRate, contentLength) as AudioRegion;
}

/** Second of the recording heard at a timeline position, or null outside the clip. */
export function heardAt(r: AudioRegion, time: number): number | null {
  const into = time - r.start;
  if (into < 0 || into >= r.duration) return null;
  return r.offset + (r.loopLength > 0 ? (phaseOf(r) + into) % r.loopLength : into) * r.playbackRate;
}

/** Pitch in semitones as whole steps and cents, and back. */
export const splitPitch = (pitch: number): { semitones: number; cents: number } => {
  const semitones = Math.round(pitch);
  return { semitones, cents: Math.round((pitch - semitones) * 100) };
};

// --- Single notes ---------------------------------------------------------------------------

/** A sung note as the pitch editor shows it, in seconds of the sound played forwards. */
export interface Block extends PitchEdit {
  /** The pitch it was sung at. */
  pitch: number;
  drift: number;
}

/** Shorter pieces are too short to hear a pitch in. */
const MIN_BLOCK = 0.05;

/** The notes that were found, except where they have been edited: there it is the edits that count. */
export function blocksOf(sung: Sung, edits: readonly PitchEdit[] = []): Block[] {
  const out: PitchEdit[] = [...edits];
  for (const { start, end } of sung.notes) {
    let from = start;
    for (const e of edits) {
      if (e.end <= from || e.start >= end) continue;
      if (e.start - from >= MIN_BLOCK) out.push({ start: from, end: e.start, shift: 0 });
      from = e.end;
    }
    if (end - from >= MIN_BLOCK) out.push({ start: from, end, shift: 0 });
  }
  return out.sort((a, b) => a.start - b.start)
    .flatMap((e) => { const pitch = middlePitch(sung, e.start, e.end); return pitch === null ? [] : { drift: 0, ...e, pitch }; });
}

const without = (r: AudioRegion, blocks: readonly PitchEdit[]) => (
  (r.pitchEdits ?? []).filter((e) => !blocks.some((b) => b.start < e.end && b.end > e.start)));

/** The clip with every note as it was sung. */
export function withoutEdits({ pitchEdits: _, ...r }: AudioRegion): AudioRegion { return r; }

/** Write blocks into the clip, in place of what was there. */
export function putBlocks(r: AudioRegion, blocks: readonly Block[]): AudioRegion {
  const made = blocks.map(({ start, end, shift, drift }): PitchEdit => (
    // Hundredths of a cent, so sums of cents stay readable in a saved song.
    { start, end, shift: Math.round(clamp(shift, -12, 12) * 1e4) / 1e4, ...(drift > 0 && { drift }) }));
  return { ...r, pitchEdits: [...without(r, blocks), ...made].sort((a, b) => a.start - b.start) };
}

/** Give blocks back their original sound and edges. */
export function resetBlocks(r: AudioRegion, blocks: readonly Block[]): AudioRegion {
  const pitchEdits = without(r, blocks);
  if (pitchEdits.length === (r.pitchEdits?.length ?? 0)) return r;
  return pitchEdits.length ? { ...r, pitchEdits } : withoutEdits(r);
}

/** The two halves of a block, or null when one would be too short. */
export const sliceBlock = (b: Block, at: number): [Block, Block] | null => (
  at - b.start < MIN_BLOCK || b.end - at < MIN_BLOCK ? null : [{ ...b, end: at }, { ...b, start: at }]
);

/** Neighbours among the chosen blocks become one, which moves like the longest of them. */
export function joinBlocks(blocks: readonly Block[], chosen: ReadonlySet<number>): Block[] {
  const runs: Block[][] = [];
  blocks.forEach((b, i) => {
    if (!chosen.has(b.start)) return;
    const before = blocks[i - 1];
    if (before && chosen.has(before.start) && b.start - before.end < 0.25) runs.at(-1)!.push(b);
    else runs.push([b]);
  });
  return runs.filter((run) => run.length > 1).map((run) => (
    { ...run.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a)), start: run[0]!.start, end: run.at(-1)!.end }));
}

/** The nearest note, in the scale if there is one. */
export function nearestPitch(pitch: number, scale: ScaleLock | null): number {
  const near = Array.from({ length: 13 }, (_, i) => Math.round(pitch) - 6 + i).filter((p) => !scale || inScale(p, scale.tonic, scale.steps));
  return near.reduce((a, b) => (Math.abs(b - pitch) < Math.abs(a - pitch) ? b : a));
}

/** Semitones between the sound as recorded and as the clip plays it. */
export const clipPitch = (r: AudioRegion): number => r.pitchShift + (r.preservePitch ? 0 : 12 * Math.log2(r.playbackRate));

/** Second of the sound played forwards at a timeline position, also beyond the edges of the clip; repeats show the first round. */
export function soundAt(r: AudioRegion, time: number, contentLength: number): number {
  const into = time - loopStart(r);
  const at = r.offset + (r.loopLength > 0 && into >= r.loopLength ? into % r.loopLength : into) * r.playbackRate;
  return r.reversed ? contentLength - at : at;
}
/** And back: where on the timeline the first round plays it. */
export const songAt = (r: AudioRegion, sound: number, contentLength: number): number => (
  loopStart(r) + ((r.reversed ? contentLength - sound : sound) - r.offset) / r.playbackRate
);

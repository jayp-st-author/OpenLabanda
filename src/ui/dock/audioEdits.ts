/** Edits to an audio clip that keep it playing the same stretch of its recording. */
import type { AudioRegion } from '../../model/types.ts';
import { clamp, regionEnd, stretchTo } from '../../model/ops.ts';
import { reverseRegion, trimWithin } from '../edits.ts';

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

/** Change the speed. The clip gets shorter or longer, so the same sound is in it. */
export const setSpeed = (r: AudioRegion, rate: number): AudioRegion => (
  stretchTo(r, (r.duration * r.playbackRate) / clamp(rate, MIN_SPEED, MAX_SPEED)) as AudioRegion
);

/** Undo every sound change: speed, pitch, level, fades, direction. Place, trim and loop stay. */
export function resetClip(r: AudioRegion, contentLength: number): AudioRegion {
  const forward = r.reversed ? reverseRegion(r, contentLength) as AudioRegion : r;
  return { ...setSpeed(forward, 1), pitchShift: 0, preservePitch: true, gain: 1, fadeIn: 0, fadeOut: 0 };
}

/** Loop on: the clip repeats what it holds and grows to twice its length, or up to the next clip. Loop off: one round is left. */
export function setLoop(r: AudioRegion, on: boolean, limit = Infinity): AudioRegion {
  if (!on) return { ...r, duration: Math.min(r.duration, r.loopLength || r.duration), loopLength: 0 };
  const end = Math.max(regionEnd(r), Math.min(regionEnd(r) + r.duration, limit));
  return { ...r, loopLength: r.duration, duration: end - r.start };
}

/** Drag a fade. The two fades never cross. */
export function setFade(r: AudioRegion, side: 'in' | 'out', seconds: number): AudioRegion {
  const other = side === 'in' ? r.fadeOut : r.fadeIn;
  const length = clamp(seconds, 0, r.duration - other);
  return side === 'in' ? { ...r, fadeIn: length } : { ...r, fadeOut: length };
}

/** Choose which part of the recording the clip plays, in seconds of the recording. */
export function setPart(r: AudioRegion, edge: 'start' | 'end', to: number, contentLength: number): AudioRegion {
  if (r.loopLength > 0) {
    const from = edge === 'start' ? Math.max(0, to) : r.offset;
    const end = edge === 'end' ? Math.min(contentLength, to) : r.offset + r.loopLength * r.playbackRate;
    return end - from < 0.02 ? r : { ...r, offset: from, loopLength: (end - from) / r.playbackRate };
  }
  return trimWithin(r, edge === 'start' ? 'left' : 'right', r.start + (to - r.offset) / r.playbackRate, contentLength) as AudioRegion;
}

/** Second of the recording heard at a timeline position, or null outside the clip. */
export function heardAt(r: AudioRegion, time: number): number | null {
  const into = time - r.start;
  if (into < 0 || into >= r.duration) return null;
  return r.offset + (r.loopLength > 0 ? into % r.loopLength : into) * r.playbackRate;
}

/** Pitch in semitones as whole steps and cents, and back. */
export const splitPitch = (pitch: number): { semitones: number; cents: number } => {
  const semitones = Math.round(pitch);
  return { semitones, cents: Math.round((pitch - semitones) * 100) };
};

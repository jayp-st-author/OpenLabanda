/** Automation points: which are chosen, and the edits on them. */
import { create } from 'zustand';
import type { AutomationPoint, Id, Project } from '../../model/types.ts';
import { clamp, findTrack, setAutomation } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { lanesOf, shownLane } from '../lanes.ts';
import { fromPosition, type Range, toPosition } from '../range.ts';
import { useView } from '../session.ts';

export interface ChosenPoints { trackId: Id; key: string; times: ReadonlySet<number> }
export const usePoints = create<{ chosen: ChosenPoints | null }>(() => ({ chosen: null }));
export const choosePoints = (chosen: ChosenPoints | null): void => usePoints.setState({ chosen });

// Delete, copy, cut and arrows go to whatever was chosen last: points or clips, never points someone has moved on from.
useStudio.subscribe((s, old) => { if (s.selection !== old.selection && s.selection.regionIds.size) choosePoints(null); });

export const pointsOf = (p: Project, trackId: Id, key: string): AutomationPoint[] => (
  p.tracks.find((t) => t.id === trackId)?.automation[key] ?? []
);

/** Move the points at `times` together. Points they pass over give way; two points never share a time. */
export function movePoints(
  points: readonly AutomationPoint[], times: ReadonlySet<number>, seconds: number, change: (value: number) => number,
): { points: AutomationPoint[]; times: Set<number> } {
  const chosen = points.filter((pt) => times.has(pt.time));
  if (!chosen.length) return { points: [...points], times: new Set() };
  const dt = Math.max(seconds, -Math.min(...chosen.map((pt) => pt.time)));
  const moved = chosen.map((pt) => ({ time: pt.time + dt, value: change(pt.value) }));
  const taken = new Set(moved.map((pt) => pt.time));
  const rest = points.filter((pt) => !times.has(pt.time) && !taken.has(pt.time));
  return { points: [...rest, ...moved].sort((a, b) => a.time - b.time), times: taken };
}

interface CopiedPoints {
  range: Range;
  points: { offset: number; value: number }[];
}
let clipboard: CopiedPoints | null = null;

export const canPastePoints = (): boolean => !!clipboard?.points.length;

function laneRange(project: Project, trackId: Id, key: string): Range | null {
  const track = findTrack(project, trackId);
  if (!track) return null;
  const info = lanesOf(project, track).find((l) => l.key === key);
  return info ? { min: info.min, max: info.max, curve: info.curve } : null;
}

/** Copy the chosen points. False when none are chosen. */
export function copyPoints(): boolean {
  const { chosen } = usePoints.getState();
  if (!chosen) return false;
  const { project } = useStudio.getState();
  const picked = pointsOf(project, chosen.trackId, chosen.key).filter((pt) => chosen.times.has(pt.time));
  const range = laneRange(project, chosen.trackId, chosen.key);
  if (!picked.length || !range) return false;
  const first = picked[0]!.time;
  clipboard = { range, points: picked.map((pt) => ({ offset: pt.time - first, value: pt.value })) };
  return true;
}

/** Delete the chosen points. False when there are none. */
export function deletePoints(verb = 'Delete'): boolean {
  const { chosen } = usePoints.getState();
  if (!chosen) return false;
  choosePoints(null);
  const { project, edit } = useStudio.getState();
  const points = pointsOf(project, chosen.trackId, chosen.key);
  const left = points.filter((pt) => !chosen.times.has(pt.time));
  // Undo may have taken them away already.
  const gone = points.length - left.length;
  if (gone) edit(gone > 1 ? `${verb} points` : `${verb} point`, (p) => setAutomation(p, chosen.trackId, chosen.key, left));
  return gone > 0;
}

/** Cut the chosen points. False when there are none. */
export function cutPoints(): boolean {
  if (!copyPoints()) return false;
  return deletePoints('Cut');
}

/** Paste copied points at `at`, on the chosen lane (scaling values when the lanes' ranges differ). */
export function pastePoints(at: number, target?: { trackId: Id; key: string }): boolean {
  if (!clipboard?.points.length) return false;
  const { project, selection, edit } = useStudio.getState();
  const { chosen } = usePoints.getState();
  const trackId = target?.trackId ?? chosen?.trackId ?? selection.trackId;
  const track = trackId ? findTrack(project, trackId) : undefined;
  if (!track) return false;
  const key = target?.key ?? (chosen?.trackId === track.id ? chosen.key : shownLane(project, track, useView.getState().automationLane).key);
  const info = lanesOf(project, track).find((l) => l.key === key);
  if (!info) return false;

  const sameRange = info.min === clipboard.range.min && info.max === clipboard.range.max && info.curve === clipboard.range.curve;
  const base = Math.max(0, at);
  const pasted = clipboard.points.map((pt): AutomationPoint => ({
    time: base + pt.offset,
    value: sameRange ? clamp(pt.value, info.min, info.max) : fromPosition(toPosition(pt.value, clipboard!.range), info),
  }));
  const taken = new Set(pasted.map((pt) => pt.time));
  const rest = pointsOf(project, track.id, key).filter((pt) => !taken.has(pt.time));
  const next = [...rest, ...pasted].sort((a, b) => a.time - b.time);
  edit(pasted.length > 1 ? 'Paste points' : 'Paste point', (p) => setAutomation(p, track.id, key, next));
  choosePoints({ trackId: track.id, key, times: taken });
  return true;
}

/** Move all chosen automation points by time or normalized lane height. False when no points are chosen. */
export function nudgePoints(seconds: number, deltaPos: number, held = false): boolean {
  const { chosen } = usePoints.getState();
  if (!chosen) return false;
  const { project, edit, endGesture } = useStudio.getState();
  const range = laneRange(project, chosen.trackId, chosen.key);
  if (!range) return false;
  const points = pointsOf(project, chosen.trackId, chosen.key);
  if (!points.some((pt) => chosen.times.has(pt.time))) return false;
  if (!held) endGesture();
  const next = movePoints(points, chosen.times, seconds, (v) => (
    deltaPos ? fromPosition(toPosition(v, range) + deltaPos, range) : v
  ));
  edit(next.times.size > 1 ? 'Move points' : 'Move point', (p) => setAutomation(p, chosen.trackId, chosen.key, next.points), 'nudge-points');
  choosePoints({ trackId: chosen.trackId, key: chosen.key, times: next.times });
  return true;
}

/** Select all points on the lane of the current point selection. False when no points are chosen. */
export function selectAllPoints(): boolean {
  const { chosen } = usePoints.getState();
  if (!chosen) return false;
  const all = pointsOf(useStudio.getState().project, chosen.trackId, chosen.key);
  if (!all.length) return false;
  choosePoints({ trackId: chosen.trackId, key: chosen.key, times: new Set(all.map((pt) => pt.time)) });
  return true;
}

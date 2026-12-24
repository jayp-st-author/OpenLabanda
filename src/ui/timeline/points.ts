/** Automation points: which are chosen, and the edits on them. */
import { create } from 'zustand';
import type { AutomationPoint, Id, Project } from '../../model/types.ts';
import { setAutomation } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';

export interface ChosenPoints { trackId: Id; key: string; times: ReadonlySet<number> }
export const usePoints = create<{ chosen: ChosenPoints | null }>(() => ({ chosen: null }));
export const choosePoints = (chosen: ChosenPoints | null): void => usePoints.setState({ chosen });

// Delete goes to whatever was chosen last: points or clips, never points someone has moved on from.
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

/** Delete the chosen points. False when there are none. */
export function deletePoints(): boolean {
  const { chosen } = usePoints.getState();
  if (!chosen) return false;
  choosePoints(null);
  const { project, edit } = useStudio.getState();
  const points = pointsOf(project, chosen.trackId, chosen.key);
  const left = points.filter((pt) => !chosen.times.has(pt.time));
  // Undo may have taken them away already.
  const gone = points.length - left.length;
  if (gone) edit(gone > 1 ? 'Delete points' : 'Delete point', (p) => setAutomation(p, chosen.trackId, chosen.key, left));
  return gone > 0;
}

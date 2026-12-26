/** Everything a pointer can do on the clip area. A gesture starts on pointer down and hears every move until it ends. */
import type { AutomationPoint, Id, Project, Region } from '../../model/types.ts';
import {
  automationAt, barLength, clamp, loopTo, mapRegions, moveRegions, newId, regionEnd, setAutomation, snap, straightPoints, stretchTo,
} from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { clips, edit, endGesture, gestureBase, offer, selectedIds, song, soundLength } from '../actions.ts';
import { setFade } from '../dock/audioEdits.ts';
import { allRegions, trimTogether } from '../edits.ts';
import { divisionSeconds } from '../grid.ts';
import type { LaneInfo } from '../lanes.ts';
import { compOf, findComp, joinAt, moveJoin, setJoin } from '../takes.ts';
import { fromPosition, toPosition } from '../range.ts';
import { gridSeconds, transport, useTransportState, useView } from '../session.ts';
import { type ClipHit, clipsInBox, type Row, rowAt, type TrackRow } from './layout.ts';
import { laneY, lanePosition } from './paint.ts';
import { choosePoints, movePoints, pointsOf, usePoints } from './points.ts';

/** Timeline pixels, scroll included. */
export interface Point { x: number; y: number }
export interface Keys { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }
export interface Gesture {
  move(to: Point, keys: Keys): void;
  end(): void;
  /** Escape: leave everything as it was. */
  cancel(): void;
}

const DRAG = 3;
const seconds = (px: number) => px / useView.getState().pps;
const grid = (keys: Keys) => (keys.ctrlKey || keys.metaKey ? 0 : gridSeconds(song()));
/** The time at a place across, on the grid unless Ctrl is held. */
export const timeAt = (x: number, keys: Keys): number => snap(seconds(x), grid(keys));
/** The shortest a drag leaves a clip, so that it can still be seen and grabbed: a step of the grid, or a sixteenth without one. */
const least = (keys: Keys) => grid(keys) || divisionSeconds(song(), '1/16', useView.getState().pps);
/** One that was shorter already stays as it was. */
const leastOf = (r: Region, keys: Keys) => Math.min(r.duration, least(keys));
let count = 0;

/** A drag that edits: every move starts again from the song as it was, and all of it undoes as one step. */
export function editing(label: string, apply: (base: Project, to: Point, keys: Keys) => Project, from: Point, onClick?: () => void): Gesture {
  const key = `drag ${++count}`;
  let moved = false;
  return {
    move(to, keys) {
      if (!moved && Math.abs(to.x - from.x) < DRAG && Math.abs(to.y - from.y) < DRAG) return;
      moved = true;
      edit(label, () => apply(gestureBase(key), to, keys), key);
    },
    end() { if (moved) endGesture(); else onClick?.(); },
    cancel() { useStudio.getState().cancelGesture(key); },
  };
}

const one = (id: Id, change: (r: Region) => Region) => (p: Project) => mapRegions(p, new Set([id]), change);

/** Clips with notes that were just pulled out by an empty bar or more, for the first time, could repeat what they had instead. */
function offerRepeat(before: Project, id: Id, drums: boolean): void {
  const bar = barLength(song()) - 1e-6;
  const was = new Map(allRegions(before).map((r) => [r.id, r]));
  const pulled = new Set(allRegions(song()).flatMap((r) => {
    const old = was.get(r.id);
    if (r.type !== 'midi' || !r.notes.length || r.loopLength || !old || !selectedIds().has(r.id)) return [];
    const end = Math.max(...r.notes.map((n) => n.start + n.duration)) - r.offset;
    return end > 0 && old.duration - end < bar && r.duration - Math.max(old.duration, end) >= bar ? [r.id] : [];
  }));
  if (!pulled.has(id)) return;
  offer('The new part is empty.', drums ? 'Repeat the beat' : 'Repeat the notes', () => {
    edit('Loop clip', (p) => mapRegions(p, pulled, (r) => loopTo({ ...r, duration: was.get(r.id)!.duration }, regionEnd(r))));
  });
}

export function clipGesture(hit: ClipHit, from: Point, keys: Keys, rows: readonly Row[]): Gesture {
  const { region, row, part } = hit;
  const id = region.id;
  const studio = useStudio.getState();
  const wasSelected = selectedIds().has(id);
  choosePoints(null);
  if (keys.shiftKey || keys.ctrlKey || keys.metaKey) {
    const next = new Set(selectedIds());
    if (!next.delete(id)) next.add(id);
    studio.selectRegions(next, row.track.id);
    if (wasSelected) return { move() {}, end() {}, cancel() {} };
  } else studio.selectRegions(wasSelected ? selectedIds() : [id], row.track.id);

  const at = (to: Point, k: Keys) => snap(seconds(to.x), grid(k));
  const trimming = (edge: 'left' | 'right') => {
    const ids = selectedIds();
    return editing(clips(ids.size, 'Trim'), (p, to, k) => trimTogether(p, ids, id, edge, at(to, k), soundLength, least(k)), from);
  };
  const stretching = useView.getState().tool === 'stretch';
  // Where it meets another take, the two change together, so that no hole and no bump appears between them.
  // Several chosen clips are trimmed together instead.
  const together = (part === 'left' || part === 'right') && selectedIds().size > 1;
  const comp = compOf(song(), row.track.id, id);
  const join = stretching || together ? null : joinAt(comp, id, part === 'left' || part === 'fadeIn' ? 'left' : 'right');
  if (comp && join && part !== 'body' && part !== 'loop') {
    const fade = part === 'fadeIn' || part === 'fadeOut';
    return editing(fade ? 'Change crossfade' : 'Move join', (p, to) => {
      const base = findComp(p, comp);
      if (!base) return p;
      return fade ? setJoin(p, base, join.index, 2 * Math.max(0, (seconds(to.x) - join.at) * (part === 'fadeIn' ? 1 : -1))) : moveJoin(p, base, join.index, seconds(to.x));
    }, from);
  }
  switch (part) {
    case 'fadeIn':
      return editing('Change fade', (p, to) => one(id, (r) => setFade(r, 'in', seconds(to.x) - r.start))(p), from);
    case 'fadeOut':
      return editing('Change fade', (p, to) => one(id, (r) => setFade(r, 'out', regionEnd(r) - seconds(to.x)))(p), from);
    case 'loop':
      return editing('Loop clip', (p, to, k) => one(id, (r) => loopTo(r, Math.max(at(to, k), r.start + leastOf(r, k))))(p), from);
    case 'left':
      if (stretching) {
        return editing('Stretch clip', (p, to, k) => one(id, (r) => {
          const start = clamp(at(to, k), 0, regionEnd(r) - leastOf(r, k));
          return { ...stretchTo(r, regionEnd(r) - start), start };
        })(p), from);
      }
      return trimming('left');
    case 'right': {
      if (stretching) return editing('Stretch clip', (p, to, k) => one(id, (r) => stretchTo(r, Math.max(leastOf(r, k), at(to, k) - r.start)))(p), from);
      const before = song(), drag = trimming('right');
      return { ...drag, end() { drag.end(); offerRepeat(before, id, row.track.kind === 'drums'); } };
    }
  }

  const tracks = rows.filter((r) => r.type === 'track');
  const down = (to: Point) => {
    const target = rowAt(rows, clamp(to.y, 0, (rows.at(-1)?.y ?? 0) + 1));
    return target?.type === 'track' && tracks.includes(target) ? target.index - row.index : 0;
  };
  const shift = (to: Point, k: Keys) => snap(region.start + seconds(to.x - from.x), grid(k)) - region.start;
  // The copies keep their ids through the whole drag, so they can stay selected.
  const ids = selectedIds();
  const copies = keys.altKey ? new Map([...ids].map((id) => [id, newId()])) : null;
  const moving = copies ? new Set(copies.values()) : ids;
  const deselectOthers = () => { if (wasSelected && !keys.shiftKey && !useView.getState().choosing) studio.selectRegions([id], row.track.id); };
  return editing(keys.altKey ? 'Duplicate clip' : 'Move clip', (p, to, k) => {
    if (copies) {
      p = mapRegions(p, ids, (r) => [r, { ...r, id: copies.get(r.id)! }]);
      if (selectedIds().has(id)) queueMicrotask(() => studio.selectRegions(moving));
    }
    return moveRegions(p, moving, shift(to, k), down(to));
  }, from, deselectOthers);
}

export type Box = { x0: number; y0: number; x1: number; y1: number } | null;

/** Drag over empty space to choose clips; a plain click moves the playhead there. */
export function marqueeGesture(from: Point, keys: Keys, rows: readonly Row[], show: (box: Box) => void): Gesture {
  const studio = useStudio.getState();
  const before = selectedIds();
  const keep = keys.shiftKey || keys.ctrlKey || keys.metaKey ? before : new Set<Id>();
  const row = rowAt(rows, from.y);
  let moved = false;
  choosePoints(null);
  return {
    move(to) {
      if (!moved && Math.hypot(to.x - from.x, to.y - from.y) < DRAG) return;
      moved = true;
      show({ x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) });
      studio.selectRegions([...keep, ...clipsInBox(rows, from, to, useView.getState().pps)]);
    },
    end() {
      show(null);
      if (moved) return;
      if (row?.type === 'track') studio.selectTrack(row.track.id);
      else studio.selectRegions([]);
      if (!useTransportState.getState().playing) transport.seek(snap(seconds(from.x), grid(keys)));
    },
    cancel() { show(null); studio.selectRegions(before); },
  };
}

/**
 * A finger's tap: the playhead goes there, also while the song plays, and what is there is chosen.
 * So a tap inside a clip is all it takes before Split. In Choose several mode, tapping clips toggles them.
 */
export function tap(at: Point, hit: ClipHit | null, row: Row | undefined): void {
  const studio = useStudio.getState();
  choosePoints(null);
  if (useView.getState().choosing) {
    if (hit) {
      const next = new Set(selectedIds());
      if (!next.delete(hit.region.id)) next.add(hit.region.id);
      studio.selectRegions(next, hit.row.track.id);
    } else {
      useView.setState({ choosing: false });
    }
    return;
  }
  if (hit) studio.selectRegions([hit.region.id], hit.row.track.id);
  else studio.selectTrack(row?.type === 'track' ? row.track.id : null);
  transport.seek(snap(seconds(at.x), gridSeconds(song())));
}

const REACH = 8;
/** Half of a 44-pixel touch target, so fingers can grab small automation points without making them bulky. */
const TOUCH_REACH = 22;

/** The automation point under the pointer, if any. */
export function pointAt(row: TrackRow, info: LaneInfo, at: Point, touch = false): AutomationPoint | undefined {
  const { pps } = useView.getState();
  const reach = touch ? TOUCH_REACH : REACH;
  let best: AutomationPoint | undefined;
  let bestDist = Infinity;
  for (const pt of row.track.automation[info.key] ?? []) {
    const dx = Math.abs(pt.time * pps - at.x);
    const dy = Math.abs(row.y + laneY(row, info, pt.value) - at.y);
    if (dx <= reach && dy <= reach) {
      const d = Math.hypot(dx, dy);
      if (d < bestDist) { bestDist = d; best = pt; }
    }
  }
  return best;
}

/** Whether `at` sits within reach of the automation line itself. */
export function nearLine(row: TrackRow, info: LaneInfo, at: Point, touch = false): boolean {
  const { pps } = useView.getState();
  const points = row.track.automation[info.key] ?? [];
  const value = automationAt(straightPoints(info.key, points), Math.max(0, at.x / pps)) ?? info.value;
  return Math.abs(row.y + laneY(row, info, value) - at.y) <= (touch ? TOUCH_REACH : REACH);
}

/** Add one automation point at a tapped position on the line, in one undoable step. */
export function addLanePoint(row: TrackRow, info: LaneInfo, at: Point): void {
  const trackId = row.track.id;
  const time = Math.max(0, snap(seconds(at.x), gridSeconds(song())));
  const value = automationAt(straightPoints(info.key, pointsOf(song(), trackId, info.key)), time) ?? info.value;
  useStudio.getState().selectTrack(trackId);
  edit('Add point', (p) => {
    const points = pointsOf(p, trackId, info.key).filter((pt) => pt.time !== time);
    return setAutomation(p, trackId, info.key, [...points, { time, value }]);
  });
  choosePoints({ trackId, key: info.key, times: new Set([time]) });
}

/** Press on a point to move it, elsewhere to add one. Shift adds to the choice, or draws a box around points. */
export function laneGesture(row: TrackRow, info: LaneInfo, from: Point, keys: Keys, show: (box: Box) => void, touch = false): Gesture {
  const trackId = row.track.id;
  const { key } = info;
  useStudio.getState().selectTrack(trackId);
  const old = usePoints.getState().chosen;
  const kept = old?.trackId === trackId && old.key === key ? old.times : new Set<number>();
  const hit = pointAt(row, info, from, touch);

  if (!hit && keys.shiftKey) {
    let dragged = false;
    return {
      move(to) {
        if (!dragged && Math.hypot(to.x - from.x, to.y - from.y) < DRAG) return;
        dragged = true;
        const box = { x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) };
        show(box);
        const { pps } = useView.getState();
        const inside = pointsOf(song(), trackId, key).filter((pt) => {
          const y = row.y + laneY(row, info, pt.value);
          return pt.time * pps >= box.x0 && pt.time * pps <= box.x1 && y >= box.y0 && y <= box.y1;
        });
        choosePoints({ trackId, key, times: new Set([...kept, ...inside.map((pt) => pt.time)]) });
      },
      end() {
        show(null);
        if (dragged) return;
        // Shift+click on empty line adds a point and keeps the rest chosen.
        const time = Math.max(0, snap(seconds(from.x), grid(keys)));
        const added = { time, value: fromPosition(lanePosition(row, from.y - row.y), info) };
        edit('Add point', (p) => setAutomation(p, trackId, key, [...pointsOf(p, trackId, key).filter((pt) => pt.time !== time), added]));
        choosePoints({ trackId, key, times: new Set([...kept, time]) });
      },
      cancel() { show(null); choosePoints(old); },
    };
  }

  const time = hit?.time ?? Math.max(0, snap(seconds(from.x), grid(keys)));
  const mergeKey = `point ${++count}`;
  const added = { time, value: fromPosition(lanePosition(row, from.y - row.y), info) };
  const initial = (p: Project) => {
    const points = pointsOf(p, trackId, key);
    return hit ? points : [...points.filter((pt) => pt.time !== time), added];
  };
  if (!hit) edit('Add point', (p) => setAutomation(p, trackId, key, initial(p)), mergeKey);
  const times = hit && kept.has(hit.time) ? kept : new Set([...(hit && keys.shiftKey ? kept : []), time]);
  choosePoints({ trackId, key, times });

  const start = time;
  let moved = false;
  return {
    move(to, k) {
      if (!moved && Math.hypot(to.x - from.x, to.y - from.y) < DRAG) return;
      moved = true;
      const dt = snap(start + seconds(to.x - from.x), grid(k)) - start;
      const dv = lanePosition(row, to.y - row.y) - lanePosition(row, from.y - row.y);
      const base = gestureBase(mergeKey);
      const next = movePoints(initial(base), times, dt, (v) => fromPosition(toPosition(v, info) + dv, info));
      edit(hit ? 'Move point' : 'Add point', () => setAutomation(base, trackId, key, next.points), mergeKey);
      choosePoints({ trackId, key, times: next.times });
    },
    end: endGesture,
    cancel() {
      useStudio.getState().cancelGesture(mergeKey);
      choosePoints(null);
    },
  };
}

/** Where everything sits on the timeline, and what is under the pointer. Pixels, no drawing. */
import type { Id, Project, Region, Track, TrackGroup } from '../../model/types.ts';
import { slopeOf } from '../../engine/regions.ts';
import { regionEnd } from '../../model/ops.ts';

export const TRACK_HEIGHT = 72;
/** A folded track: its name in one line, and clips just high enough to see where they are. */
export const FOLDED_HEIGHT = 32;
export const GROUP_HEIGHT = 32;
export const LANE_HEIGHT = 56;
/** The dark strip at the end of every row, which sets it apart from the next. heads.css draws the same one. */
export const GAP = 5;
/** On phones each track's name stands above its clips, as high as a finger needs, and the clips are a little lower. */
export const NAME_HEIGHT = 36;
const PHONE = { track: 52 - GAP, group: 44, take: 48, foot: 52 };
/** Takes unfold under their track, with a line of buttons below the last one. */
export const TAKE_HEIGHT = 40;
export const TAKES_FOOT = 34;
/** The strip at the top of a clip that holds its name. */
export const CLIP_HEADER = 15;

export type Row =
  | { type: 'group'; group: TrackGroup; tracks: Track[]; y: number; height: number }
  | {
    type: 'track'; track: Track; index: number; y: number; height: number; clipHeight: number; inGroup: boolean;
    /** How many takes are unfolded, how far below `y` they begin, and how high each is. */
    takes: number; takesTop: number; takeHeight: number;
  };
export type TrackRow = Extract<Row, { type: 'track' }>;

/**
 * Tracks in song order. A group's header goes above its first track and its other tracks follow it,
 * so a group always reads as one block even if its tracks are apart in the song. `open` is how many takes
 * each track shows. On phones nothing is folded.
 */
export function layoutRows(p: Project, rowScale: number, automation: boolean, phone = false, open: Readonly<Record<Id, number>> = {}, folded?: ReadonlySet<Id>): Row[] {
  const rows: Row[] = [];
  const done = new Set<Id>();
  const full = Math.round((phone ? PHONE.track : TRACK_HEIGHT) * rowScale);
  const takeHeight = phone ? PHONE.take : TAKE_HEIGHT;
  let y = 0;
  const groupHeight = (phone ? PHONE.group : GROUP_HEIGHT) + GAP;
  const push = (track: Track, inGroup: boolean) => {
    if (phone) y += NAME_HEIGHT;
    const clipHeight = !phone && folded?.has(track.id) ? Math.min(FOLDED_HEIGHT, full) : full;
    const takesTop = clipHeight + (automation ? LANE_HEIGHT : 0);
    const takes = open[track.id] ?? 0;
    const height = takesTop + (takes ? takes * takeHeight + (phone ? PHONE.foot : TAKES_FOOT) : 0) + GAP;
    rows.push({ type: 'track', track, index: p.tracks.indexOf(track), y, height, clipHeight, inGroup, takes, takesTop, takeHeight });
    y += height;
  };
  for (const track of p.tracks) {
    const group = p.groups.find((g) => g.id === track.groupId);
    if (!group) { push(track, false); continue; }
    if (done.has(group.id)) continue;
    done.add(group.id);
    const tracks = p.tracks.filter((t) => t.groupId === group.id);
    rows.push({ type: 'group', group, tracks, y, height: groupHeight });
    y += groupHeight;
    if (!group.collapsed) for (const t of tracks) push(t, true);
  }
  return rows;
}

export const rowsHeight = (rows: readonly Row[]): number => { const r = rows.at(-1); return r ? r.y + r.height : 0; };
/** The space for a name belongs to the row under it. */
export const rowAt = (rows: readonly Row[], y: number): Row | undefined => (y < 0 ? undefined : rows.find((r) => y < r.y + r.height));

export type ClipPart = 'body' | 'left' | 'right' | 'fadeIn' | 'fadeOut' | 'loop' | 'takes';
export interface ClipHit { region: Region; row: TrackRow; part: ClipPart }

export interface HitOptions {
  /** Regions with a take menu. */
  takes?: ReadonlySet<Id>;
  /** Handles show on chosen clips only, so small clips stay easy to grab. */
  selected?: ReadonlySet<Id>;
  /** A finger: chosen clips get wide edges, and the others only a body. */
  touch?: boolean;
}

const EDGE = 6;
/** Half of a 44 px target. */
const FINGER = 22;
export const TAKES_WIDTH = 30;

/** Edges reach outside the clip, so that even a short one keeps a middle to move it by. */
function fingerPart(r: Region, x: number, top: number, clipHeight: number, pps: number): ClipPart | null {
  const left = r.start * pps;
  const right = regionEnd(r) * pps;
  const width = right - left;
  if (x < left - FINGER || x > right + FINGER) return null;
  if (r.type === 'audio' && width > 120 && top < clipHeight * 0.45) {
    if (Math.abs(x - left - Math.max(slopeOf(r, 'in').reach * pps, 5)) <= FINGER) return 'fadeIn';
    if (Math.abs(right - Math.max(slopeOf(r, 'out').reach * pps, 5) - x) <= FINGER) return 'fadeOut';
  }
  const inside = Math.min(FINGER, width / 4);
  return x < left + inside ? 'left' : x > right - inside ? 'right' : 'body';
}

/** `x`, `y` in timeline pixels: scroll included, zero at bar 1. The clip drawn last wins. */
export function hitClip(rows: readonly Row[], x: number, y: number, pps: number, options: HitOptions = {}): ClipHit | null {
  const row = rowAt(rows, y);
  if (row?.type !== 'track' || y - row.y >= row.clipHeight) return null;
  const top = y - row.y;
  if (top < 0) return null;
  if (options.touch) {
    for (const region of row.track.regions) {
      const part = options.selected?.has(region.id) && fingerPart(region, x, top, row.clipHeight, pps);
      if (part) return { region, row, part };
    }
  }
  for (let i = row.track.regions.length - 1; i >= 0; i--) {
    const region = row.track.regions[i]!;
    const left = region.start * pps;
    const right = regionEnd(region) * pps;
    if (x < left - 2 || x > right + 2) continue;
    const width = right - left;
    const hit = (part: ClipPart): ClipHit => ({ region, row, part });
    if (options.touch) return hit('body');
    if (width > 40 && options.selected?.has(region.id)) {
      const fadeY = top >= CLIP_HEADER && top < CLIP_HEADER + 13;
      if (region.type === 'audio' && fadeY) {
        if (Math.abs(x - left - Math.max(slopeOf(region, 'in').reach * pps, 5)) <= 7) return hit('fadeIn');
        if (Math.abs(right - Math.max(slopeOf(region, 'out').reach * pps, 5) - x) <= 7) return hit('fadeOut');
      }
      if (x > right - 12 && top > row.clipHeight - 16) return hit('loop');
    }
    if (options.takes?.has(region.id) && top < CLIP_HEADER && x > right - TAKES_WIDTH && width > TAKES_WIDTH * 2) return hit('takes');
    const edge = Math.min(EDGE, width / 4);
    if (x < left + edge) return hit('left');
    if (x > right - edge) return hit('right');
    return hit('body');
  }
  return null;
}

/** Clips touched by a rectangle, in timeline pixels, given by any two opposite corners. */
export function clipsInBox(rows: readonly Row[], a: { x: number; y: number }, b: { x: number; y: number }, pps: number): Id[] {
  const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return rows.flatMap((row) => (
    row.type === 'track' && row.y < y1 && row.y + row.clipHeight > y0
      ? row.track.regions.filter((r) => r.start * pps < x1 && regionEnd(r) * pps > x0).map((r) => r.id)
      : []
  ));
}

/** End of the last clip, in seconds. */
export const contentEnd = (p: Project): number => (
  Math.max(0, ...p.tracks.flatMap((t) => [
    ...t.regions.map(regionEnd), t.exact && t.playback === 'exact' ? p.assets[t.exact.assetId]?.duration ?? 0 : 0,
  ]))
);

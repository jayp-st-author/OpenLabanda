/** Where everything sits on the timeline, and what is under the pointer. Pixels, no drawing. */
import type { Id, Project, Region, Track, TrackGroup } from '../../model/types.ts';
import { regionEnd } from '../../model/ops.ts';

export const TRACK_HEIGHT = 72;
export const GROUP_HEIGHT = 32;
export const LANE_HEIGHT = 56;
/** The strip at the top of a clip that holds its name. */
export const CLIP_HEADER = 15;

export type Row =
  | { type: 'group'; group: TrackGroup; tracks: Track[]; y: number; height: number }
  | { type: 'track'; track: Track; index: number; y: number; height: number; clipHeight: number; inGroup: boolean };
export type TrackRow = Extract<Row, { type: 'track' }>;

/**
 * Tracks in song order. A group's header goes above its first track and its other tracks follow it,
 * so a group always reads as one block even if its tracks are apart in the song.
 */
export function layoutRows(p: Project, rowScale: number, automation: boolean): Row[] {
  const rows: Row[] = [];
  const done = new Set<Id>();
  const clipHeight = Math.round(TRACK_HEIGHT * rowScale);
  const height = clipHeight + (automation ? LANE_HEIGHT : 0);
  let y = 0;
  const push = (track: Track, inGroup: boolean) => {
    rows.push({ type: 'track', track, index: p.tracks.indexOf(track), y, height, clipHeight, inGroup });
    y += height;
  };
  for (const track of p.tracks) {
    const group = p.groups.find((g) => g.id === track.groupId);
    if (!group) { push(track, false); continue; }
    if (done.has(group.id)) continue;
    done.add(group.id);
    const tracks = p.tracks.filter((t) => t.groupId === group.id);
    rows.push({ type: 'group', group, tracks, y, height: GROUP_HEIGHT });
    y += GROUP_HEIGHT;
    if (!group.collapsed) for (const t of tracks) push(t, true);
  }
  return rows;
}

export const rowsHeight = (rows: readonly Row[]): number => { const r = rows.at(-1); return r ? r.y + r.height : 0; };
export const rowAt = (rows: readonly Row[], y: number): Row | undefined => rows.find((r) => y >= r.y && y < r.y + r.height);

export type ClipPart = 'body' | 'left' | 'right' | 'fadeIn' | 'fadeOut' | 'loop' | 'takes';
export interface ClipHit { region: Region; row: TrackRow; part: ClipPart }

export interface HitOptions {
  /** Regions with a take menu. */
  takes?: ReadonlySet<Id>;
  /** Handles show on chosen clips only, so small clips stay easy to grab. */
  selected?: ReadonlySet<Id>;
}

const EDGE = 6;
export const TAKES_WIDTH = 30;

/** `x`, `y` in timeline pixels: scroll included, zero at bar 1. The clip drawn last wins. */
export function hitClip(rows: readonly Row[], x: number, y: number, pps: number, options: HitOptions = {}): ClipHit | null {
  const row = rowAt(rows, y);
  if (row?.type !== 'track' || y - row.y >= row.clipHeight) return null;
  const top = y - row.y;
  for (let i = row.track.regions.length - 1; i >= 0; i--) {
    const region = row.track.regions[i]!;
    const left = region.start * pps;
    const right = regionEnd(region) * pps;
    if (x < left - 2 || x > right + 2) continue;
    const width = right - left;
    const hit = (part: ClipPart): ClipHit => ({ region, row, part });
    if (width > 40 && options.selected?.has(region.id)) {
      const fadeY = top >= CLIP_HEADER && top < CLIP_HEADER + 13;
      if (region.type === 'audio' && fadeY) {
        if (Math.abs(x - left - Math.max(region.fadeIn * pps, 5)) <= 7) return hit('fadeIn');
        if (Math.abs(right - Math.max(region.fadeOut * pps, 5) - x) <= 7) return hit('fadeOut');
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

/** Draws the clip area. Only what is on screen, straight from the song. */
import type { AudioRegion, Id, MidiRegion, Project, Region } from '../../model/types.ts';
import { automationAt, loopStart, phaseOf, regionEnd, straightPoints } from '../../model/ops.ts';
import { isOurs, isUncut, pieceOf } from '../../engine/kept.ts';
import { envelope, type Faded, slopeOf } from '../../engine/regions.ts';
import { originalId } from '../edits.ts';
import { gridLines } from '../grid.ts';
import type { LaneInfo } from '../lanes.ts';
import { toPosition } from '../range.ts';
import { CLIP_HEADER, GAP, LANE_HEIGHT, type Row, rowsHeight, TAKES_WIDTH, type TrackRow } from './layout.ts';
import type { Comp } from '../takes.ts';
import { levelFor, type Peaks, peakBetween } from './peaks.ts';

export const INK = { bg: '#171412', text: '#f3eadb', dim: '#b0a493', lamp: '#b9a5f0', rec: '#ff5a45', line: '#3a342f' };
export const FONT = '"Barlow Semi Condensed", system-ui, sans-serif';

const mixed = new Map<string, string>();
/** `a` with a share of `b` in it. Both "#rrggbb". */
export function mix(a: string, b: string, share: number): string {
  const key = a + b + share;
  let out = mixed.get(key);
  if (!out) {
    const part = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) || 0;
    out = `rgb(${[0, 1, 2].map((i) => Math.round(part(a, i) * (1 - share) + part(b, i) * share)).join(' ')})`;
    mixed.set(key, out);
  }
  return out;
}

/**
 * The colours of a clip: a dark ground of the track's colour, a darker strip for the name, and the sound in the full
 * colour. A chosen clip is lighter, besides its outline, and a muted one grey. The name reads 4.5:1 or better on any colour.
 */
export function clipColors(track: string, muted: boolean, selected: boolean): { ground: string; strip: string; wave: string } {
  const wave = muted ? '#7a7067' : track;
  return { ground: mix(wave, INK.bg, selected ? 0.52 : 0.62), strip: mix(wave, INK.bg, selected ? 0.66 : 0.74), wave };
}

export interface LiveTake { trackId: Id; start: number; end: number; /** Loudness per step, 0..1. */ levels: readonly number[]; step: number }

export interface Scene {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  pps: number;
  snapSeconds: number;
  project: Project;
  rows: readonly Row[];
  selected: ReadonlySet<Id>;
  trackId: Id | null;
  peaks(assetId: Id): Peaks | null;
  /** "2/4" for a clip with takes. */
  takeLabel(r: Region): string | null;
  lane(row: TrackRow): LaneInfo | null;
  pointSelected(trackId: Id, key: string, time: number): boolean;
  /** Marquee, in timeline pixels. */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  live: readonly LiveTake[];
  /** The takes unfolded under a track. */
  comp?(trackId: Id): Comp | null;
  /** Handles for fingers on the chosen clips. */
  touch?: boolean;
}

export function paintTimeline(s: Scene): void {
  const { ctx, width, height, scrollX, scrollY, pps, project } = s;
  ctx.fillStyle = INK.bg;
  ctx.fillRect(0, 0, width, height);
  const visible = s.rows.filter((r) => r.y + r.height > scrollY && r.y < scrollY + height);
  // Every row lies on a hint of its track's colour. On phones that begins at the name, above the clips.
  let top = 0;
  for (const row of s.rows) {
    const bottom = row.y + row.height;
    if (bottom > scrollY && top < scrollY + height) {
      ctx.fillStyle = row.type === 'group' ? '#1c1815' : row.track.id === s.trackId ? mix(row.track.color, '#2a2420', 0.9) : mix(row.track.color, '#1f1b18', 0.93);
      ctx.fillRect(0, top - scrollY, width, bottom - top);
    }
    top = bottom;
  }
  // Below the last track there is nothing to line up with.
  const end = s.rows.length ? Math.min(height, rowsHeight(s.rows) - scrollY) : height;
  const from = scrollX / pps;
  const to = (scrollX + width) / pps;
  for (const line of gridLines(project, from, to, pps, s.snapSeconds)) {
    ctx.fillStyle = line.level === 'bar' ? INK.line : line.level === 'beat' ? '#2a2521' : '#221e1b';
    ctx.globalAlpha = line.level === 'bar' ? 1 : 0.6;
    ctx.fillRect(Math.round(line.time * pps - scrollX), 0, 1, end);
  }
  ctx.globalAlpha = 1;
  if (project.loop.enabled) {
    ctx.fillStyle = '#b9a5f00b';
    ctx.fillRect(project.loop.start * pps - scrollX, 0, (project.loop.end - project.loop.start) * pps, height);
  }
  for (const row of visible) {
    if (row.type === 'group' && row.group.collapsed) paintGroup(s, row);
    ctx.fillStyle = '#0d0b0a';
    ctx.fillRect(0, row.y + row.height - GAP - scrollY, width, GAP);
    if (row.type === 'group') continue;
    if (!s.touch || row.y + row.clipHeight > scrollY) {
      if (!row.track.regions.length && isUncut(row.track)) paintRender(s, row);
      for (const r of row.track.regions) if (r.start < to && regionEnd(r) > from) paintClip(s, row, r);
    }
    for (const take of s.live) if (take.trackId === row.track.id) paintLive(s, row, take);
    const info = s.lane(row);
    if (info) paintLane(s, row, info);
    const comp = row.takes ? s.comp?.(row.track.id) : null;
    if (comp) paintTakes(s, row, comp);
  }
  if (s.box) {
    const { x0, y0, x1, y1 } = s.box;
    ctx.fillStyle = '#b9a5f018';
    ctx.strokeStyle = INK.lamp;
    ctx.lineWidth = 1;
    ctx.fillRect(x0 - scrollX, y0 - scrollY, x1 - x0, y1 - y0);
    ctx.strokeRect(x0 - scrollX + 0.5, y0 - scrollY + 0.5, x1 - x0, y1 - y0);
  }
}

function paintGroup({ ctx, scrollX, scrollY, pps, width }: Scene, row: Extract<Row, { type: 'group' }>): void {
  const h = Math.max(2, (row.height - GAP - 8) / row.tracks.length);
  row.tracks.forEach((t, i) => {
    ctx.fillStyle = mix(t.color, INK.bg, 0.4);
    for (const r of t.regions) {
      const x = r.start * pps - scrollX;
      if (x < width && x + r.duration * pps > 0) ctx.fillRect(x, row.y - scrollY + 4 + i * h, Math.max(1, r.duration * pps - 1), Math.max(1, h - 1));
    }
  });
}

/** An Exact track without clips still shows the sound it plays. */
function paintRender(s: Scene, row: TrackRow): void {
  const { assetId } = row.track.exact!;
  const duration = s.project.assets[assetId]?.duration ?? 0;
  s.ctx.fillStyle = mix(row.track.color, INK.bg, 0.45);
  paintWave(s, {
    start: 0, duration, offset: 0, loopLength: 0, gain: 1, fadeIn: 0, fadeOut: 0, playbackRate: 1, reversed: false, assetId,
  }, row.y - s.scrollY + 4, row.clipHeight - 8);
}

function paintClip(s: Scene, row: TrackRow, r: Region): void {
  const { ctx, pps, scrollX, scrollY, width } = s;
  const left = Math.round(r.start * pps - scrollX);
  const right = Math.max(left + 2, Math.round(regionEnd(r) * pps - scrollX));
  const top = row.y - scrollY + 2;
  const h = row.clipHeight - 5;
  const w = right - left - 1;
  const selected = s.selected.has(r.id);
  const { ground, strip, wave } = clipColors(row.track.color, r.muted, selected);
  const piece = r.type === 'audio' ? pieceOf(row.track, r) : undefined;
  const exact = row.track.playback === 'exact' && !isOurs(row.track, r);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, w, h, Math.min(4, w / 2));
  ctx.fillStyle = ground;
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = strip;
  ctx.fillRect(left, top, w, CLIP_HEADER);

  const bodyTop = top + CLIP_HEADER + 2;
  const bodyHeight = h - CLIP_HEADER - 5;
  ctx.fillStyle = wave;
  if (r.type === 'audio') paintWave(s, piece ? asRendered(r, row.track.exact!.assetId, piece.shift!) : r, bodyTop, bodyHeight);
  else paintNotes(s, r, bodyTop, bodyHeight);

  // Marks closer together than this are only a smear, and there could be millions.
  if (r.loopLength * pps >= 4) {
    ctx.fillStyle = INK.bg;
    for (let t = loopStart(r) + r.loopLength; t < regionEnd(r) - 1e-6; t += r.loopLength) {
      const x = Math.round(t * pps - scrollX);
      if (x < 0) { t += Math.floor(-x / pps / r.loopLength) * r.loopLength; continue; }
      if (x > width) break;
      ctx.fillRect(x, top + CLIP_HEADER, 1, h);
      ctx.beginPath();
      ctx.moveTo(x - 4, top); ctx.lineTo(x + 5, top); ctx.lineTo(x + 0.5, top + 5);
      ctx.fill();
    }
  }
  paintFades(s, r, left, right - 1, top + CLIP_HEADER, h - CLIP_HEADER, selected, s.touch ? 6 : 3.5);
  if (exact) { ctx.fillStyle = row.track.color; ctx.fillRect(left, top, w, 3); }
  paintHeader(s, r, Math.max(left, 0), right, top + (exact ? 1 : 0), exact);
  if (selected && s.touch) {
    ctx.fillStyle = INK.text;
    for (const x of w > 24 ? [left + 4, right - 8] : []) ctx.fillRect(x, top + h - 22, 3, 16);
  } else if (selected && w > 40) {
    // Loop handle: a turned-back corner.
    ctx.fillStyle = INK.text;
    ctx.beginPath();
    ctx.moveTo(right - 3, top + h - 13); ctx.lineTo(right - 3, top + h - 3); ctx.lineTo(right - 13, top + h - 3);
    ctx.fill();
  }
  ctx.restore();
  if (selected) {
    ctx.strokeStyle = INK.lamp;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(left + 1, top + 1, Math.max(1, w - 2), h - 2, Math.min(3, w / 2));
    ctx.stroke();
  }
}

function paintHeader({ ctx, takeLabel }: Scene, r: Region, left: number, right: number, top: number, exact: boolean): void {
  let x = left + 6;
  const room = right - left;
  if (room < 18) return;
  ctx.fillStyle = INK.text;
  ctx.font = `500 11px ${FONT}`;
  ctx.textBaseline = 'middle';
  const y = top + CLIP_HEADER / 2 + 0.5;
  if (exact) {
    ctx.fillRect(x, y - 1, 7, 5);
    ctx.strokeStyle = INK.text;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x + 3.5, y - 1.5, 2.2, Math.PI, 0);
    ctx.stroke();
    x += 11;
  }
  const takes = room > TAKES_WIDTH * 2 ? takeLabel(r) : null;
  if (takes) {
    ctx.textAlign = 'right';
    ctx.fillText(`${takes} ▾`, right - 6, y);
    ctx.textAlign = 'left';
  }
  if (x > right - 8) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, top - 2, right - x - (takes ? TAKES_WIDTH + 4 : 5), CLIP_HEADER + 2);
  ctx.clip();
  const marks = r.type === 'audio' ? [r.reversed && 'reversed', r.pitchShift && `${r.pitchShift > 0 ? '+' : ''}${+r.pitchShift.toFixed(2)} st`] : [];
  const extra = [r.muted && 'muted', ...marks].filter(Boolean).join(', ');
  ctx.fillText(extra ? `${r.name} (${extra})` : r.name, x, y);
  ctx.restore();
}

type Wave = Faded & Pick<AudioRegion, 'offset' | 'loopLength' | 'loopPhase' | 'playbackRate' | 'reversed' | 'assetId'>;

/** In Exact a clip shows the part of the original render it plays, which may have moved along with it. */
const asRendered = (r: Region, assetId: Id, shift: number): Wave => ({
  start: r.start, duration: r.duration, offset: r.start - shift, loopLength: 0, gain: 1, fadeIn: 0, fadeOut: 0, playbackRate: 1, reversed: false, assetId,
});

function paintWave({ ctx, pps, scrollX, width, peaks: find }: Scene, r: Wave, top: number, height: number): void {
  const peaks = find(r.assetId);
  if (!peaks || height < 4) return;
  const mid = top + height / 2;
  const half = height / 2;
  const x0 = Math.max(0, Math.floor(r.start * pps - scrollX));
  const x1 = Math.min(width, Math.ceil((r.start + r.duration) * pps - scrollX));
  const level = levelFor(peaks, peaks.sampleRate * r.playbackRate / pps);
  const length = peaks.length / peaks.sampleRate;
  const step = r.playbackRate / pps;
  const loud = envelope(r);
  const phase = phaseOf(r);
  ctx.beginPath();
  for (let x = x0; x < x1; x++) {
    const t = Math.max(0, (scrollX + x) / pps - r.start);
    const content = r.offset + (r.loopLength > 0 ? (phase + t) % r.loopLength : t) * r.playbackRate;
    const [lo, hi] = r.reversed ? peakBetween(peaks, level, length - content - step, length - content) : peakBetween(peaks, level, content, content + step);
    const g = loud?.(r.start + t) ?? 1;
    const a = Math.min(1, hi * g) * half;
    const b = Math.max(-1, lo * g) * half;
    ctx.rect(x, mid - a, 1, Math.max(1, a - b));
  }
  ctx.fill();
}

function paintNotes({ ctx, pps, scrollX, width }: Scene, r: MidiRegion, top: number, height: number): void {
  if (!r.notes.length) return;
  let lo = 127;
  let hi = 0;
  for (const n of r.notes) { if (n.pitch < lo) lo = n.pitch; if (n.pitch > hi) hi = n.pitch; }
  // At least an octave, so one repeated note isn't a slab.
  const pad = Math.max(0, 12 - (hi - lo)) / 2;
  const line = height / (hi - lo + pad * 2 + 1);
  const repeat = r.loopLength || r.duration;
  const begin = loopStart(r);
  const first = Math.max(0, Math.floor((scrollX / pps - begin) / repeat));
  // Repeats narrower than a pixel or two: some of them look the same as all.
  const step = Math.max(1, Math.ceil(2 / (repeat * pps)));
  for (let k = first; begin + k * repeat < regionEnd(r); k += step) {
    const zero = begin + k * repeat;
    const partStart = Math.max(r.start, zero);
    if (partStart * pps - scrollX > width) break;
    const partEnd = Math.min(regionEnd(r), zero + repeat);
    for (const n of r.notes) {
      const a = Math.max(partStart, zero + n.start - r.offset);
      const b = Math.min(partEnd, zero + n.start - r.offset + n.duration);
      const x = a * pps - scrollX;
      if (a >= partEnd || b < partStart || x > width) continue;
      ctx.fillRect(x, top + (hi + pad - n.pitch) * line, Math.max(2, (b - a) * pps - 1), Math.max(1.5, line - 0.5));
    }
  }
}

function paintFades({ ctx, pps }: Scene, r: Region, left: number, right: number, top: number, height: number, handles: boolean, radius: number): void {
  if (r.type !== 'audio') return;
  const edges = [[left, slopeOf(r, 'in'), 1], [right, slopeOf(r, 'out'), -1]] as const;
  for (const [x, { reach, low, high }, dir] of edges) {
    const w = reach * pps;
    const y = (level: number) => top + height * (1 - level);
    if (w >= 1) {
      ctx.fillStyle = '#171412a0';
      ctx.beginPath();
      ctx.moveTo(x, top); ctx.lineTo(x + w * dir, top); ctx.lineTo(x + w * dir, y(high)); ctx.lineTo(x, y(low));
      ctx.fill();
      ctx.strokeStyle = INK.text;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y(low)); ctx.lineTo(x + w * dir, y(high));
      ctx.stroke();
    }
    if (handles && right - left > 40) {
      ctx.fillStyle = INK.text;
      ctx.beginPath();
      ctx.arc(x + Math.max(w, radius + 1.5) * dir, top + radius + 2.5, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function paintLive({ ctx, pps, scrollX, scrollY, width }: Scene, row: TrackRow, take: LiveTake): void {
  const left = take.start * pps - scrollX;
  const right = take.end * pps - scrollX;
  const top = row.y - scrollY + 2;
  const h = row.clipHeight - 5;
  ctx.fillStyle = mix(INK.rec, INK.bg, 0.72);
  ctx.fillRect(left, top, Math.max(1, right - left), h);
  ctx.fillStyle = mix(INK.rec, INK.text, 0.25);
  ctx.beginPath();
  const samples = 1 / pps / take.step;
  for (let x = Math.max(0, Math.floor(left)); x < Math.min(width, right); x++) {
    const i = Math.floor(((x + scrollX) / pps - take.start) / take.step);
    let v = 0;
    for (let k = Math.max(0, i); k <= i + samples; k++) v = Math.max(v, take.levels[k] ?? 0);
    ctx.rect(x, top + h / 2 - v * h / 2, 1, Math.max(1, v * h));
  }
  ctx.fill();
}

/** All of every take in the dark, and the parts that are heard lit. */
function paintTakes(s: Scene, row: TrackRow, comp: Comp): void {
  const { ctx, pps, scrollX, scrollY, width } = s;
  const { playbackRate, reversed } = comp.clips[0]!;
  const h = row.takeHeight;
  comp.takes.forEach((take, i) => {
    const y = row.y + row.takesTop + i * h - scrollY;
    ctx.fillStyle = i % 2 ? '#1b1715' : '#1e1a17';
    ctx.fillRect(0, y, width, h - 1);
    const wave: Wave = { start: take.from, duration: take.to - take.from, offset: 0, loopLength: 0, gain: 1, fadeIn: 0, fadeOut: 0, playbackRate, reversed, assetId: take.assetId };
    ctx.fillStyle = mix('#7a7067', INK.bg, 0.4);
    paintWave(s, wave, y + 4, h - 9);
    for (const r of comp.clips) {
      if (originalId(s.project, r.assetId) !== take.assetId) continue;
      const left = Math.max(0, r.start * pps - scrollX);
      const right = Math.min(width, regionEnd(r) * pps - scrollX);
      if (right <= left) continue;
      const color = r.muted ? '#7a7067' : row.track.color;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, y + 1, Math.max(1, right - left), h - 3);
      ctx.clip();
      ctx.fillStyle = mix(color, INK.bg, 0.62);
      ctx.fillRect(left, y + 1, Math.max(1, right - left), h - 3);
      ctx.fillStyle = mix(color, INK.text, 0.18);
      paintWave(s, wave, y + 4, h - 9);
      ctx.restore();
    }
  });
}

const LANE_PAD = 8;
/** Where a lane value sits, in pixels from the top of the row. */
export const laneY = (row: TrackRow, info: LaneInfo, value: number): number => (
  row.clipHeight + LANE_PAD + (1 - toPosition(value, info)) * (LANE_HEIGHT - LANE_PAD * 2)
);
export const lanePosition = (row: TrackRow, y: number): number => (
  1 - (y - row.clipHeight - LANE_PAD) / (LANE_HEIGHT - LANE_PAD * 2)
);

function paintLane(s: Scene, row: TrackRow, info: LaneInfo): void {
  const { ctx, pps, scrollX, scrollY, width } = s;
  const points = row.track.automation[info.key] ?? [];
  const line = straightPoints(info.key, points);
  const y0 = row.y - scrollY;
  ctx.fillStyle = '#1b1715';
  ctx.fillRect(0, y0 + row.clipHeight, width, LANE_HEIGHT - 1);
  const y = (v: number) => y0 + laneY(row, info, v);
  ctx.strokeStyle = points.length ? row.track.color : '#6b6057';
  ctx.lineWidth = 1.5;
  ctx.setLineDash(points.length ? [] : [4, 4]);
  ctx.beginPath();
  const first = Math.max(0, line.findLastIndex((pt) => pt.time * pps < scrollX));
  ctx.moveTo(0, y(automationAt(line, scrollX / pps) ?? info.value));
  for (let i = first; i < line.length; i++) {
    const x = line[i]!.time * pps - scrollX;
    if (x >= 0) ctx.lineTo(x, y(line[i]!.value));
    if (x > width) break;
  }
  ctx.lineTo(width, y(automationAt(line, (scrollX + width) / pps) ?? info.value));
  ctx.stroke();
  ctx.setLineDash([]);
  for (const pt of points) {
    const x = pt.time * pps - scrollX;
    if (x < -6 || x > width + 6) continue;
    const chosen = s.pointSelected(row.track.id, info.key, pt.time);
    ctx.fillStyle = chosen ? INK.lamp : INK.bg;
    ctx.strokeStyle = chosen ? INK.lamp : row.track.color;
    ctx.beginPath();
    ctx.arc(x, y(pt.value), chosen ? 5 : 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

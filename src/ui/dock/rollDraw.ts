/** The piano roll's picture: where things are on the canvas, and painting them. */
import type { MidiRegion, Note, Project } from '../../model/types.ts';
import { barLength, clamp, loopStart, regionEnd } from '../../model/ops.ts';
import { barStride, gridLines } from '../grid.ts';
import { inScale, isBlackKey, noteName } from './music.ts';
import { type Chosen, type ScaleLock, contentOrigin } from './noteEdits.ts';

export const KEYS = 60;
export const RULER = 20;
export const VELOCITY = 64;

export interface Scene {
  project: Project;
  clip: MidiRegion;
  color: string;
  chosen: Chosen;
  /** Pitches from top to bottom. */
  rows: readonly number[];
  rowHeight: number;
  pps: number;
  /** Song time at the left edge of the content. */
  from: number;
  scrollX: number;
  scrollY: number;
  width: number;
  height: number;
  velocityLane: boolean;
  grid: number;
  scale: ScaleLock | null;
  marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  /** The key being played on the keyboard, if any. */
  pressed: number | null;
  /** Row names for drum clips. */
  names: ReadonlyMap<number, string> | null;
}

export const timeToX = (s: Scene, time: number): number => KEYS + (time - s.from) * s.pps - s.scrollX;
export const xToTime = (s: Scene, x: number): number => (x - KEYS + s.scrollX) / s.pps + s.from;
export const notesBottom = (s: Scene): number => s.height - (s.velocityLane ? VELOCITY : 0);
export const rowY = (s: Scene, row: number): number => RULER + row * s.rowHeight - s.scrollY;
export const yToRow = (s: Scene, y: number): number => clamp(Math.floor((y - RULER + s.scrollY) / s.rowHeight), 0, s.rows.length - 1);
export const yToPitch = (s: Scene, y: number): number => s.rows[yToRow(s, y)] ?? 60;
export const velocityAt = (s: Scene, y: number): number => clamp((s.height - 6 - y) / (VELOCITY - 14), 0.01, 1);

/** The rows to show, highest first: every key, those of a scale and the used ones, or only the used ones. */
export function rollRows(notes: readonly Note[], fold: boolean, keep: Iterable<number> = [], scale: ScaleLock | null = null): number[] {
  const every = Array.from({ length: 128 }, (_, i) => 127 - i);
  if (!fold && !scale) return every;
  const inIt = fold ? [] : every.filter((p) => inScale(p, scale!.tonic, scale!.steps));
  const used = [...new Set([...notes.map((n) => n.pitch), ...keep, ...inIt])].sort((a, b) => b - a);
  return used.length ? used : [60];
}

export type Part = 'body' | 'start' | 'end';

/** The note under a point; the top one when they overlap. Points on a repeat find the original. */
export function noteAt(s: Scene, x: number, y: number): { note: Note; part: Part } | null {
  const pitch = yToPitch(s, y);
  const { clip } = s;
  let time = xToTime(s, x) - contentOrigin(clip);
  if (clip.loopLength > 0 && time >= clip.offset + clip.loopLength) time = clip.offset + ((time - clip.offset) % clip.loopLength);
  const slack = 3 / s.pps;
  for (const note of clip.notes.toReversed()) {
    const end = note.start + note.duration;
    if (note.pitch !== pitch || time < note.start - slack || time > end + slack) continue;
    const grab = Math.min(7 / s.pps, note.duration / 4) + slack;
    return { note, part: time > end + slack - grab ? 'end' : time < note.start - slack + grab ? 'start' : 'body' };
  }
  return null;
}

export function notesIn(s: Scene, box: { x0: number; y0: number; x1: number; y1: number }): Note[] {
  const origin = contentOrigin(s.clip);
  const t0 = xToTime(s, Math.min(box.x0, box.x1)) - origin;
  const t1 = xToTime(s, Math.max(box.x0, box.x1)) - origin;
  const top = yToRow(s, Math.min(box.y0, box.y1));
  const bottom = yToRow(s, Math.max(box.y0, box.y1));
  const pitches = new Set(s.rows.slice(top, bottom + 1));
  return s.clip.notes.filter((n) => pitches.has(n.pitch) && n.start < t1 && n.start + n.duration > t0);
}

const tokens = { bg: '#171412', panel: '#211d1a', raised: '#2c2723', line: '#3a342f', text: '#f3eadb', dim: '#b0a493', lamp: '#b9a5f0' };

export function drawRoll(ctx: CanvasRenderingContext2D, s: Scene): void {
  const { width, height, rowHeight: rh, clip } = s;
  const bottom = notesBottom(s);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = tokens.bg;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS, RULER, width - KEYS, bottom - RULER);
  ctx.clip();
  const first = Math.max(0, Math.floor(s.scrollY / rh));
  const last = Math.min(s.rows.length - 1, Math.ceil((s.scrollY + bottom - RULER) / rh));
  for (let i = first; i <= last; i++) {
    const pitch = s.rows[i]!;
    const y = rowY(s, i);
    const lit = s.scale ? inScale(pitch, s.scale.tonic, s.scale.steps) : !isBlackKey(pitch);
    ctx.fillStyle = lit ? '#231f1b' : tokens.bg;
    ctx.fillRect(KEYS, y, width, rh);
    if (s.scale && ((pitch - s.scale.tonic) % 12 + 12) % 12 === 0) { ctx.fillStyle = '#332c25'; ctx.fillRect(KEYS, y, width, rh); }
    ctx.fillStyle = pitch % 12 === 0 && s.rows.length === 128 ? '#4a423b' : '#1c1815';
    ctx.fillRect(KEYS, Math.round(y + rh) - 1, width, 1);
  }
  ctx.restore();

  drawGrid(ctx, s, bottom);

  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS, RULER, width - KEYS, height - RULER);
  ctx.clip();
  shadeOutside(ctx, s);
  const rowOf = new Map(s.rows.map((p, i) => [p, i]));
  const origin = contentOrigin(clip);
  const repeats = clip.loopLength > 0 ? Math.ceil((regionEnd(clip) - loopStart(clip)) / clip.loopLength - 1e-6) : 1;
  const viewEnd = xToTime(s, width);
  // The first round is drawn whole; of the others only those on screen, and some when they are too narrow to tell apart.
  const step = clip.loopLength > 0 ? Math.max(1, Math.ceil(2 / (clip.loopLength * s.pps))) : 1;
  const from = clip.loopLength > 0 ? Math.max(1, Math.floor((xToTime(s, KEYS) - loopStart(clip)) / clip.loopLength)) : 1;
  for (let k = 0; k < repeats; k = k ? k + step : from) {
    const shift = origin + k * clip.loopLength;
    if (shift + clip.offset > viewEnd) break;
    for (const n of clip.notes) {
      if (k > 0 && (n.start >= clip.offset + clip.loopLength || n.start < clip.offset)) continue;
      const stop = k > 0 ? Math.min(regionEnd(clip), shift + clip.offset + clip.loopLength) : Infinity;
      const end = Math.min(stop, shift + n.start + n.duration);
      if (end <= shift + n.start) continue;
      drawNote(ctx, s, n, timeToX(s, shift + n.start), timeToX(s, end), rowOf.get(n.pitch), bottom, k > 0);
    }
  }
  if (s.velocityLane) drawVelocities(ctx, s, origin, bottom);
  if (s.marquee) {
    const { x0, y0, x1, y1 } = s.marquee;
    ctx.fillStyle = '#b9a5f022';
    ctx.strokeStyle = tokens.lamp;
    ctx.lineWidth = 1;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0);
  }
  ctx.restore();
  drawRuler(ctx, s);
  drawKeys(ctx, s, first, last, bottom);
}

function drawGrid(ctx: CanvasRenderingContext2D, s: Scene, bottom: number): void {
  const colors = { bar: '#5a5048', beat: tokens.line, fine: '#2b2622' };
  for (const l of gridLines(s.project, Math.max(0, xToTime(s, KEYS)), xToTime(s, s.width), s.pps, s.grid)) {
    ctx.fillStyle = colors[l.level];
    ctx.fillRect(Math.round(timeToX(s, l.time)), RULER, 1, bottom - RULER);
  }
}

/** Outside the clip is dimmed; its edges and the start of each repeat get a line. */
function shadeOutside(ctx: CanvasRenderingContext2D, s: Scene): void {
  const { clip } = s;
  const a = timeToX(s, clip.start);
  const b = timeToX(s, regionEnd(clip));
  ctx.fillStyle = '#0c0a09a0';
  if (a > KEYS) ctx.fillRect(KEYS, RULER, a - KEYS, s.height);
  if (b < s.width) ctx.fillRect(b, RULER, s.width - b, s.height);
  ctx.fillStyle = tokens.dim;
  ctx.fillRect(Math.round(a), RULER, 1, s.height);
  ctx.fillRect(Math.round(b) - 1, RULER, 1, s.height);
  if (clip.loopLength * s.pps < 4) return;
  const first = loopStart(clip);
  const hidden = Math.max(0, Math.floor((xToTime(s, KEYS) - first) / clip.loopLength));
  const end = Math.min(regionEnd(clip) - 1e-6, xToTime(s, s.width));
  for (let t = first + Math.max(1, hidden) * clip.loopLength; t < end; t += clip.loopLength) {
    const x = Math.round(timeToX(s, t));
    for (let y = RULER; y < s.height; y += 8) ctx.fillRect(x, y, 1, 4);
  }
}

function drawNote(
  ctx: CanvasRenderingContext2D, s: Scene, n: Note, x0: number, x1: number, row: number | undefined, bottom: number, repeat: boolean,
): void {
  if (row === undefined || x1 < KEYS || x0 > s.width) return;
  const y = rowY(s, row) + 1;
  const h = s.rowHeight - 2;
  if (y + h < RULER || y > bottom) return;
  const w = Math.max(3, x1 - x0 - 1);
  const chosen = !repeat && s.chosen.has(n);
  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS, RULER, s.width, bottom - RULER);
  ctx.clip();
  ctx.globalAlpha = repeat ? 0.3 : chosen ? 1 : 0.4 + 0.6 * n.velocity;
  ctx.fillStyle = chosen ? tokens.text : s.color;
  ctx.beginPath();
  ctx.roundRect(x0, y, w, h, 2);
  ctx.fill();
  if (chosen) { ctx.strokeStyle = tokens.lamp; ctx.lineWidth = 2; ctx.stroke(); }
  if (!repeat && w > 28 && h >= 11) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = tokens.bg;
    ctx.font = "500 11px 'Barlow Semi Condensed', sans-serif";
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(noteName(n.pitch), Math.max(x0, KEYS) + 4, y + h / 2 + 0.5);
  }
  ctx.restore();
}

function drawVelocities(ctx: CanvasRenderingContext2D, s: Scene, origin: number, top: number): void {
  ctx.fillStyle = tokens.panel;
  ctx.fillRect(KEYS, top, s.width, VELOCITY);
  ctx.fillStyle = tokens.line;
  ctx.fillRect(KEYS, top, s.width, 1);
  // Chosen notes last, so they are never hidden by others of the same chord.
  for (const picked of [false, true]) {
    for (const n of s.clip.notes) {
      if (s.chosen.has(n) !== picked) continue;
      const x = Math.round(timeToX(s, origin + n.start));
      if (x < KEYS - 4 || x > s.width) continue;
      const y = s.height - 6 - n.velocity * (VELOCITY - 14);
      ctx.globalAlpha = s.chosen.size && !picked ? 0.45 : 1;
      ctx.fillStyle = picked ? tokens.lamp : s.color;
      ctx.fillRect(x, y, 2, s.height - 6 - y);
      ctx.fillRect(x - 2, y - 2, 6, 5);
    }
  }
  ctx.globalAlpha = 1;
}

function drawRuler(ctx: CanvasRenderingContext2D, s: Scene): void {
  ctx.fillStyle = tokens.panel;
  ctx.fillRect(0, 0, s.width, RULER);
  ctx.fillStyle = tokens.line;
  ctx.fillRect(0, RULER - 1, s.width, 1);
  const bar = barLength(s.project);
  const stride = barStride(s.project, s.pps);
  ctx.font = "500 12px 'Barlow Semi Condensed', sans-serif";
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS, 0, s.width, RULER);
  ctx.clip();
  for (let b = Math.max(0, Math.floor(xToTime(s, KEYS) / bar / stride) * stride); b * bar <= xToTime(s, s.width); b += stride) {
    const x = timeToX(s, b * bar);
    ctx.fillStyle = '#5a5048';
    ctx.fillRect(Math.round(x), 4, 1, RULER - 5);
    ctx.fillStyle = tokens.dim;
    ctx.fillText(String(b + 1), x + 5, RULER / 2);
  }
  ctx.restore();
}

function drawKeys(ctx: CanvasRenderingContext2D, s: Scene, first: number, last: number, bottom: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER, KEYS, bottom - RULER);
  ctx.clip();
  ctx.textBaseline = 'middle';
  for (let i = first; i <= last; i++) {
    const pitch = s.rows[i]!;
    const y = rowY(s, i);
    const black = !s.names && isBlackKey(pitch);
    ctx.fillStyle = s.pressed === pitch ? tokens.lamp : s.names ? tokens.raised : black ? '#14110f' : '#d8cebd';
    ctx.fillRect(0, y, KEYS, s.rowHeight);
    ctx.fillStyle = s.names ? tokens.line : '#8d8272';
    ctx.fillRect(0, Math.round(y + s.rowHeight) - 1, KEYS, 1);
    const label = s.names ? s.names.get(pitch) ?? noteName(pitch) : pitch % 12 === 0 || s.rows.length < 128 ? noteName(pitch) : '';
    if (!label || s.rowHeight < 9) continue;
    ctx.font = `500 ${Math.min(12, s.rowHeight)}px 'Barlow Semi Condensed', sans-serif`;
    ctx.textAlign = s.names ? 'left' : 'right';
    ctx.fillStyle = s.pressed === pitch || (!s.names && !black) ? tokens.bg : tokens.text;
    ctx.fillText(label, s.names ? 6 : KEYS - 6, y + s.rowHeight / 2 + 0.5, KEYS - 10);
  }
  ctx.restore();
  ctx.fillStyle = tokens.panel;
  ctx.fillRect(0, 0, KEYS, RULER);
  if (s.velocityLane) {
    ctx.fillRect(0, bottom, KEYS, VELOCITY);
    ctx.fillStyle = tokens.dim;
    ctx.font = "400 12px 'Barlow Semi Condensed', sans-serif";
    ctx.textAlign = 'left';
    ctx.fillText('Velocity', 6, bottom + 14);
  }
  ctx.fillStyle = tokens.line;
  ctx.fillRect(KEYS - 1, 0, 1, s.height);
}

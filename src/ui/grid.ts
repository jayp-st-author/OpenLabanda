/** Bars, beats and snapping as arithmetic. */
import type { Project } from '../model/types.ts';
import { barLength, beatLength } from '../model/ops.ts';

export const SNAP_DIVISIONS = [
  { value: 'auto', label: 'Fit to zoom' },
  { value: 'bar', label: 'Bar' },
  { value: '1/2', label: '1/2' },
  { value: '1/4', label: '1/4' },
  { value: '1/8', label: '1/8' },
  { value: '1/16', label: '1/16' },
  { value: '1/32', label: '1/32' },
  { value: '1/4T', label: '1/4 triplet' },
  { value: '1/8T', label: '1/8 triplet' },
  { value: '1/16T', label: '1/16 triplet' },
] as const;
export type SnapDivision = typeof SNAP_DIVISIONS[number]['value'];

/** Lines closer than this are clutter. */
const MIN_LINE_GAP = 9;

/** Seconds of a division. 'auto' picks the finest one that still leaves room between lines at this zoom. */
export function divisionSeconds(p: Project, division: SnapDivision, pps: number): number {
  const beat = beatLength(p);
  const bar = barLength(p);
  if (division === 'bar') return bar;
  if (division === 'auto') {
    const count = bar / p.timeSignature[0];
    return [count / 8, count / 4, count / 2, count].find((s) => s * pps >= MIN_LINE_GAP) ?? bar;
  }
  const of = Number(division.slice(2).replace('T', ''));
  return (beat * 4 / of) * (division.endsWith('T') ? 2 / 3 : 1);
}

export interface GridLine { time: number; level: 'bar' | 'beat' | 'fine'; bar: number; /** Of a beat line: 2 for the second beat of the bar. */ beat?: number }

/** Room for a number on the ruler, up to "9999.12". */
const NUMBER_GAP = 44;
export const numbersBeats = (p: Project, pps: number): boolean => (barLength(p) / p.timeSignature[0]) * pps >= NUMBER_GAP;

/** Bars per ruler number, doubling until the numbers have room. */
export function barStride(p: Project, pps: number, gap = NUMBER_GAP): number {
  let stride = 1;
  while (barLength(p) * pps * stride < gap && stride < 4096) stride *= 2;
  return stride;
}

/** Every line to draw between two times. Snap lines are shown only when they have room. */
export function gridLines(p: Project, from: number, to: number, pps: number, snapSeconds: number): GridLine[] {
  const bar = barLength(p);
  const count = bar / p.timeSignature[0];
  const stride = barStride(p, pps, MIN_LINE_GAP);
  const lines: GridLine[] = [];
  const showBeats = count * pps >= MIN_LINE_GAP;
  const fine = snapSeconds > 0 && snapSeconds < count - 1e-9 && snapSeconds * pps >= MIN_LINE_GAP - 1 ? snapSeconds : 0;
  for (let b = Math.max(0, Math.floor(from / bar / stride) * stride); b * bar <= to; b += stride) {
    const start = b * bar;
    lines.push({ time: start, level: 'bar', bar: b + 1 });
    if (stride > 1) continue;
    if (showBeats) for (let i = 1; i < p.timeSignature[0]; i++) lines.push({ time: start + i * count, level: 'beat', bar: b + 1, beat: i + 1 });
    if (fine) {
      for (let i = 1; i * fine < bar - 1e-6; i++) {
        const beats = (i * fine) / count;
        if (!showBeats || Math.abs(beats - Math.round(beats)) > 1e-6) lines.push({ time: start + i * fine, level: 'fine', bar: b + 1 });
      }
    }
  }
  return lines.filter((l) => l.time >= from && l.time <= to);
}

export const MIN_PPS = 2;
export const MAX_PPS = 1200;

/** New scroll position that keeps the time under the pointer where it is. */
export const scrollForZoom = (scrollX: number, pointerX: number, from: number, to: number): number => (
  Math.max(0, (scrollX + pointerX) / from * to - pointerX)
);

/** Tempo from taps: the mean gap of the latest run. A pause of over two seconds starts again. */
export function tapTempo(taps: readonly number[]): number | null {
  let i = taps.length - 1;
  while (i > 0 && taps[i]! - taps[i - 1]! < 2000) i--;
  const run = taps.slice(i).slice(-8);
  if (run.length < 3) return null;
  return Math.round(60_000 / ((run.at(-1)! - run[0]!) / (run.length - 1)));
}

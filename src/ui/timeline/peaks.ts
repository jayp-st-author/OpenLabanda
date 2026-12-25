/** Waveform outlines at several resolutions, so drawing costs the same at every zoom. */

import type { Clip } from '../../engine/regions.ts';

/** Samples per point at the finest level; each level above holds four times as many. */
export const PEAK_BASE = 64;
const FACTOR = 4;

export interface PeakLevel {
  /** Samples per point. */
  size: number;
  /** min, max, min, max, ... */
  points: Float32Array;
}
export interface Peaks { sampleRate: number; length: number; levels: PeakLevel[] }

/** Loudest and quietest sample of each block, over all channels. Yields between slices of work. */
export function* buildPeaks({ channels, values, sampleRate, length, segments }: Clip, slice = 1 << 18): Generator<void, Peaks> {
  const base = new Float32Array(Math.ceil(length / PEAK_BASE) * 2);
  let sinceYield = 0;
  for (const { at, from, frames } of segments) {
    for (let i = at; i < at + frames;) {
      const block = Math.floor(i / PEAK_BASE);
      const end = Math.min(at + frames, (block + 1) * PEAK_BASE);
      let lo = base[block * 2]!;
      let hi = base[block * 2 + 1]!;
      for (const data of channels) {
        for (let s = i - at + from; s < end - at + from; s++) {
          const v = values ? values[data[s]! + 32768]! : data[s]!;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      base[block * 2] = lo;
      base[block * 2 + 1] = hi;
      sinceYield += (end - i) * channels.length;
      i = end;
      if (sinceYield > slice) { sinceYield = 0; yield; }
    }
  }
  const levels: PeakLevel[] = [{ size: PEAK_BASE, points: base }];
  for (let last = levels[0]!; last.points.length > 512;) {
    const points = new Float32Array(Math.ceil(last.points.length / 2 / FACTOR) * 2);
    for (let i = 0; i < points.length / 2; i++) {
      const [lo, hi] = rangeOf(last.points, i * FACTOR, (i + 1) * FACTOR);
      points[i * 2] = lo;
      points[i * 2 + 1] = hi;
    }
    last = { size: last.size * FACTOR, points };
    levels.push(last);
  }
  return { sampleRate, length, levels };
}

function rangeOf(points: Float32Array, from: number, to: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = Math.max(0, from); i < Math.min(points.length / 2, to); i++) {
    if (points[i * 2]! < lo) lo = points[i * 2]!;
    if (points[i * 2 + 1]! > hi) hi = points[i * 2 + 1]!;
  }
  return lo > hi ? [0, 0] : [lo, hi];
}

/** The coarsest level that still has a point for every `samples` samples. */
export const levelFor = (peaks: Peaks, samples: number): PeakLevel => (
  peaks.levels.findLast((l) => l.size <= samples) ?? peaks.levels[0]!
);

/** Lowest (never above 0) and highest (never below 0) value between two times of the sound, in seconds. Silence outside it. */
export function peakBetween(peaks: Peaks, level: PeakLevel, from: number, to: number): [number, number] {
  const k = peaks.sampleRate / level.size;
  const a = Math.floor(from * k);
  return rangeOf(level.points, a, Math.max(a + 1, Math.floor(to * k)));
}

/** Highest absolute value between two times, for normalising. */
export function loudest(peaks: Peaks, from = 0, to = Infinity): number {
  const [lo, hi] = peakBetween(peaks, peaks.levels[0]!, from, Math.min(to, peaks.length / peaks.sampleRate + 1));
  return Math.max(-lo, hi);
}

/**
 * Which loop plays from when to when. Nothing here makes sound: pads, a clock and presses go in, stretches of time come out.
 *
 * Times are seconds of the song, so bars are where the song has them. While the song stands still, the looper's clock goes
 * on from a bar of its own choice. Rounds are counted from where a loop began and never from the round before, so
 * nothing adds up however long it plays.
 */
export interface Stretch {
  pad: string;
  from: number;
  /** Infinity until somebody stops it. */
  to: number;
}

/** Song second `time` is context second `at`. */
export interface Clock { at: number; time: number }
export const contextOf = (c: Clock, time: number): number => c.at + time - c.time;
export const timeOf = (c: Clock, at: number): number => c.time + at - c.at;

export type StartOn = 'bar' | 'beat' | 'now';
/** The first moment from `time` on at which something may begin or end. */
export function lineAfter(time: number, on: StartOn, beat: number, bar: number): number {
  if (on === 'now') return time;
  const step = on === 'bar' ? bar : beat;
  return Math.ceil(time / step - 1e-6) * step;
}

/** Stop these pads at `line`, or all of them. What would only have begun then never does. */
export const stopFrom = (all: readonly Stretch[], line: number, pads?: readonly string[]): Stretch[] => all.flatMap((s) => (
  (pads && !pads.includes(s.pad)) || s.to <= line ? [s] : s.from >= line ? [] : [{ ...s, to: line }]
));

/** A press: the pad plays from `line` on, instead of its rivals, or stops there if it was playing or about to. */
export function press(all: readonly Stretch[], pad: string, line: number, rivals: readonly string[] = []): Stretch[] {
  if (all.some((s) => s.pad === pad && s.to === Infinity)) return stopFrom(all, line, [pad]);
  return [...stopFrom(all, line, [pad, ...rivals]), { pad, from: line, to: Infinity }];
}

/** The first moment at which a pad does something else than before, or Infinity. */
export function changedFrom(before: readonly Stretch[], after: readonly Stretch[], pad: string): number {
  const [a, b] = [before, after].map((all) => all.filter((s) => s.pad === pad)) as [Stretch[], Stretch[]];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (x?.from !== y?.from) return Math.min(x?.from ?? Infinity, y?.from ?? Infinity);
    if (x!.to !== y!.to) return Math.min(x!.to, y!.to);
  }
  return Infinity;
}

export type PadState = 'silent' | 'waiting' | 'playing' | 'stopping';
export function stateOf(all: readonly Stretch[], pad: string, now: number): PadState {
  const mine = all.filter((s) => s.pad === pad && s.to > now);
  if (mine.some((s) => s.from > now)) return 'waiting';
  return !mine.length ? 'silent' : mine[0]!.to === Infinity ? 'playing' : 'stopping';
}

/** How far into a round something is that began `since` seconds ago. */
export function intoRound(since: number, length: number): number {
  const into = since % length;
  return into < 1e-6 || length - into < 1e-6 ? 0 : into;
}

/** Off by less than this, the song hasn't jumped: every start of playback is rounded to a sample. */
const SAME = 1e-3;
/**
 * The song is at `time` now, where the looper expected something else: it was started or moved, or its loop went round. The
 * looper goes along by whole bars. `fits` when that is all there is to it, and what is planned already is still right.
 */
export function jump(clock: Clock, at: number, time: number, bar: number): { by: number; fits: boolean } {
  const off = time - timeOf(clock, at), by = Math.round(off / bar) * bar;
  return { by: by || 0, fits: Math.abs(off - by) < SAME };
}
export const moved = (all: readonly Stretch[], by: number, times = 1): Stretch[] => (
  all.map((s) => ({ ...s, from: s.from * times + by, to: s.to * times + by }))
);

export interface Part { pad: string; start: number; duration: number; /** Seconds of its round that were over already. */ into: number }
/** What was heard between two moments. */
export function heardBetween(all: readonly Stretch[], from: number, to: number, lengthOf: (pad: string) => number): Part[] {
  return all.flatMap((s) => {
    const start = Math.max(s.from, from), duration = Math.min(s.to, to) - start;
    return duration > 1e-6 ? [{ pad: s.pad, start, duration, into: intoRound(start - s.from, lengthOf(s.pad)) }] : [];
  });
}

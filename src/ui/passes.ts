/** Turning one long recording into the clips it stands for. Seconds, no audio. */
import type { Note } from '../model/types.ts';

export interface Pass {
  /** Where it sits on the timeline. */
  start: number;
  length: number;
  /** Seconds after the recording began. */
  at: number;
}

/** A pass over the loop has to hold at least this share of it to be worth keeping. */
const WORTH_KEEPING = 0.1;
/** Seconds into the next round at which Stop may just have been pressed late. */
const LATE = 0.5;
/** Finer than a sample. */
const round = (seconds: number): number => Math.round(seconds * 1e5) / 1e5;

/**
 * Follow the player's clock through a recording: a new pass begins wherever the song jumped, because the
 * loop went round or playback had to start again. `began` and `ended` are times of that clock.
 */
export function passesOf(timeAt: (contextTime: number) => number, began: number, ended: number): Pass[] {
  const passes: Pass[] = [];
  const jumps = (a: number, b: number) => Math.abs(timeAt(b) - timeAt(a) - (b - a)) > 1e-4;
  let from = began;
  const close = (to: number) => passes.push({ start: round(timeAt(from)), length: round(to - from), at: round(from - began) });
  for (let a = began; a < ended;) {
    let b = Math.min(a + 0.02, ended);
    if (jumps(a, b)) {
      while (b - a > 1e-7) {
        const middle = (a + b) / 2;
        if (jumps(a, middle)) b = middle; else a = middle;
      }
      close(b);
      from = b;
    }
    a = b;
  }
  if (ended - from > 1e-4 || !passes.length) close(ended);
  return passes;
}

/** Clips to put on the track, and takes that all cover `length` seconds from `start`. */
export interface Arrangement { clips: Pass[]; takes: Pass[]; start: number; length: number }

/**
 * Rounds of a loop become takes. When playback only had to start again, the recording goes on in a new clip.
 * `loopStarts` are all places the loop began at while recording.
 */
export function arrange(passes: Pass[], loopStarts: Iterable<number>): Arrangement {
  const first = passes[0]!;
  const later = passes.slice(1);
  const starts = [...loopStarts];
  if (!later.some((p) => starts.some((s) => Math.abs(s - p.start) < 1e-3))) {
    const clips = passes.map((p, i) => ({ ...p, length: Math.min(p.length, (passes[i + 1]?.start ?? Infinity) - p.start) }));
    return { clips: clips.filter((p) => p.length > 0), takes: [], start: first.start, length: 0 };
  }
  const start = Math.min(...later.map((p) => p.start));
  const length = Math.max(...passes.map((p) => p.start + p.length)) - start;
  const inLoop = (p: Pass) => p.start + p.length - Math.max(p.start, start);
  const long = passes.filter((p) => inLoop(p) >= length * WORTH_KEEPING);
  // Shorter ones stay where nothing else was recorded.
  const covered = (p: Pass) => long.some((q) => q.start <= Math.max(p.start, start) + 1e-3 && q.start + q.length >= p.start + p.length - 1e-3);
  const takes = passes.filter((p) => long.includes(p) || (!covered(p) && (p === first ? inLoop(p) >= 0.05 : p.length > LATE)));
  // What was recorded on the way to the loop.
  const before = first.start < start ? [{ ...first, length: start - first.start }] : [];
  if (takes.length > 1) return { clips: before, takes, start, length };
  const only = takes[0] ?? first;
  return { clips: only === first ? [first] : [...before, only], takes: [], start, length };
}

/** Seconds by which people come in before the beat. */
const EARLY = 0.15;
/** Notes played live, as they come and go. Positions may jump back when the loop goes round. */
export class NoteTaker {
  readonly notes: Note[] = [];
  private readonly held = new Map<number, { start: number; velocity: number; early: boolean }>();

  /** `ahead` tells how many seconds there are until the song begins, while it counts in. */
  constructor(private readonly ahead: () => number = () => 0) {}

  on(pitch: number, velocity: number, at: number): void {
    this.held.set(pitch, { start: Math.max(0, at), velocity, early: this.ahead() > EARLY });
  }
  off(pitch: number, at: number, loopEnd: number): void {
    const n = this.held.get(pitch);
    if (!n) return;
    this.held.delete(pitch);
    // Warming up. What is still down when the song begins belongs to it, and so does what was struck a moment too soon.
    if (n.early && this.ahead() > 0) return;
    const end = at >= n.start ? at : Math.max(loopEnd, n.start);
    this.notes.push({ pitch, velocity: n.velocity, start: n.start, duration: Math.max(0.02, end - n.start) });
  }
  finish(at: number, loopEnd: number): Note[] {
    for (const pitch of [...this.held.keys()]) this.off(pitch, at, loopEnd);
    return this.notes;
  }
}

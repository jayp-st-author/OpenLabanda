/** Sung notes at another pitch, made one by one and joined to the untouched sound around them. */
import { sampleAt } from '../analysis/signal.ts';
import type { PitchEdit } from '../model/types.ts';
import { isHeard } from './regions.ts';
import type { MovedNote, NoteJob } from './stretch-core.ts';
import type { MoveJob, StretchReply } from './stretch-worker.ts';

type Sound = Float32Array<ArrayBuffer>[];
interface Moved extends MovedNote { /** Frame of the recording where `output` begins. */ at: number }

/** Seconds made around a note: for the engine to settle in, and to join. */
const PAD = 0.15;
/** Seconds: half a crossfade, and how far from the edge of the note its middle may lie. Nothing else is touched. */
const HALF = 0.0075;
const REACH = 0.01;
/** Seconds over which a note slides into step with the sound it joins. */
const SLIDE = 0.06;
/** Notes closer than this in seconds follow each other without the original in between. */
const TOUCH = 0.004;
/** Moved notes kept for undo and for the next edit, besides those in use. */
const SPARE = 64;

const cache = new WeakMap<AudioBuffer, Map<string, Promise<Moved>>>();

function moved(source: AudioBuffer, { start, end, shift, drift = 0 }: PitchEdit, inUse = 0): Promise<Moved> {
  const known = cache.get(source) ?? new Map<string, Promise<Moved>>();
  cache.set(source, known);
  const key = [start, end, shift, drift].join();
  const { sampleRate, length } = source;
  const from = Math.round(start * sampleRate);
  const at = Math.max(0, Math.round(from - PAD * sampleRate));
  const note: NoteJob = { from: from - at, to: Math.round(end * sampleRate) - at, shift, drift };
  const made = known.get(key) ?? move({
    input: channelsOf(source).map((c) => c.slice(at, Math.min(length, Math.round((end + PAD) * sampleRate)))), sampleRate, note,
  }).then((m) => ({ ...m, at }));
  // The one asked for last goes to the end; the front is forgotten first.
  known.delete(key);
  known.set(key, made);
  made.catch(() => { if (known.get(key) === made) known.delete(key); });
  for (const old of known.keys()) {
    if (known.size <= SPARE + inUse) break;
    known.delete(old);
  }
  return made;
}

const channelsOf = (source: AudioBuffer): Float32Array[] => (
  Array.from({ length: Math.min(2, source.numberOfChannels) }, (_, c) => source.getChannelData(c)));

/** The frames of a recording from `from` up to `to`, with its notes edited. Away from those they are the same samples. */
export async function withEdits(source: AudioBuffer, edits: readonly PitchEdit[], from: number, to: number): Promise<Sound> {
  const { sampleRate } = source;
  const out = channelsOf(source).map((c) => c.slice(from, to));
  const heard = edits.filter((e) => isHeard(e) && e.end * sampleRate > from && e.start * sampleRate < to);
  const notes = await Promise.all(heard.map((e) => moved(source, e, heard.length)));
  notes.forEach((note, i) => {
    const next = heard[i + 1];
    place(out, from, source, note, heard[i]!, !!next && next.start - heard[i]!.end < TOUCH);
  });
  return out;
}

/** One note by itself with this edit, to hear while it is dragged. */
export async function editedNote(source: AudioBuffer, edit: PitchEdit): Promise<AudioBuffer> {
  const { sampleRate } = source;
  const from = Math.round(edit.start * sampleRate);
  const to = Math.min(source.length, Math.round(edit.end * sampleRate));
  let sound: Sound;
  if (isHeard(edit)) {
    const note = await moved(source, edit);
    sound = note.output.map((c) => c.slice(from - note.at, to - note.at));
  } else sound = channelsOf(source).map((c) => c.slice(from, to));
  const buffer = new AudioBuffer({ length: Math.max(1, to - from), numberOfChannels: sound.length, sampleRate });
  const fade = Math.min(HALF * 2 * sampleRate, (to - from) / 2);
  sound.forEach((data, c) => buffer.copyToChannel(data.map((v, i) => v * Math.min(1, i / fade, (data.length - 1 - i) / fade)), c));
  return buffer;
}

/**
 * Write a moved note over `out`, which holds the recording from frame `origin` on, with earlier notes already in place.
 * When the next note follows at once, this one runs on a little for that one to join.
 */
function place(out: Sound, origin: number, source: AudioBuffer, note: Moved, { start, end }: PitchEdit, runsOn: boolean): void {
  const { sampleRate, length } = source;
  const [first, last] = [Math.round(start * sampleRate), Math.min(length, Math.round(end * sampleRate))];
  const quarter = (last - first) / 4;
  const half = Math.max(1, Math.round(Math.min(HALF * sampleRate, quarter)));
  const reach = Math.round(Math.min(REACH * sampleRate, quarter));
  const slide = Math.min(SLIDE * sampleRate, quarter);
  const untouched = channelsOf(source);
  const before = first > 0 ? join((c, f) => out[c]![f - origin] ?? untouched[c]![f] ?? 0, note, first, half, reach) : null;
  const after = last < length && !runsOn ? join((c, f) => untouched[c]![f] ?? 0, note, last, half, reach) : null;
  // The next note looks for its join up to here.
  const stop = after ? after.middle + half : Math.min(length, last + (runsOn ? reach + 2 * half + Math.round(note.period) : 0));
  const begin = before ? before.middle - half : first;

  for (let f = Math.max(begin, origin); f < Math.min(stop, origin + out[0]!.length); f++) {
    const lag = (before?.lag ?? 0) * ease(1 - (f - first) / slide) + (after?.lag ?? 0) * ease(1 - (last - f) / slide);
    // 0 is all of the sound before, 1 all of the note.
    const a = before && f < before.middle + half ? ease((f - begin) / (2 * half)) : 1;
    const b = after && f >= after.middle - half ? ease((stop - f) / (2 * half)) : 1;
    out.forEach((data, c) => {
      const at = f - note.at + lag;
      let v = lag ? sampleAt(note.output[c]!, at) : note.output[c]![at] ?? 0;
      if (a < 1) v = blend(data[f - origin]!, v, a, before!.alike);
      if (b < 1) v = blend(untouched[c]![f]!, v, b, after!.alike);
      data[f - origin] = v;
    });
  }
}

const ease = (x: number): number => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** Crossfade that keeps the level, whether the two sounds move together or not. */
const blend = (from: number, to: number, part: number, alike: number): number => {
  const rest = 1 - part;
  return (from * rest + to * part) / Math.sqrt(rest * rest + part * part + 2 * rest * part * alike);
};

/**
 * Where and how a note meets the sound around it. Two pitches can't stay in step, so near the join the note is moved
 * by `lag` frames, less than half a swing. The quietest place close to the edge is the middle of the crossfade.
 */
function join(around: (channel: number, frame: number) => number, note: Moved, edge: number, half: number, reach: number): { middle: number; lag: number; alike: number } {
  const channels = note.output.length;
  const width = Math.round(Math.max(half, note.period));
  const mono = (read: (c: number, f: number) => number, from: number, count: number) => Float32Array.from({ length: count }, (_, i) => {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += read(c, from + i);
    return sum;
  });
  const most = Math.round(note.period / 2);
  const span = reach + width;
  const x = mono(around, edge - span, 2 * span + 1);
  const y = mono((c, f) => note.output[c]![f - note.at] ?? 0, edge - span - most, 2 * (span + most) + 1);

  let middle = edge;
  let quietest = Infinity;
  for (let d = -reach; d <= reach; d += 8) {
    let level = 0;
    for (let i = -half; i <= half; i += 2) level += x[span + d + i]! ** 2 + y[span + most + d + i]! ** 2;
    // Only a clear dip is worth leaving the edge for.
    level *= 1 + Math.abs(d) / reach;
    if (level < quietest) { quietest = level; middle = edge + d; }
  }
  const centre = middle - edge + span;
  let [lag, alike] = [0, -1];
  for (let l = -most; l <= most; l++) {
    let [xy, xx, yy] = [0, 1e-12, 1e-12];
    for (let i = Math.max(0, centre - width); i < Math.min(x.length, centre + width); i++) {
      const [a, b] = [x[i]!, y[i + most + l]!];
      xy += a * b; xx += a * a; yy += b * b;
    }
    const like = xy / Math.sqrt(xx * yy);
    if (like > alike) [lag, alike] = [l, like];
  }
  return { middle, lag, alike: Math.max(0, alike) };
}

// --- In the background ----------------------------------------------------------------------

let worker: Worker | null = null;
let waiting: { resolve(m: MovedNote): void; reject(e: Error): void }[] = [];
let rest: ReturnType<typeof setTimeout> | undefined;

/** Notes are short and come one after another, so their worker stays for a while. It answers in order. */
async function move(job: MoveJob): Promise<MovedNote> {
  if (typeof Worker === 'undefined') return (await import('./stretch-core.ts')).moveNote(job.input, job.sampleRate, job.note);
  const failed = (cause: unknown) => new Error('Moving a note failed. Try again, or reload the page.', { cause });
  if (!worker) {
    const mine = worker = new Worker(new URL('./stretch-worker.ts', import.meta.url), { type: 'module' });
    mine.onmessage = ({ data }: MessageEvent<StretchReply>) => {
      const next = waiting.shift();
      if ('output' in data) next?.resolve({ output: data.output, period: data.period ?? 0 });
      else next?.reject(failed(data.error));
      if (!waiting.length) rest = setTimeout(() => { mine.terminate(); worker = null; }, 30_000);
    };
    mine.onerror = (e) => {
      mine.terminate();
      worker = null;
      for (const w of waiting.splice(0)) w.reject(failed(e.message));
    };
  }
  clearTimeout(rest);
  worker.postMessage(job, job.input.map((c) => c.buffer));
  return new Promise((resolve, reject) => { waiting.push({ resolve, reject }); });
}

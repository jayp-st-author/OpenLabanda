/** Stretched and pitch-shifted copies of audio, made ahead of time and shared by playback and export. */
import type { AudioRegion, PitchEdit } from '../model/types.ts';
import { isHeard, stretchRate, type Clip } from './regions.ts';
import { withEdits } from './stretch-notes.ts';
import type { StretchJob, StretchReply } from './stretch-worker.ts';

/** A part of a recording at a speed and pitch, in frames of the recording, perhaps with single notes edited before that. */
export interface Span { rate: number; semitones: number; from: number; to: number; edits?: PitchEdit[] }

/** Seconds of sound stretched around what is needed, for the engine to settle in and ring out. */
const PAD = 0.5;
/** Slack for sums that should be equal after a split. */
const EPS = 1e-6;

const alike = (a: Span, b: Span): boolean => a.rate === b.rate && a.semitones === b.semitones
  && (a.edits === b.edits || JSON.stringify(a.edits) === JSON.stringify(b.edits));
export const covers = (a: Span, b: Span): boolean => alike(a, b) && a.from <= b.from && a.to >= b.to;

/** What a region needs of its recording, in whole seconds so small trims need nothing new. Null if it only plays silence. */
export function spanOf(r: AudioRegion, { length, sampleRate }: AudioBuffer): Span | null {
  const played = (r.loopLength > 1e-3 ? Math.min(r.loopLength, r.duration) : r.duration) * r.playbackRate;
  // Reversed clips count from the end.
  const start = r.reversed ? length / sampleRate - r.offset - played : r.offset;
  if (start * sampleRate >= length || start + played <= 0) return null;
  return {
    rate: stretchRate(r), semitones: r.pitchShift,
    from: Math.round(Math.max(0, Math.floor(start - PAD + EPS)) * sampleRate),
    to: Math.min(length, Math.round(Math.ceil(start + played + PAD - EPS) * sampleRate)),
    // All of them, also those not played here, so both halves of a split clip share one copy.
    ...(r.pitchEdits?.some(isHeard) && { edits: r.pitchEdits }),
  };
}

/** Make one of all that overlap or touch. */
export function joinSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const i = out.findIndex((o) => alike(o, s) && o.to >= s.from);
    if (i < 0) out.push(s);
    else out[i] = { ...out[i]!, to: Math.max(out[i]!.to, s.to) };
  }
  return out;
}

const imported = new WeakMap<AudioBuffer, Span[]>();
/** The parts of a recording that an imported song stretched when it was untouched. */
export const importedSpans = (source: AudioBuffer): Span[] => imported.get(source) ?? [];
export const keepSpans = (source: AudioBuffer, spans: Span[]): void => { imported.set(source, spans); };
/**
 * The parts to make copies of, for all that is needed of a recording. A copy that begins elsewhere has other phases, and
 * what a finished mix has besides our tracks only fits the ones it was measured with. So those stay, whatever else is needed.
 */
export function spansFor(source: AudioBuffer, needed: Span[]): Span[] {
  const known = importedSpans(source);
  return [...known.filter((k) => needed.some((s) => covers(k, s))), ...joinSpans(needed.filter((s) => !known.some((k) => covers(k, s))))];
}

interface Copy { span: Span; clip: Promise<Clip>; made?: Clip }
const cache = new WeakMap<AudioBuffer, Copy[]>();

/** The whole recording at that speed and pitch, with silence for all that lies outside `span`. */
export function stretched(source: AudioBuffer, span: Span): Promise<Clip> {
  const copies = cache.get(source) ?? [];
  cache.set(source, copies);
  const known = copies.find((c) => covers(c.span, span));
  if (known) return known.clip;
  const copy: Copy = { span, clip: render(source, span) };
  copies.push(copy);
  copy.clip.then((clip) => { copy.made = clip; }, () => { copies.splice(copies.indexOf(copy), 1); });
  return copy.clip;
}

/** Forget copies nothing plays any more. */
export function forgetStretched(source: AudioBuffer, keep: ReadonlySet<Clip>): void {
  const copies = cache.get(source);
  copies?.splice(0, copies.length, ...copies.filter((c) => !c.made || keep.has(c.made)));
}

async function render(source: AudioBuffer, { rate, semitones, from, to, edits }: Span): Promise<Clip> {
  const { sampleRate } = source;
  if (edits && rate === 1 && !semitones) {
    const channels = await withEdits(source, edits, from, to);
    return { channels, sampleRate, length: source.length, segments: [{ at: from, from: 0, frames: to - from }] };
  }
  if (!(rate > 0) || (to - from) / rate < 1) throw new Error('This clip is sped up so much that nothing is left. Choose a slower speed.');
  // Begin where a frame of the copy begins, so it lies exactly where it would in a copy of everything.
  const at = Math.floor(from / rate);
  const length = Math.round(source.length / rate);
  const job: StretchJob = {
    input: await withEdits(source, edits ?? [], Math.round(at * rate), to),
    sampleRate, rate, semitones,
  };
  const channels = await (typeof Worker === 'undefined' ? inline(job) : inWorker(job));
  return { channels, sampleRate, length, segments: [{ at, from: 0, frames: Math.min(channels[0]!.length, length - at) }] };
}

async function inline(job: StretchJob) {
  const { stretch } = await import('./stretch-core.ts');
  return stretch(job.input, job.sampleRate, job.rate, job.semitones);
}

function inWorker(job: StretchJob): Promise<Float32Array<ArrayBuffer>[]> {
  const worker = new Worker(new URL('./stretch-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Float32Array<ArrayBuffer>[]>((resolve, reject) => {
    const fail = (cause: unknown) => reject(new Error('Changing the speed or pitch of a clip failed. Try a shorter clip, or reload the page.', { cause }));
    worker.onmessage = ({ data }: MessageEvent<StretchReply>) => ('output' in data ? resolve(data.output) : fail(data.error));
    worker.onerror = (e) => fail(e.message);
    worker.postMessage(job, job.input.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

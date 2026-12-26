/** Stretched and pitch-shifted copies of audio, made ahead of time and shared by playback and export. */
import type { AudioRegion, PitchEdit } from '../model/types.ts';
import { clamp, phaseOf, stretchStart } from '../model/ops.ts';
import { frameAt, isHeard, stretchRate, type Clip } from './regions.ts';
import { HOP, stretchFrames, type Frames } from './stretch-frames.ts';
import { withEdits } from './stretch-notes.ts';
import type { StretchJob, StretchReply } from './stretch-worker.ts';

/** A part of a recording at a speed and pitch, in frames of the recording, perhaps with single notes edited before that. */
export interface Span {
  rate: number; semitones: number; from: number; to: number; edits?: PitchEdit[];
  /**
   * For a clip that stretches as the original app does. The copy is of the clip then, from where its stretching begins:
   * at `from` of the recording, which counts from the end of a reversed one. `to` is `from` and the frames to make.
   */
  clip?: Pick<Frames, 'grid' | 'loop'> & { reversed: boolean };
}

/** Seconds of sound stretched around what is needed, for the engine to settle in and ring out. */
const PAD = 0.5;
/** Slack for sums that should be equal after a split. */
const EPS = 1e-6;

const alike = (a: Span, b: Span): boolean => a.rate === b.rate && a.semitones === b.semitones
  && (a.edits === b.edits || JSON.stringify(a.edits) === JSON.stringify(b.edits))
  && (a.clip === b.clip || (a.from === b.from && JSON.stringify(a.clip) === JSON.stringify(b.clip)));
export const covers = (a: Span, b: Span): boolean => alike(a, b) && a.from <= b.from && a.to >= b.to;

/** Up to which frame a copy for one clip reads its recording: a window further than it plays. */
const reachOf = ({ rate, semitones, from, to }: Span, loop: number): number =>
  from + Math.ceil(loop ? loop + 1 : (to - from) * rate + 4096 * 2 ** (semitones / 12)) + 2;

/** What a region needs of its recording, in whole seconds so small trims need nothing new. Null if it only plays silence. */
export function spanOf(r: AudioRegion, { length, sampleRate }: AudioBuffer): Span | null {
  const edits = r.pitchEdits?.some(isHeard) && { edits: r.pitchEdits };
  const rate = stretchRate(r);
  const begin = rate !== 1 || r.pitchShift ? stretchStart(r) : null;
  if (begin) {
    const at = frameAt(begin.start, sampleRate);
    // A quarter more than to the nearest frame is what fits all clips that were measured.
    const from = Math.floor(begin.offset * sampleRate + (at - begin.start * sampleRate) * rate + 0.75);
    const loop = begin.loopLength * rate * sampleRate;
    const frames = Math.ceil(begin.into + r.duration + EPS) * sampleRate;
    const span = {
      rate, semitones: r.pitchShift, from, to: from + (loop ? frames : Math.min(frames, Math.ceil((length - from) / rate))), ...edits,
      clip: { grid: ((at % HOP) + HOP) % HOP, loop, reversed: r.reversed },
    };
    return from >= length || reachOf(span, loop) <= 0 ? null : span;
  }
  const played = (r.loopLength > 1e-3 ? Math.min(r.loopLength, phaseOf(r) + r.duration) : r.duration) * r.playbackRate;
  // Reversed clips count from the end.
  const start = r.reversed ? length / sampleRate - r.offset - played : r.offset;
  if (start * sampleRate >= length || start + played <= 0) return null;
  return {
    rate, semitones: r.pitchShift,
    from: Math.round(Math.max(0, Math.floor(start - PAD + EPS)) * sampleRate),
    to: Math.min(length, Math.round(Math.ceil(start + played + PAD - EPS) * sampleRate)),
    // All of them, also those not played here, so both halves of a split clip share one copy.
    ...edits,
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

async function renderClip(source: AudioBuffer, span: Span, { grid, loop, reversed }: NonNullable<Span['clip']>): Promise<Clip> {
  const { rate, semitones, from, to, edits } = span;
  const { sampleRate, length: all } = source;
  const length = to - from;
  // Frames of the recording it can reach, as it is played.
  const begin = clamp(from, 0, all);
  const end = clamp(reachOf(span, loop), begin, all);
  const input = await withEdits(source, edits ?? [], reversed ? all - end : begin, reversed ? all - begin : end);
  if (reversed) for (const c of input) c.reverse();
  const job: Frames = { input, first: begin - from, sampleRate, rate, semitones, grid, loop, length };
  const channels = await (typeof Worker === 'undefined' ? stretchFrames(job) : inWorker(job));
  return { channels, sampleRate, length, segments: [{ at: 0, from: 0, frames: length }], whole: true };
}

async function render(source: AudioBuffer, span: Span): Promise<Clip> {
  if (span.clip) return renderClip(source, span, span.clip);
  const { rate, semitones, from, to, edits } = span;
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

/** A finished sound at another speed, with its pitch as it was. At full speed it is the sound itself. */
export async function atSpeed(sound: AudioBuffer, rate: number): Promise<Float32Array<ArrayBuffer>[]> {
  const channels = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c));
  if (rate === 1) return channels;
  const job: StretchJob = { input: channels.map((c) => c.slice()), sampleRate: sound.sampleRate, rate, semitones: 0 };
  return typeof Worker === 'undefined' ? inline(job) : inWorker(job);
}

async function inline(job: StretchJob) {
  const { stretch } = await import('./stretch-core.ts');
  return stretch(job.input, job.sampleRate, job.rate, job.semitones);
}

function inWorker(job: StretchJob | Frames): Promise<Float32Array<ArrayBuffer>[]> {
  const worker = new Worker(new URL('./stretch-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Float32Array<ArrayBuffer>[]>((resolve, reject) => {
    const fail = (cause: unknown) => reject(new Error('Changing the speed or pitch of a clip failed. Try a shorter clip, or reload the page.', { cause }));
    worker.onmessage = ({ data }: MessageEvent<StretchReply>) => ('output' in data ? resolve(data.output) : fail(data.error));
    worker.onerror = (e) => fail(e.message);
    worker.postMessage(job, job.input.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

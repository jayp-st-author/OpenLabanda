/**
 * What the regions of a track sound like, computed sample by sample.
 *
 * Audio regions are mixed here instead of by one source node each. Browsers read a source that starts
 * between two processing blocks with fractional arithmetic, which changes the last bits of the sound;
 * doing it here gives the same samples everywhere, live and in an export.
 */
import type { AudioRegion, AutomationPoint, Id, MidiRegion, Note, PitchEdit, Region, StretchStart } from '../model/types.ts';
import { clamp, regionEnd } from '../model/ops.ts';
import type { Shares } from './mastering.ts';

/** Audio with long silences left out. Everything outside the segments is silent. */
export interface Clip {
  /** Whole numbers when there are `values`: half the memory, for sound that came from a 16-bit file. */
  channels: Float32Array[] | Int16Array[];
  /** What each whole number from -32768 on plays as. */
  values?: Float32Array;
  sampleRate: number;
  /** Frames, silences included. */
  length: number;
  /** `frames` frames, stored from `from` on, belong at `at`. In order, never overlapping. */
  segments: { at: number; from: number; frames: number }[];
  /** Made for one clip, from its `stretchStart` on, as it is played: turned round and with its repeats. */
  whole?: boolean;
}

/** Where the engine gets audio from: an `AudioStore`, or anything with `get`, such as a Map. */
export interface AudioSource {
  get(id: Id): AudioBuffer | undefined;
  clip?(id: Id): Clip | undefined;
  /** For the rest of an imported song: which track it belongs to. */
  shares?(id: Id): Shares | undefined;
}

/** Frames of a channel as they are stored, from one to another. Only a copy when they have to be converted. */
export function stored({ channels, values }: Clip, channel: number, from = 0, to = channels[0]!.length): Float32Array<ArrayBuffer> {
  const data = channels[channel]!.subarray(from, to);
  if (!values) return data as Float32Array<ArrayBuffer>;
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = values[data[i]! + 32768]!;
  return out;
}

const clips = new WeakMap<AudioBuffer, Clip>();

export function clipOf(buffer: AudioBuffer): Clip {
  let clip = clips.get(buffer);
  if (!clip) {
    clip = {
      channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c)),
      sampleRate: buffer.sampleRate,
      length: buffer.length,
      segments: [{ at: 0, from: 0, frames: buffer.length }],
    };
    clips.set(buffer, clip);
  }
  return clip;
}

/** `count` frames from `from`, silent where the clip has nothing. */
function read(clip: Clip, channel: number, from: number, count: number): Float32Array {
  const out = new Float32Array(count);
  for (const s of clip.segments) {
    const a = Math.max(from, s.at);
    const b = Math.min(from + count, s.at + s.frames);
    if (b > a) out.set(stored(clip, channel, s.from + a - s.at, s.from + b - s.at), a - from);
  }
  return out;
}

/** A smooth curve through four neighbouring samples. */
function between(d: Float32Array, i: number, f: number): number {
  const a = d[i - 1]!, b = d[i]!, c = d[i + 1]!, e = d[i + 2]!;
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - e + f * (3 * (b - c) + e - a)));
}

/**
 * A position in frames, to 1/4096 of one. Cutting, moving and saving a clip changes the last digits of its times, and
 * exactly halfway between two samples those would decide which one is heard.
 */
const inFrames = (seconds: number, sampleRate: number): number => Math.round(seconds * sampleRate * 4096) / 4096;
/** The one rule for which frame a position belongs to, so all parts of a clip that was cut read the samples the whole one did. */
export const frameAt = (seconds: number, sampleRate: number): number => Math.round(inFrames(seconds, sampleRate));

/** A stretch of timeline being filled: frame 0 of `channels` is timeline frame `from`. */
export interface Window {
  channels: Float32Array[];
  from: number;
  sampleRate: number;
}

/**
 * Add a clip to a window. Timeline second `t` plays clip second `(t - origin) * speed`, from frame
 * `start` up to `end`. At normal speed the origin moves to the nearest sample, so samples pass unchanged.
 */
export function addClip(
  w: Window, clip: Clip, start: number, end: number, origin: number, speed = 1, reversed = false,
  level?: (t: number) => number,
): void {
  const lo = Math.max(start, w.from);
  const hi = Math.min(end, w.from + w.channels[0]!.length);
  if (hi <= lo) return;
  const step = (speed * clip.sampleRate) / w.sampleRate;
  const plain = Math.abs(step - 1) < 1e-9;
  const zero = plain ? frameAt(origin, w.sampleRate) : inFrames(origin, w.sampleRate);
  /** Clip position of a timeline frame. Never counted on from another one, which would depend on where a part begins. */
  const placeOf = (frame: number): number => {
    const p = plain ? frame - zero : (frame - zero) * step;
    return reversed ? clip.length - 1 - p : p;
  };
  const p0 = placeOf(lo);
  const last = placeOf(hi - 1);
  const base = Math.floor(Math.min(p0, last)) - 1;
  const count = Math.floor(Math.max(p0, last)) + 3 - base;
  if (base + count <= 0 || base >= clip.length) return;
  const mono = clip.channels.length === 1;
  if (plain && !reversed && !level) {
    // By far the most common case, so without a copy.
    const [a, b] = [p0, p0 + hi - lo];
    const shift = lo - w.from - p0;
    for (const s of clip.segments) {
      const from = Math.max(a, s.at);
      const to = Math.min(b, s.at + s.frames);
      w.channels.forEach((out, c) => {
        const source = clip.channels[mono ? 0 : c]!;
        const { values } = clip;
        if (values) for (let i = from, k = s.from - s.at; i < to; i++) out[i + shift]! += values[source[i + k]! + 32768]!;
        else for (let i = from, k = s.from - s.at; i < to; i++) out[i + shift]! += source[i + k]!;
      });
    }
    return;
  }
  let data: Float32Array | undefined;
  w.channels.forEach((out, c) => {
    if (!mono || !data) data = read(clip, mono ? 0 : c, base, count);
    for (let i = 0, o = lo - w.from; i < hi - lo; i++, o++) {
      const p = placeOf(lo + i);
      const j = Math.floor(p);
      const v = p === j ? data[j - base]! : between(data, j - base, p - j);
      out[o]! += level ? v * level((lo + i) / w.sampleRate) : v;
    }
  });
}

export type Faded = Pick<Region, 'start' | 'duration' | 'gain' | 'fadeIn' | 'fadeOut' | 'fadeInCut' | 'fadeOutCut'>;
/** Where a clip's fade-in begins and its fade-out ends: outside of it, if it was cut inside of them. */
export const silentAt = ({ start, duration, fadeInCut = 0, fadeOutCut = 0 }: Faded): [number, number] => [start - fadeInCut, start + duration + fadeOutCut];

/** Straight fades. Where they overlap, the quieter one counts. */
export function envelope(r: Faded): ((t: number) => number) | undefined {
  const { gain, fadeIn, fadeOut } = r;
  if (!(fadeIn > 0) && !(fadeOut > 0)) return gain === 1 ? undefined : () => gain;
  const [begin, end] = silentAt(r);
  return (t) => gain * Math.max(0, Math.min(1, fadeIn > 0 ? (t - begin) / fadeIn : 1, fadeOut > 0 ? (end - t) / fadeOut : 1));
}

/** What shows of one fade: how many seconds it reaches into the clip, and how open it is at the clip's edge and there. */
export interface Slope { reach: number; low: number; high: number }
export function slopeOf(r: Faded, side: 'in' | 'out'): Slope {
  const isIn = side === 'in';
  const reach = clamp(isIn ? r.fadeIn - (r.fadeInCut ?? 0) : r.fadeOut - (r.fadeOutCut ?? 0), 0, r.duration);
  const level = envelope({ ...r, gain: 1, [isIn ? 'fadeOut' : 'fadeIn']: 0 });
  const at = (into: number) => level?.(isIn ? r.start + into : r.start + r.duration - into) ?? 1;
  return { reach, low: at(0), high: at(reach) };
}
/** Notes don't fade, they are as loud as the clip was where they began, also when it has been cut since. */
export const struckAt = (r: MidiRegion, start: number, begin: number): number => (begin < r.start ? begin : start);

/** An automation lane as one value for each timeline frame of a window. */
export function laneValues(points: AutomationPoint[], from: number, frames: number, sampleRate: number): Float32Array {
  const out = new Float32Array(frames);
  let i = 0;
  for (let n = points.findIndex((p) => p.time * sampleRate > from); i < frames; n++) {
    const next = n < 0 ? undefined : points[n];
    const before = n < 0 ? points.at(-1) : points[n - 1];
    const end = next ? Math.min(frames, Math.ceil(next.time * sampleRate) - from) : frames;
    if (!next || !before) out.fill((next ?? before)!.value, i, i = Math.max(i, end));
    else {
      const slope = (next.value - before.value) / (next.time - before.time);
      for (; i < end; i++) out[i] = before.value + ((from + i) / sampleRate - before.time) * slope;
    }
  }
  return out;
}

/** Speed already built into the stretched copy a region plays from; the rest is done while reading. */
export const stretchRate = (r: AudioRegion): number => (r.preservePitch ? r.playbackRate : 1);
/** Whether a note edit is heard; one that only marks a slice isn't. */
export const isHeard = (e: PitchEdit): boolean => e.shift !== 0 || !!e.drift;
export const needsStretch = (r: AudioRegion): boolean => stretchRate(r) !== 1 || r.pitchShift !== 0 || !!r.pitchEdits?.some(isHeard);

/** Seconds. Repeats, or silence before the sound, that make a clip longer would take too much memory as one sound. */
const LONGEST_FILLED = 1200;
/** Where the stretching of a clip begins that stretches as the original app does; null for all others. */
export function stretchStart(r: AudioRegion): StretchStart | null {
  const s = r.stretch;
  // ponytail: clips longer than that fall back to the other engine, up to 0.05 s off. Make them in parts if songs need it.
  if (!s || !r.preservePitch || ((r.loopLength > 0 || s.offset < 0) && s.into + r.duration > LONGEST_FILLED)) return null;
  const passed = s.loopLength > 0 ? s.into - Math.floor(s.into / s.loopLength + 1e-6) * s.loopLength : s.into;
  const fits = Math.abs(s.offset + passed * r.playbackRate - r.offset) < 1e-6
    && (r.loopLength ? Math.abs(r.loopLength - s.loopLength) < 1e-9 && Math.abs(passed) < 1e-6 : !s.loopLength || passed + r.duration < s.loopLength + 1e-6);
  // Anything else was changed since, and the original app would begin anew too.
  return fits ? s : { start: r.start, offset: r.offset, loopLength: r.loopLength, into: 0 };
}

/** The parts of a region: one, or one for each repeat. */
export function* repeats(r: AudioRegion | MidiRegion, from: number, to: number): Generator<{ start: number; end: number }> {
  const end = regionEnd(r);
  // Repeats too short to be heard would never finish.
  if (!(r.loopLength > 1e-3)) {
    yield { start: r.start, end };
    return;
  }
  for (let k = Math.max(0, Math.floor((from - r.start) / r.loopLength) - 1); ; k++) {
    const start = r.start + k * r.loopLength;
    if (start >= Math.min(end, to)) return;
    yield { start, end: Math.min(end, start + r.loopLength) };
  }
}

/** Add an audio region to a window. `clip` is its audio, already stretched when `needsStretch`. */
export function addRegionAudio(w: Window, r: AudioRegion, clip: Clip): void {
  const sr = w.sampleRate;
  const until = (w.from + w.channels[0]!.length) / sr;
  const level = envelope(r);
  if (clip.whole) {
    addClip(w, clip, Math.round(r.start * sr), Math.round(regionEnd(r) * sr), r.start - (stretchStart(r)?.into ?? 0), 1, false, level);
    return;
  }
  for (const { start, end } of repeats(r, w.from / sr, until + 1 / sr)) {
    // The offset counts seconds of the original content, which plays `playbackRate` times as fast.
    const origin = start - r.offset / r.playbackRate;
    addClip(w, clip, frameAt(start, sr), frameAt(end, sr), origin, r.playbackRate / stretchRate(r), r.reversed, level);
  }
}

/** Slack for positions that should be equal but went through different sums. */
const EPS = 1e-4;
/** A held note is only picked up in the middle if at least this much of it is left. */
const MIN_REST = 0.01;

/**
 * Notes of a region in timeline seconds that begin within [from, to), repeats unrolled and cut at the end
 * of the repeat or region. A note already sounding where a repeat begins, or at `from` when `chase` is
 * set, starts there with what is left of it. Drum hits are only ever played from their beginning.
 */
export function regionNotes(
  r: MidiRegion, { from = r.start, to = regionEnd(r), chase = false, drums = false } = {},
  /** Told for each note where all of it would begin. */
  onNote?: (begin: number) => void,
): Note[] {
  const out: Note[] = [];
  const edge = chase ? from - EPS : from;
  for (const part of repeats(r, from, to)) {
    if (part.end <= from) continue;
    const zero = part.start - r.offset;
    let i = 0;
    if (!chase && part.start < from) {
      // Nothing before the window matters, so skip to it.
      let hi = r.notes.length;
      while (i < hi) {
        const mid = (i + hi) >> 1;
        if (zero + r.notes[mid]!.start < from) i = mid + 1;
        else hi = mid;
      }
    }
    for (; i < r.notes.length; i++) {
      const n = r.notes[i]!;
      let start = zero + n.start;
      if (start >= to || start >= part.end - EPS) break;
      const end = Math.min(start + n.duration, part.end);
      const held = !drums && n.duration > 0;
      if (start < part.start) {
        if (start < part.start - EPS && !(held && end > part.start + MIN_REST)) continue;
        start = part.start;
        if (start >= to) break;
      }
      if (start < from) {
        if (!chase || (start < edge && !(held && end > from + MIN_REST))) continue;
        start = from;
      }
      onNote?.(zero + n.start);
      out.push({ ...n, start, duration: Math.max(0, end - start) });
    }
  }
  return out;
}

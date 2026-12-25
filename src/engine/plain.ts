/**
 * Adding up tracks that are nothing but recorded sound. The mixer gathers what they play, and the sum is done here, so that
 * workers can do it as well: nothing in here needs Web Audio.
 */
import type { AutomationPoint } from '../model/types.ts';
import { laneValues } from './regions.ts';

/** A stretch of a recording as it is stored: whole numbers, played through a table of values, or samples. */
export interface Piece {
  /** Frames after the start of what is asked for. */
  at: number;
  channels: (Float32Array | Int16Array)[];
}

/** What one track adds, behind its fader. */
export interface Voice {
  pieces: Piece[];
  volume: number;
  /** For each side: the balance, or what goes to a bus. */
  steady: [left: number, right: number];
  /** Automation of the volume, and of the pan or of what goes to the bus. */
  levels?: AutomationPoint[];
  moves?: AutomationPoint[];
  isSend: boolean;
}

/**
 * Pan is a balance, as in BandLab: each side keeps its own sound and only changes level, along the sine and
 * cosine of an equal-power curve that is 1 in the middle. A StereoPannerNode would fold one side into the
 * other. Rounded the way the nodes of a moving pan do it.
 */
export const balance = (pan: number): [left: number, right: number] => {
  const angle = ((pan + 1) * Math.PI) / 4;
  const level = (v: number) => Math.fround(Math.fround(Math.SQRT2) * Math.fround(v));
  return [level(Math.cos(angle)), level(Math.sin(angle))];
};

/** To give away. */
export const copyPieces = (pieces: Piece[]): Piece[] => pieces.map((p) => ({ ...p, channels: p.channels.map((data) => data.slice()) }));

/** The pieces in one, with silence between them. A single one that has it all already stays as it is. */
export function joinPieces(pieces: Piece[], frames: number, values?: Float32Array): Float32Array<ArrayBuffer>[] {
  const [first] = pieces;
  if (first && !first.at && first.channels.every((data) => data instanceof Float32Array && data.length === frames)) return first.channels as Float32Array<ArrayBuffer>[];
  return Array.from({ length: Math.max(1, ...pieces.map((p) => p.channels.length)) }, (_, c) => {
    const out = new Float32Array(frames);
    for (const { at, channels } of pieces) {
      const data = channels[c] ?? channels[0]!;
      if (data instanceof Int16Array) for (let i = 0; i < data.length; i++) out[at + i] = values![data[i]! + 32768]!;
      else out.set(data, at);
    }
    return out;
  });
}

/** Add `data` to `out`, turned up twice and rounded after each time. */
function addTurned(out: Float32Array, at: number, data: Float32Array | Int16Array, first: number, second: number, values?: Float32Array): void {
  const { fround } = Math;
  if (data instanceof Int16Array) for (let i = 0; i < data.length; i++) out[at + i]! += fround(fround(values![data[i]! + 32768]! * first) * second);
  else for (let i = 0; i < data.length; i++) out[at + i]! += fround(fround(data[i]! * first) * second);
}

/** The same with a level or a pan that moves; `sideOf` turns a value of the pan into a level. */
function addMoved(out: Float32Array, data: Float32Array, first: number, level: Float32Array | undefined, second: number, moved: Float32Array | undefined, sideOf: ((pan: number) => number) | null): void {
  const { fround } = Math;
  let [last, side] = [NaN, second];
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!;
    // Between clips there is nothing to turn up or down.
    if (v === 0) continue;
    if (moved && moved[i] !== last) {
      last = moved[i]!;
      side = sideOf ? sideOf(last) : last;
    }
    out[i]! += fround(fround(v * (level ? level[i]! : first)) * side);
  }
}

/** The sum of these, in this order, `frames` frames from a frame of the song on; null when there is only silence. Whole numbers play as `values` say. */
export function addVoices(voices: Voice[], from: number, frames: number, sampleRate: number, values?: Float32Array): Float32Array<ArrayBuffer>[] | null {
  if (!voices.some((v) => v.pieces.length)) return null;
  const sum = [new Float32Array(frames), new Float32Array(frames)];
  for (const { pieces, volume, steady, levels, moves, isSend } of voices) {
    if (!pieces.length) continue;
    if (!levels && !moves) {
      for (const { at, channels } of pieces) sum.forEach((out, c) => addTurned(out, at, channels[c] ?? channels[0]!, volume, steady[c]!, values));
      continue;
    }
    const sound = joinPieces(pieces, frames, values);
    const level = levels && laneValues(levels, from, frames, sampleRate);
    // The fader is followed by the balance, or by what goes to the bus.
    const moved = moves && laneValues(moves, from, frames, sampleRate);
    sum.forEach((out, c) => addMoved(out, sound[c] ?? sound[0]!, volume, level, steady[c]!, moved, isSend ? null : (pan) => balance(pan)[c]!));
  }
  return sum;
}

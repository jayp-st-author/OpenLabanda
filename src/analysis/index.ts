/** Finding the key, tempo and notes of a recording in the background, and pitches live. */
<<<<<<< HEAD
import type { soundToChords } from './chords.ts';
=======
import type { measureSound } from './automix.ts';
>>>>>>> automix
import type { soundToDrums } from './drums.ts';
import type { Job } from './jobs.ts';
import type { detectKey } from './key.ts';
import type { NoteOptions, soundToNotes, soundToSung, Sung } from './notes.ts';
import type { detectTempo } from './tempo.ts';

export { detectPitch, nearestNote } from './pitch.ts';
export { soundsLikeDrums } from './drums.ts';
export { middlePitch } from './notes.ts';
export type { BeatNote, NoteOptions, Sung } from './notes.ts';

type Result<T extends (...args: never[]) => unknown> = Promise<ReturnType<T>>;

export const findKey = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof detectKey> => (
  analyse({ kind: 'key', channels, sampleRate }, signal) as Result<typeof detectKey>);

export const findTempo = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof detectTempo> => (
  analyse({ kind: 'tempo', channels, sampleRate }, signal) as Result<typeof detectTempo>);

export const findNotes = (channels: Float32Array[], sampleRate: number, options: NoteOptions, signal?: AbortSignal): Result<typeof soundToNotes> => (
  analyse({ kind: 'notes', channels, sampleRate, options }, signal) as Result<typeof soundToNotes>);

export const findDrums = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof soundToDrums> => (
  analyse({ kind: 'drums', channels, sampleRate }, signal) as Result<typeof soundToDrums>);

<<<<<<< HEAD
/** Several notes at a time. What it has learned to hear is only fetched here, because few songs need it. */
export async function findChords(channels: Float32Array[], sampleRate: number, signal?: AbortSignal, tell?: (fraction: number) => void): Promise<ReturnType<typeof soundToChords>> {
  const { weights } = await import('./basic-pitch/weights.ts');
  return analyse({ kind: 'chords', channels, sampleRate, weights: weights() }, signal, tell) as Result<typeof soundToChords>;
}
=======
/** What AutoMix needs to know of a track. */
export const listenToTrack = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof measureSound> => (
  analyse({ kind: 'mix', channels, sampleRate }, signal) as Result<typeof measureSound>);
>>>>>>> automix

const findSung = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof soundToSung> => (
  analyse({ kind: 'sung', channels, sampleRate }, signal) as Result<typeof soundToSung>);

const heard = new WeakMap<AudioBuffer, { from: number; to: number; sung: Promise<Sung> }[]>();

/**
 * What is sung between two seconds of a recording and a little around it, listened to once. Times count from the start of the recording.
 * Rejects with the signal's reason when cancelled, and then the next one to ask starts anew.
 */
// ponytail: whoever joins work in progress is stopped along with it. Count who is waiting once two views can listen at a time.
export function sungIn(source: AudioBuffer, from: number, to: number, signal?: AbortSignal): Promise<Sung> {
  const parts = heard.get(source) ?? [];
  heard.set(source, parts);
  // Whole seconds, so a small trim needs nothing new.
  const start = Math.max(0, Math.floor(from - 0.5));
  const end = Math.min(source.duration, Math.ceil(to + 0.5));
  const known = parts.find((p) => p.from <= start && p.to >= end);
  if (known) return known.sung;
  const cut = (seconds: number) => Math.round(seconds * source.sampleRate);
  const channels = Array.from({ length: Math.min(2, source.numberOfChannels) }, (_, c) => source.getChannelData(c).slice(cut(start), cut(end)));
  const sung = findSung(channels, source.sampleRate, signal).then((s): Sung => {
    const before = Math.round(start / s.hop);
    const pitch = new Float32Array(before + s.pitch.length).fill(NaN);
    pitch.set(s.pitch, before);
    return { ...s, pitch, notes: s.notes.map((n) => ({ start: n.start + start, end: n.end + start })) };
  });
  const part = { from: start, to: end, sung };
  parts.push(part);
  const forget = () => { const i = parts.indexOf(part); if (i >= 0) parts.splice(i, 1); };
  // At once, not when the rejection arrives: a clip chosen in the meantime must not wait for work that was stopped.
  signal?.addEventListener('abort', forget);
  sung.then(() => signal?.removeEventListener('abort', forget), forget);
  return sung;
}

/** Rejects with the signal's reason when cancelled. */
async function analyse(job: Job, signal?: AbortSignal, tell?: (fraction: number) => void): Promise<unknown> {
  signal?.throwIfAborted();
  if (typeof Worker !== 'undefined') return inWorker(job, signal, tell);
  const { run } = await import('./jobs.ts');
  signal?.throwIfAborted();
  return run(job, tell);
}

function inWorker(job: Job, signal?: AbortSignal, tell?: (fraction: number) => void): Promise<unknown> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let cancel = () => {};
  return new Promise((resolve, reject) => {
    cancel = () => reject(signal!.reason);
    signal?.addEventListener('abort', cancel);
    worker.onmessage = (e) => { if (typeof e.data === 'number') tell?.(e.data); else resolve(e.data); };
    worker.onerror = () => reject(new Error('Listening to this recording failed. Try a shorter part of it, or reload the page.'));
    // Copied, not handed over: the song still needs its audio.
    worker.postMessage(job);
  }).finally(() => {
    signal?.removeEventListener('abort', cancel);
    worker.terminate();
  });
}

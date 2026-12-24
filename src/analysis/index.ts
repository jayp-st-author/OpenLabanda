/** Finding the key, tempo and notes of a recording in the background, and pitches live. */
import type { Job } from './jobs.ts';
import type { detectKey } from './key.ts';
import type { NoteOptions, soundToNotes } from './notes.ts';
import type { detectTempo } from './tempo.ts';

export { detectPitch, nearestNote } from './pitch.ts';
export type { BeatNote, NoteOptions } from './notes.ts';

type Result<T extends (...args: never[]) => unknown> = Promise<ReturnType<T>>;

export const findKey = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof detectKey> => (
  analyse({ kind: 'key', channels, sampleRate }, signal) as Result<typeof detectKey>);

export const findTempo = (channels: Float32Array[], sampleRate: number, signal?: AbortSignal): Result<typeof detectTempo> => (
  analyse({ kind: 'tempo', channels, sampleRate }, signal) as Result<typeof detectTempo>);

export const findNotes = (channels: Float32Array[], sampleRate: number, options: NoteOptions, signal?: AbortSignal): Result<typeof soundToNotes> => (
  analyse({ kind: 'notes', channels, sampleRate, options }, signal) as Result<typeof soundToNotes>);

/** Rejects with the signal's reason when cancelled. */
async function analyse(job: Job, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  if (typeof Worker !== 'undefined') return inWorker(job, signal);
  const { run } = await import('./jobs.ts');
  signal?.throwIfAborted();
  return run(job);
}

function inWorker(job: Job, signal?: AbortSignal): Promise<unknown> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let cancel = () => {};
  return new Promise((resolve, reject) => {
    cancel = () => reject(signal!.reason);
    signal?.addEventListener('abort', cancel);
    worker.onmessage = (e) => resolve(e.data);
    worker.onerror = () => reject(new Error('Listening to this recording failed. Try a shorter part of it, or reload the page.'));
    // Copied, not handed over: the song still needs its audio.
    worker.postMessage(job);
  }).finally(() => {
    signal?.removeEventListener('abort', cancel);
    worker.terminate();
  });
}

import { measureSound } from './automix.ts';
import { soundToChords } from './chords.ts';
import { soundToDrums } from './drums.ts';
import { detectKey } from './key.ts';
import { soundToNotes, soundToSung, type NoteOptions } from './notes.ts';
import { detectTempo } from './tempo.ts';

export type Job = { channels: Float32Array[]; sampleRate: number } & (
  { kind: 'key' } | { kind: 'tempo' } | { kind: 'sung' } | { kind: 'drums' } | { kind: 'mix' } | { kind: 'notes'; options: NoteOptions } | { kind: 'chords'; weights: Float32Array });

/** `tell` hears how far it is, 0..1, of those that take long. */
export function run(job: Job, tell?: (fraction: number) => void) {
  if (job.kind === 'key') return detectKey(job.channels, job.sampleRate);
  if (job.kind === 'tempo') return detectTempo(job.channels, job.sampleRate);
  if (job.kind === 'sung') return soundToSung(job.channels, job.sampleRate);
  if (job.kind === 'drums') return soundToDrums(job.channels, job.sampleRate);
  if (job.kind === 'chords') return soundToChords(job.channels, job.sampleRate, job.weights, tell);
  if (job.kind === 'mix') return measureSound(job.channels, job.sampleRate);
  return soundToNotes(job.channels, job.sampleRate, job.options);
}

/** Waveform outlines of the song's sounds, worked out in the background and kept until the song closes. */
import type { Id } from '../../model/types.ts';
import { useStudio } from '../../model/store.ts';
import { audio } from '../session.ts';
import { buildPeaks, type Peaks } from './peaks.ts';

const done = new Map<Id, Peaks>();
const waiting = new Set<Id>();
const listeners = new Set<() => void>();
let working = false;

useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) { done.clear(); waiting.clear(); } });

/** Called whenever another waveform is ready to draw. */
export function onPeaks(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function work(): Promise<void> {
  working = true;
  for (const id of waiting) {
    waiting.delete(id);
    const clip = audio.clip(id);
    if (!clip) continue;
    const job = buildPeaks(clip);
    let step = job.next();
    while (!step.done) {
      // Let the screen and the player have their turn.
      await new Promise((resume) => { setTimeout(resume); });
      step = job.next();
    }
    done.set(id, step.value);
    for (const listener of listeners) listener();
  }
  working = false;
}

/** The outline, or null while the sound is loading or being worked on. */
export function peaksOf(id: Id): Peaks | null {
  const ready = done.get(id);
  if (!ready && audio.has(id) && !waiting.has(id)) {
    waiting.add(id);
    if (!working) void work();
  }
  return ready ?? null;
}

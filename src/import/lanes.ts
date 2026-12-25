/** Long sums on several cores: comparing two mixes, learning a mastering, and measuring the rest (see rest.ts). */
import { matches } from '../engine/compare.ts';
import { learnPart } from '../engine/mastering.ts';
import { onPage } from '../engine/pacer.ts';
import { addVoices } from '../engine/plain.ts';
import { createParts, type Parts, soundsIn } from './rest-parts.ts';

/** Does jobs one after the other, in a worker or on this page. Sounds given to it are gone afterwards. */
export type Lane = <J extends keyof Parts>(job: J, ...args: Parameters<Parts[J]>) => Promise<ReturnType<Parts[J]>>;

/** Workers an import is done with, kept a while: measuring the rest comes right after it, and new ones are slow at first. */
const resting: Worker[] = [];
const REST = 10_000;
let leaving: ReturnType<typeof setTimeout> | undefined;
/** Lets go of the workers that are kept. */
export function endResting(): void {
  clearTimeout(leaving);
  for (const worker of resting.splice(0)) worker.terminate();
}

/** As many as there are cores to spare. They end with `control`, or are kept for the next ones, and end it when one of them fails. */
export function openLanes(settings: Parameters<typeof createParts>, control: AbortController, keep = false): Lane[] {
  const { signal } = control;
  if (typeof Worker === 'undefined') {
    const parts = createParts(...settings);
    return [async (job, ...args) => (parts[job] as (...args: unknown[]) => never)(...args)];
  }
  // What can be touched is most likely a phone, with less memory to go round.
  const phone = navigator.maxTouchPoints > 0;
  const most = phone ? 4 : 8;
  clearTimeout(leaving);
  return Array.from({ length: Math.max(1, Math.min(most, (navigator.hardwareConcurrency || 2) - 1)) }, () => {
    const worker = resting.pop() ?? new Worker(new URL('./rest-worker.ts', import.meta.url), { type: 'module' });
    let failed = false;
    const waiting: { resolve(answer: never): void; reject(reason: unknown): void }[] = [];
    signal.addEventListener('abort', () => {
      // One in the middle of something would give its answer to whoever comes next.
      if (!keep || phone || failed || waiting.length) worker.terminate();
      else {
        resting.push(worker);
        clearTimeout(leaving);
        leaving = setTimeout(endResting, REST);
      }
      for (const { reject } of waiting) reject(signal.reason);
    }, { once: true });
    worker.onmessage = ({ data }) => waiting.shift()!.resolve(data as never);
    worker.onerror = () => {
      failed = true;
      control.abort(new Error('Measuring the song in the background failed.'));
    };
    worker.postMessage(settings);
    return (job, ...args) => new Promise((resolve, reject) => {
      signal.throwIfAborted();
      waiting.push({ resolve, reject });
      worker.postMessage([job, ...args], [...new Set(soundsIn(args).map((x) => x.buffer))]);
    });
  });
}

/** What `dryMix`, `compareMixes` and `learnMastering` need to do their sums somewhere else. */
const page = { add: onPage(addVoices), offsets: onPage(matches), learn: onPage(learnPart) };
export type Sums = typeof page;

/** Lets `work` do its sums in workers, which end with it. Should they fail, for want of memory perhaps, this page does the sums. */
export async function withSums<T>(sampleRate: number, work: (sums: Sums) => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const control = new AbortController();
  const stop = () => control.abort(signal!.reason);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const lanes = openLanes([sampleRate, 1, null], control, true);
    const spread = <J extends keyof Sums>(job: J): Sums[J] => (async (parts: number, cut: (part: number) => Parameters<Parts[J]>) => {
      const out: unknown[] = [];
      let next = 0;
      try {
        await Promise.all(lanes.map(async (lane) => {
          for (let part = next++; part < parts; part = next++) out[part] = await lane(job, ...cut(part));
        }));
        return out;
      } catch (cause) {
        signal?.throwIfAborted();
        console.error(cause);
        return (page[job] as (...args: unknown[]) => Promise<unknown[]>)(parts, cut);
      }
    }) as Sums[J];
    return await work(typeof Worker === 'undefined' ? page : { add: spread('add'), offsets: spread('offsets'), learn: spread('learn') });
  } finally {
    signal?.removeEventListener('abort', stop);
    control.abort();
  }
}

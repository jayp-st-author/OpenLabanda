/** Going through large files in workers, several at a time, so that the page has its hands free. */
import { blobCrc } from './crc.ts';
import type { Answer, Job } from './files-worker.ts';
import { type Pcm, readPcm } from './pcm.ts';
import type { Clip } from './regions.ts';

/** Bytes below which a file is read before a worker has got the message. */
const SMALL = 1 << 20;
/** Milliseconds without work after which the workers go. */
const IDLE = 300;

const idle: Worker[] = [];
let leaving: ReturnType<typeof setTimeout> | undefined;

/** Callers read as many files at once as is good for the computer, so there are never more workers than that. */
async function inWorker<T>(job: Job): Promise<T> {
  clearTimeout(leaving);
  const worker = idle.pop() ?? new Worker(new URL('./files-worker.ts', import.meta.url), { type: 'module' });
  try {
    const answer = await new Promise<Answer>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Answer>) => resolve(data);
      worker.onerror = (e) => reject(new Error(e.message || 'A worker could not be started.'));
      worker.postMessage(job);
    });
    if ('failed' in answer) throw new Error(answer.failed);
    idle.push(worker);
    return answer.done as T;
  } catch (error) {
    worker.terminate();
    throw error;
  } finally {
    clearTimeout(leaving);
    leaving = setTimeout(() => { for (const w of idle.splice(0)) w.terminate(); }, IDLE);
  }
}

/** Should a worker fail, the page does it, and says what is wrong if that fails as well. */
const away = <T>(job: Job, here: () => Promise<T>): Promise<T> => (
  job.blob.size < SMALL || typeof Worker === 'undefined' ? here() : inWorker<T>(job).catch(here)
);

/** The CRC-32 of a file. */
export const checksum = (blob: Blob): Promise<number> => away({ blob }, () => blobCrc(blob));
/** The sound of a 16-bit WAV file without its long silences, as whole numbers. */
export const readWav = (blob: Blob, pcm: Pcm, sampleRate: number): Promise<Clip> => away({ blob, pcm, sampleRate }, () => readPcm(blob, pcm, sampleRate));

import { blobCrc } from './crc.ts';
import { packWav, unpackWav } from './packed.ts';
import { type Pcm, readPcm } from './pcm.ts';
import type { Clip } from './regions.ts';

/** A file to read the sound of, to pack, to unpack, or to work out the checksum of. */
export type Job = { blob: Blob; pcm: Pcm; sampleRate: number } | { blob: Blob; pack: true } | { blob: Blob; limit: number } | { blob: Blob };
export type Answer = { done: Clip | number | Blob | null } | { failed: string };

const post = (answer: Answer, transfer: Transferable[] = []): void => self.postMessage(answer, { transfer });

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    if ('pcm' in data) {
      const clip = await readPcm(data.blob, data.pcm, data.sampleRate);
      post({ done: clip }, clip.channels.map((c) => c.buffer as ArrayBuffer));
    } else if ('pack' in data) post({ done: await packWav(data.blob) });
    else if ('limit' in data) post({ done: await unpackWav(data.blob, data.limit) });
    else post({ done: await blobCrc(data.blob) });
  } catch (error) {
    // What fails after an await never reaches the page's `onerror` by itself.
    post({ failed: String(error) });
  }
};

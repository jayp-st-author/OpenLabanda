/** Telling a full memory from everything else that can go wrong, so nobody takes it for a damaged file. */

import { pacer } from './pacer.ts';

/** What happened and what helps, in words for the user. */
export class NoMemory extends Error {
  constructor(what: string, cause?: unknown) {
    super(`${what} Close other tabs and programs, then try again. If that isn't enough, use a computer with more memory, or make the song shorter or its tracks fewer.`, { cause });
  }
}

/**
 * Browsers have no error of their own for it: arrays fail with a RangeError, as endless recursion does too, audio
 * buffers with a NotSupportedError, and a worker only passes on the words.
 */
export function isNoMemory(error: unknown): boolean {
  if (error instanceof NoMemory) return true;
  const { name = '', message = '' } = (error ?? {}) as Partial<Error>;
  if (/call stack|recursion/i.test(message)) return false;
  return name === 'RangeError' || (name === 'NotSupportedError' && /AudioBuffer|createBuffer/.test(message)) || /out of memory|allocation failed/i.test(message);
}

/** The error as it is, or when the memory was full, one that says what that means here. */
export const inWords = (error: unknown, what: string): unknown => (isNoMemory(error) ? new NoMemory(what, error) : error);

/** Gives the memory back now, instead of when the browser gets to it. */
export const free = (all: ArrayBufferLike): void => { if (all.byteLength) (all as { transfer?(size: number): void }).transfer?.(0); };

/** Throws a RangeError unless this much memory can still be had, and gives it back at once. */
export const needRoom = (bytes: number): void => free(new ArrayBuffer(bytes));

/**
 * Empties what an offline context has rendered. Chrome never frees a context that has loaded worklets, nor its result
 * (seen in version 152), so every render of a song would keep about 100 MB until the page is closed.
 */
export function letGo(render: AudioBuffer): void {
  for (let c = 0; c < render.numberOfChannels; c++) free(render.getChannelData(c).buffer);
}

/** A stretch of a render in a buffer of its own. The render is empty afterwards. */
export async function takeOut(render: AudioBuffer, from = 0, length = render.length): Promise<AudioBuffer> {
  const { numberOfChannels, sampleRate } = render;
  const out = new AudioBuffer({ length, numberOfChannels, sampleRate });
  const rest = pacer();
  for (let c = 0; c < numberOfChannels; c++) {
    const data = render.getChannelData(c).subarray(from, from + length);
    for (let at = 0; at < data.length; at += 1 << 20) {
      out.copyToChannel(data.subarray(at, at + (1 << 20)), c, at);
      await rest();
    }
  }
  letGo(render);
  return out;
}

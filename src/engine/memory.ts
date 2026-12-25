/** Telling a full memory from everything else that can go wrong, so nobody takes it for a damaged file. */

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

/** Throws a RangeError unless this much memory can still be had, and gives it back at once. */
export function needRoom(bytes: number): void {
  const all = new ArrayBuffer(bytes);
  (all as { transfer?(size: number): void }).transfer?.(0);
}

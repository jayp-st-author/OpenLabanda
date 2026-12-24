/** Running the same thing on our own Web Audio (src/engine/soft) and on the library of the tests. */
import { names } from '../src/engine/soft/context.ts';

const theirs = Object.fromEntries(Object.keys(names).map((name) => [name, (globalThis as Record<string, unknown>)[name]]));

/** Both results, ours first. One after the other, because the classes are found by their global names. */
export async function both<T>(job: () => Promise<T>): Promise<[T, T]> {
  Object.assign(globalThis, names);
  try {
    const ours = await job();
    Object.assign(globalThis, theirs);
    return [ours, await job()];
  } finally { Object.assign(globalThis, theirs); }
}

/** How loud the second is, and how much the first differs from it, below its level. In dB. */
export function apart(a: Float32Array[], b: Float32Array[]): { level: number; off: number } {
  let [all, off, frames] = [0, 0, 0];
  b.forEach((side, c) => {
    if (a[c]!.length !== side.length) throw new Error(`${a[c]!.length} frames instead of ${side.length}`);
    side.forEach((v, i) => { all += v * v; off += (v - a[c]![i]!) ** 2; });
    frames += side.length;
  });
  return { level: 10 * Math.log10(all / frames + 1e-30), off: 10 * Math.log10(off / (all + 1e-30) + 1e-30) };
}

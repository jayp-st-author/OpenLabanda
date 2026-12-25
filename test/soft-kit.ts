/** Running the same thing on our own Web Audio (src/engine/soft) and on the library of the tests. */
import { names } from '../src/engine/soft/context.ts';

/**
 * Lets the library do loops the way Chromium does. There, a node that is asked while it waits for the loop gives its last
 * block, so each round takes 128 frames more than its delays. Here a delay in the connection that closes a loop does that.
 */
export async function likeChromium<T>(job: () => Promise<T>): Promise<T> {
  let proto = Object.getPrototypeOf(GainNode.prototype) as AudioNode;
  while (!Object.hasOwn(proto, 'connect')) proto = Object.getPrototypeOf(proto) as AudioNode;
  const connect = proto.connect as (...args: unknown[]) => AudioNode;
  const edges = new WeakMap<object, Set<object>>();
  const leads = (from: object, to: object, seen = new Set<object>()): boolean =>
    from === to || (!seen.has(from) && !!seen.add(from) && [...edges.get(from) ?? []].some((n) => leads(n, to, seen)));
  proto.connect = function closing(this: AudioNode, to: AudioNode, output = 0, input = 0) {
    if (!(to instanceof AudioNode)) return connect.call(this, to, output);
    const closes = leads(to, this);
    edges.set(this, (edges.get(this) ?? new Set()).add(to));
    if (!closes) return connect.call(this, to, output, input);
    const block = new DelayNode(this.context, { delayTime: 128 / this.context.sampleRate });
    connect.call(this, block, output);
    return connect.call(block, to, 0, input);
  } as never;
  try { return await job(); } finally { proto.connect = connect as never; }
}

const theirs = Object.fromEntries(Object.keys(names).map((name) => [name, (globalThis as Record<string, unknown>)[name]]));

/** What our own Web Audio gives, as it is in the app. */
export async function soft<T>(job: () => Promise<T>): Promise<T> {
  Object.assign(globalThis, names);
  try { return await job(); } finally { Object.assign(globalThis, theirs); }
}

/** Both results, ours first. One after the other, because the classes are found by their global names. */
export async function both<T>(job: () => Promise<T>): Promise<[T, T]> {
  names.BiquadFilterNode.rounds = false;
  try { return [await soft(job), await likeChromium(job)]; } finally { names.BiquadFilterNode.rounds = true; }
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

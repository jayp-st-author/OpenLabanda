/**
 * For long sums on the page's own thread: `await rest()` inside the loop, and the page can draw and answer
 * clicks every so often. Uses messages, because browsers slow timers down to one a second in hidden tabs.
 */
export function pacer(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < 12) return undefined;
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        since = performance.now();
        resolve();
      };
      port2.postMessage(0);
    });
  };
}

/** Does a sum for every part of something long, and gives back the results in order. `cut` makes what a part needs. */
export type InParts<A extends unknown[], R> = (parts: number, cut: (part: number) => A) => Promise<R[]>;
/** On this page. Workers do the same; see src/import/lanes.ts. */
export const onPage = <A extends unknown[], R>(sum: (...args: A) => R): InParts<A, R> => async (parts, cut) => {
  const rest = pacer();
  const out: R[] = [];
  for (let part = 0; part < parts; part++) {
    await rest();
    out.push(sum(...cut(part)));
  }
  return out;
};

/** Both sides from one frame to another, as a copy to give away. Silence where the sound hasn't begun or has ended. */
export const stretch = (sides: readonly Float32Array[], from: number, to: number): Float32Array<ArrayBuffer>[] => sides.map((data) => {
  const out = new Float32Array(to - from);
  const first = Math.min(data.length, Math.max(0, from));
  out.set(data.subarray(first, Math.max(first, to)), Math.max(0, first - from));
  return out;
});

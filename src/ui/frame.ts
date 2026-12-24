/** One animation loop for everything that moves: playhead, meters, live waveforms. Idle when nobody listens. */
type Callback = (now: number) => void;
const callbacks = new Set<Callback>();
let handle = 0;

function tick(now: number): void {
  for (const callback of callbacks) callback(now);
  handle = callbacks.size ? requestAnimationFrame(tick) : 0;
}

/** Run on every frame until the returned function is called. Write to the DOM directly from here, not to React state. */
export function onFrame(callback: Callback): () => void {
  callbacks.add(callback);
  handle ||= requestAnimationFrame(tick);
  return () => { callbacks.delete(callback); };
}

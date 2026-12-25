/** Gives Node the browser's audio classes, so app code runs unchanged in tests. */
import * as webaudio from 'node-web-audio-api';
import { vi } from 'vitest';

const { waitFor } = vi;
vi.waitFor = (check, limit = 20_000) => waitFor(check, limit);

for (const [name, value] of Object.entries(webaudio)) {
  if (!(name in globalThis) && typeof value === 'function') Object.assign(globalThis, { [name]: value });
}

// Runs without the computer's sound output: GitHub's machines have none, and nobody wants to hear the tests.
Object.assign(globalThis, { AudioContext: class extends webaudio.AudioContext {
  constructor(options?: AudioContextOptions) { super({ ...options, sinkId: { type: 'none' } } as AudioContextOptions); }
} });

// In this library a planned pause only counts once another thread has taken it in; on a slow machine, playing could begin first.
const offline = webaudio.OfflineAudioContext.prototype;
const { suspend, startRendering } = offline;
const pausing = new WeakSet<object>();
offline.suspend = function (time) { pausing.add(this); return suspend.call(this, time); };
offline.startRendering = async function () {
  if (pausing.has(this)) await new Promise((done) => { setTimeout(done, 50); });
  return startRendering.call(this);
};

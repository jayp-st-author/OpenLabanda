/** Gives Node the browser's audio classes, so app code runs unchanged in tests. */
import * as webaudio from 'node-web-audio-api';

for (const [name, value] of Object.entries(webaudio)) {
  if (!(name in globalThis) && typeof value === 'function') Object.assign(globalThis, { [name]: value });
}

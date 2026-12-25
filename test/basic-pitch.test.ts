import { expect, test } from 'vitest';
import { basicPitch, FRAMES, RATE, SAMPLES } from '../src/analysis/basic-pitch/network.ts';
import { weights } from '../src/analysis/basic-pitch/weights.ts';
import reference from './fixtures/basic-pitch.json' with { type: 'json' };

// The reference comes from nmp.onnx itself, worked out step by step outside of this repository. The same steps gave what
// Spotify publishes for its own test recording.
test('the network gives the numbers of the original', () => {
  const sound = new Float32Array(SAMPLES).map((_, i) => {
    const t = i / RATE;
    let v = 0;
    for (const [pitch, from, to] of [[60, 0.2, 1], [64, 0.2, 1], [67, 0.2, 1], [38, 0.6, 1.5], [81, 1.3, 1.8]] as const) {
      if (t >= from && t < to) for (let h = 1; h < 6; h++) v += (0.1 / h) * Math.exp(-3 * (t - from)) * Math.sin(2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12) * h * t);
    }
    return v;
  });
  const hear = basicPitch(weights());
  hear(new Float32Array(SAMPLES));
  const heard = hear(sound);
  let worst = 0;
  reference.frames.forEach((frame, row) => {
    for (const [name, step] of [['note', 1], ['onset', 1], ['contour', 3]] as const) {
      const width = heard[name].length / FRAMES;
      reference[name][row]!.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - heard[name][frame * width + i * step]!)); });
    }
  });
  expect(worst).toBeLessThan(0.0005);
});

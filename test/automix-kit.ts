/** Made-up tracks for the AutoMix tests: the same every time, and nothing like a real song. */
import { audio, noise, SR } from './engine-kit.ts';

type Wave = (t: number, i: number) => number;
const make = (seconds: number, wave: Wave) => new Float32Array(Math.round(seconds * SR)).map((_, i) => wave(i / SR, i));
const saw = (hz: number, t: number, top: number) => {
  let v = 0;
  for (let n = 1; n * hz < top; n++) v += Math.sin(2 * Math.PI * hz * n * t) / n;
  return v;
};
/** Phrases of syllables with a pause after each. */
const sung = (t: number) => (t % 4 < 3.2 ? Math.max(0, Math.sin(2 * Math.PI * 1.6 * t)) ** 0.7 * (0.5 + 0.5 * Math.sin(t * 1.3) ** 2) : 0);

export const voice = (seconds: number, level: number, hz = 220) => make(seconds, (t) => level * sung(t) * saw(hz * (1 + 0.004 * Math.sin(33 * t)), t, 4000));
export const guitar = (seconds: number, level: number, shift = 1) => make(seconds, (t) => (
  level * Math.exp(-2 * (t % 0.5)) * [196, 247, 294].reduce((sum, hz) => sum + saw(hz * shift, t, 3000), 0) / 3
));
export const bass = (seconds: number, level: number) => make(seconds, (t) => level * Math.exp(-3 * (t % 0.5)) * saw(55, t, 400));
export const drums = (seconds: number, level: number) => {
  const hiss = noise(Math.round(seconds * SR), 5);
  return make(seconds, (t, i) => {
    const [kick, snare, hat] = [t % 1, (t + 0.5) % 1, t % 0.25];
    return level * (Math.sin(2 * Math.PI * (50 * kick + 4 * (1 - Math.exp(-30 * kick)))) * Math.exp(-9 * kick) + 0.5 * hiss[i]! * Math.exp(-22 * snare) + 0.12 * (hiss[i]! - (hiss[i - 1] ?? 0)) * Math.exp(-60 * hat));
  });
};
export const both = (sound: Float32Array<ArrayBuffer>) => audio(sound, sound);

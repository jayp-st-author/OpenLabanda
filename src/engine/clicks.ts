/** The metronome's sounds, made here so that nothing has to be downloaded. */
import { SILENT_END } from './graph.ts';

export const CLICK_SOUNDS = { click: 'Click', wood: 'Wood', beep: 'Beep', hihat: 'Hi-hat' } as const;
export type ClickSound = keyof typeof CLICK_SOUNDS;

/** How long each rings, and its wave `t` seconds in. `k` is 1.5 for the first beat of a bar and 1 for the others. */
const VOICES: Record<ClickSound, { seconds: number; wave(t: number, k: number): number }> = {
  click: { seconds: 0.04, wave: (t, k) => 0.5 * Math.exp(-t * 130) * tone(k > 1 ? 1760 : 1175, t) },
  // Two knocks that are not in tune with each other, like a hollow block.
  wood: { seconds: 0.06, wave: (t, k) => 0.5 * (Math.exp(-t * 90) * tone(620 * k, t) + 0.6 * Math.exp(-t * 160) * tone(1490 * k, t)) },
  beep: { seconds: 0.07, wave: (t, k) => 0.35 * Math.min(1, (0.07 - t) * 200) * tone(880 * k, t) },
  hihat: { seconds: 0.06, wave: (t, k) => 0.4 * k * Math.exp(-t * (k > 1 ? 50 : 110)) * hiss() },
};
const tone = (hz: number, t: number): number => Math.sin(2 * Math.PI * hz * t);

let seed = 1;
let last = 0;
/** Noise with the low end taken out: each sample minus the one before. */
function hiss(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) | 0;
  const now = seed / 2 ** 31;
  const out = (now - last) / 2;
  last = now;
  return out;
}

/** The first beat of a bar, the others and the softer, higher subdivisions. Each has a silent end (see `SILENT_END`). */
export function makeClicks(ctx: BaseAudioContext, sound: ClickSound): { accent: AudioBuffer; beat: AudioBuffer; subdivision: AudioBuffer } {
  const make = (k: number, level = 1): AudioBuffer => {
    const { seconds, wave } = VOICES[sound];
    const frames = Math.round(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, frames + SILENT_END, ctx.sampleRate);
    buffer.copyToChannel(new Float32Array(frames).map((_, i) => level * Math.min(1, (i / ctx.sampleRate) * 2000) * wave(i / ctx.sampleRate, k)), 0);
    return buffer;
  };
  return { accent: make(1.5), beat: make(1), subdivision: make(1.25, 0.45) };
}

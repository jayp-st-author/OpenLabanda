/** Rendering and measuring shared by the instrument tests. */
import { prepareWorklets } from '../src/engine/worklet.ts';
import type { InstrumentDef, InstrumentNode } from '../src/instruments/types.ts';
import type { ParamValue, SamplerPad } from '../src/model/types.ts';
import { defaultInstrumentParams } from '../src/instruments/registry.ts';

export const RATE = 44100;
export type Sound = [Float32Array, Float32Array];
export interface Extra { params?: Record<string, ParamValue>; pads?: SamplerPad[]; audio?: Record<string, AudioBuffer> }

export async function render(def: InstrumentDef, seconds: number, score: (node: InstrumentNode) => void, extra: Extra = {}): Promise<Sound> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  await prepareWorklets(ctx);
  const node = def.create(ctx, { ...defaultInstrumentParams(def), ...extra.params }, { bpm: 120, pads: extra.pads ?? [], getAudio: (id) => extra.audio?.[id] });
  node.output.connect(ctx.destination);
  score(node);
  const out = await ctx.startRendering();
  return [out.getChannelData(0).slice(), out.getChannelData(1).slice()];
}

/** Runs jobs side by side, a few at a time. */
export async function each<T, R>(items: T[], job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < items.length) { const i = next++; out[i] = await job(items[i]!); }
  }));
  return out;
}

export const cut = ([l, r]: Sound, from: number, to: number): Sound => [l.subarray(from * RATE, to * RATE), r.subarray(from * RATE, to * RATE)];
export const db = (x: number) => 20 * Math.log10(x + 1e-12);
export const rms = ([l, r]: Sound) => Math.sqrt(l.reduce((a, v, i) => a + v * v + r[i]! ** 2, 0) / (2 * l.length));
export const peak = ([l, r]: Sound) => l.reduce((a, v, i) => Math.max(a, Math.abs(v), Math.abs(r[i]!)), 0);
export const jump = ([l, r]: Sound) => l.reduce((a, _, i) => (i ? Math.max(a, Math.abs(l[i]! - l[i - 1]!), Math.abs(r[i]! - r[i - 1]!)) : a), 0);

/** Share of the sound's energy in fast movement: rises with brightness, whatever the level. */
export const brightness = (s: Sound) => {
  const d = s.map((c) => c.map((v, i) => (i ? v - c[i - 1]! : 0))) as Sound;
  return rms(d) / rms(s);
};

/** Level and phase of one frequency, seen through a Hann window. */
export function probe(x: Float32Array, hz: number, from: number, length: number): { level: number; phase: number } {
  let re = 0, im = 0;
  for (let i = 0; i < length; i++) {
    const v = (x[from + i] ?? 0) * (1 - Math.cos((2 * Math.PI * i) / length)), w = (2 * Math.PI * hz * (from + i)) / RATE;
    re += v * Math.cos(w);
    im -= v * Math.sin(w);
  }
  return { level: Math.hypot(re, im) / length, phase: Math.atan2(im, re) };
}

/** How far the tone near `hz` is from it, in cents, by how its phase drifts over time. */
export function cents([l, r]: Sound, hz: number): number {
  const x = l.map((v, i) => v + r[i]!), size = Math.floor(0.4 * RATE), hop = Math.floor(0.02 * RATE);
  let total = 0, weight = 0;
  let last = probe(x, hz, Math.floor(0.08 * RATE), size);
  for (let at = Math.floor(0.08 * RATE) + hop; at + size < x.length; at += hop) {
    const now = probe(x, hz, at, size);
    let d = now.phase - last.phase;
    d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    total += d * now.level;
    weight += now.level;
    last = now;
  }
  return 1200 * Math.log2(1 + (total / weight / (2 * Math.PI)) * (RATE / hop) / hz);
}

/** Offline rendering and measuring for the effect tests. */
import { describe, expect, test } from 'vitest';
import { defaultParams, effectById, effects } from '../src/effects/registry.ts';
import type { EffectDef, EffectNode } from '../src/effects/types.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import type { ParamValue } from '../src/model/types.ts';

export const SR = 44100;
export const db = (v: number) => 20 * Math.log10(v);
export const level = (v: number) => 10 ** (v / 20);
export type Params = Record<string, ParamValue>;
type Fx = Pick<EffectNode, 'input' | 'output'>;

export const samples = (seconds: number, f: (t: number, i: number) => number) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => f(i / SR, i));
export const sine = (hz: number, dbfs: number, seconds: number) => samples(seconds, (t) => level(dbfs) * Math.sin(2 * Math.PI * hz * t));
export const impulse = (seconds: number) => samples(seconds, (_, i) => (i === 0 ? 1 : 0));
let seed = 1;
export const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 2 ** 30 - 1; };

/** Plays `input` (one array per channel) through several graphs side by side; two output channels each. */
export async function render(input: Float32Array<ArrayBuffer>[], ...graphs: ((ctx: OfflineAudioContext) => Fx)[]): Promise<Float32Array[][]> {
  const ctx = new OfflineAudioContext(graphs.length * 2, input[0]!.length, SR);
  await prepareWorklets(ctx);
  const buffer = ctx.createBuffer(input.length, input[0]!.length, SR);
  input.forEach((data, c) => buffer.copyToChannel(data, c));
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const merge = ctx.createChannelMerger(graphs.length * 2);
  graphs.forEach((graph, i) => {
    const fx = graph(ctx);
    const split = ctx.createChannelSplitter(2);
    const stereo = ctx.createGain();
    stereo.channelCount = 2;
    stereo.channelCountMode = 'explicit';
    src.connect(fx.input);
    fx.output.connect(stereo).connect(split);
    split.connect(merge, 0, i * 2);
    split.connect(merge, 1, i * 2 + 1);
  });
  merge.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  // Copies, because in the Node audio library the samples are freed together with their buffer.
  return graphs.map((_, i) => [out.getChannelData(i * 2).slice(), out.getChannelData(i * 2 + 1).slice()]);
}

export const def = (id: string) => effectById(id)!;
export const fx = (id: string, params: Params = {}) => (ctx: BaseAudioContext) => def(id).create(ctx, params, { bpm: 120 });

/** Amplitude at one frequency; over a whole impulse response this is the filter's gain. */
export function bin(x: Float32Array, hz: number, from = 0, to = x.length): number {
  let re = 0, im = 0;
  for (let i = from; i < to; i++) { const w = (2 * Math.PI * hz * i) / SR; re += x[i]! * Math.cos(w); im += x[i]! * Math.sin(w); }
  return Math.hypot(re, im);
}

/** Steady gain in dB for sines of several levels. */
export async function gains(id: string, params: Params, levels: number[], hz = 1000, seconds = 1.5): Promise<number[]> {
  // One context for all, because starting one takes longer than rendering.
  const outs = await render([sine(hz, 0, seconds)], ...levels.map((l) => (ctx: BaseAudioContext) => {
    const input = new GainNode(ctx, { gain: level(l) });
    const n = fx(id, params)(ctx);
    input.connect(n.input);
    return { input, output: n.output };
  }));
  const from = Math.round((seconds - 0.3) * SR);
  return outs.map(([out], i) => db(bin(out!, hz, from) / ((out!.length - from) / 2)) - levels[i]!);
}

export async function response(id: string, params: Params, freqs: number[]): Promise<number[]> {
  const [[out]] = await render([impulse(1)], fx(id, params)) as [[Float32Array]];
  return freqs.map((f) => db(bin(out, f)));
}

export const near = (got: number[], want: number[], within: number) => got.forEach((g, i) => expect(Math.abs(g - want[i]!), `point ${i}: got ${g.toFixed(2)}, want ${want[i]}`).toBeLessThan(within));

/** Runs every second group of effects at default, lowest and highest settings; two files share the work. */
export const sweep = (part: 0 | 1) => describe('every effect makes sane sound', () => {
  const ends = (e: EffectDef, end: 'min' | 'max'): Params => Object.fromEntries(e.params.map((p) => [
    p.key, p.type === 'number' ? p[end] : p.type === 'switch' ? end === 'max' : p.options.at(end === 'min' ? 0 : -1)!.value,
  ]));
  // Dry and wet (or a gate's threshold) at zero really is silence.
  const maySilence = (e: EffectDef) => e.params.some((p) => p.key === 'dry');
  const sound = (seconds: number) => {
    const left = samples(seconds, (t) => (t < seconds - 0.3 ? 0.35 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 1760 * t) + 0.08 * rand() : 0));
    return [left, left.map((v, i) => 0.8 * v + 0.05 * Math.sin((2 * Math.PI * 500 * i) / SR))];
  };
  const short = sound(1);
  // The longest delay is 5 s plus 2 s offset, the longest reversed stretch 8 s.
  const long = sound(9);

  const isLong = (e: EffectDef) => e.category === 'delay' || e.id === 'reverser';
  // Four effects share a context, because starting one takes longer than rendering.
  const groups = [effects.filter(isLong), effects.filter((e) => !isLong(e))].flatMap((list) =>
    Array.from({ length: Math.ceil(list.length / 4) }, (_, i) => list.slice(i * 4, i * 4 + 4))).filter((_, i) => i % 2 === part);

  test.each(groups.map((g) => [g.map((e) => e.id).join(', '), g] as const))('%s', async (_, group) => {
    const cases = group.flatMap((e) => [defaultParams(e), ends(e, 'min'), ends(e, 'max'), defaultParams(e)].map((params, i) => ({
      e, params, mono: i === 3, name: `${e.id}, ${['default', 'minimum', 'maximum', 'mono'][i]}`, silent: i === 1 && maySilence(e),
    })));
    const outs = await render(isLong(group[0]!) ? long : short, ...cases.map((c) => (ctx: BaseAudioContext) => {
      const n = c.e.create(ctx, c.params, { bpm: 120 });
      if (!c.mono) return n;
      const mono = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit' });
      mono.connect(n.input);
      return { input: mono, output: n.output };
    }));
    outs.forEach((out, i) => {
      const { name, silent } = cases[i]!;
      let peak = 0;
      for (const ch of out) for (const v of ch) { if (!Number.isFinite(v)) throw new Error(`${name}: not finite`); peak = Math.max(peak, Math.abs(v)); }
      expect(peak, name).toBeLessThan(level(24));
      if (!silent) expect(peak, name).toBeGreaterThan(1e-5);
    });
  });
});

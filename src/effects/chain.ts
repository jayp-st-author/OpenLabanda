import type { Effect } from '../model/types.ts';
import type { EffectEnv, EffectNode } from './types.ts';
import { glide, Graph, series, when } from './kit.ts';
import { effectById } from './registry.ts';

export interface Chain {
  input: AudioNode;
  output: AudioNode;
  /** Wet/dry of the whole chain, 0..1. */
  setMix(mix: number, at?: number): void;
  /** The running effect, or undefined when it is bypassed or unknown. */
  node(effectId: string): EffectNode | undefined;
  /** Seconds. */
  latency: number;
  dispose(): void;
}

/**
 * Connects effects in order. Bypassed and unknown ones are left out, so sound passes them bit for
 * bit. Rebuild the chain when effects are added, removed, reordered or bypassed.
 */
export function buildChain(ctx: BaseAudioContext, effects: Effect[], fxMix: number, env: EffectEnv): Chain {
  const nodes = new Map<string, EffectNode>();
  for (const e of effects) {
    const def = e.bypass ? undefined : effectById(e.type);
    if (def) nodes.set(e.id, def.create(ctx, e.params, env));
  }
  const active = [...nodes.values()];
  const latency = active.reduce((sum, n) => sum + n.latency, 0);
  const g = new Graph(ctx, env.bpm, {});
  const input = g.gain();
  const output = g.gain();
  const wet = g.gain();
  const dry = g.gain();
  let last: AudioNode = input;
  for (const n of active) {
    last.connect(n.input);
    last = n.output;
  }
  series(last, wet, output);
  series(input, ...(latency ? [g.delay(latency, latency + 0.1)] : []), dry, output);
  const setMix = (mix: number, at: number) => {
    const m = Math.min(1, Math.max(0, mix));
    glide(wet.gain, m, at);
    glide(dry.gain, 1 - m, at);
  };
  setMix(fxMix, -1);
  return {
    input,
    output,
    latency,
    setMix: (mix, at) => setMix(mix, when(ctx, at)),
    node: (id) => nodes.get(id),
    dispose() {
      active.forEach((n) => n.dispose());
      g.dispose();
    },
  };
}

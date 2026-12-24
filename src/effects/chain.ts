import type { Effect } from '../model/types.ts';
import type { EffectEnv, EffectNode } from './types.ts';
import { glide, Graph, notPast, series } from './kit.ts';
import { effectById } from './registry.ts';

export interface Chain {
  input: AudioNode;
  output: AudioNode;
  /** Wet/dry of the whole chain, 0..1. */
  setMix(mix: number, at?: number): void;
  /** Song second `songTime` enters the chain at context time `at`. May be called ahead of time and again. */
  sync(at: number, songTime: number): void;
  /** Forget changes planned for `at` or later, those of the effects too; what has been applied stays. */
  cancel(at: number): void;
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
  const active: EffectNode[] = [];
  const byId = new Map<string, EffectNode>();
  for (const e of effects) {
    const def = e.bypass ? undefined : effectById(e.type);
    if (!def) continue;
    const node = def.create(ctx, e.params, env);
    active.push(node);
    if (!byId.has(e.id)) byId.set(e.id, node);
  }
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
    const m = Number.isFinite(mix) ? Math.min(1, Math.max(0, mix)) : 1;
    glide(wet.gain, m, at);
    glide(dry.gain, 1 - m, at);
  };
  setMix(fxMix, -1);
  /** Song positions that may not have come out of the last effect yet. */
  let positions: { at: number; songTime: number }[] = [];
  const announce = (position: { at: number; songTime: number }, only = -Infinity) => {
    let here = position.at;
    for (const n of active) {
      if (here >= only) n.sync?.(here, position.songTime);
      here += n.latency;
    }
  };
  return {
    input,
    output,
    latency,
    setMix: (mix, at) => g.plan((from) => setMix(mix, from), at),
    sync(at, songTime) {
      positions = positions.filter((p) => p.at + latency >= ctx.currentTime);
      positions.push({ at, songTime });
      announce({ at, songTime });
    },
    cancel(at) {
      const since = notPast(ctx, at);
      g.cancel(since);
      active.forEach((n) => n.cancel?.(since));
      positions = positions.filter((p) => p.at < since);
      // To effects further down, a position from before `since` may have looked like a later one.
      positions.forEach((p) => announce(p, since));
    },
    node: (id) => byId.get(id),
    dispose() {
      active.forEach((n) => n.dispose());
      g.dispose();
    },
  };
}

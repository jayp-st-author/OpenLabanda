import type { AutoPitch, ParamValue } from '../model/types.ts';
import type { EffectNode } from './types.ts';
import { audioParam, glide, Graph } from './kit.ts';
import { tuneFrames } from './processors.ts';

export interface AutoPitchNode extends EffectNode {
  update(settings: AutoPitch): void;
}

/**
 * Vocal tuning. Finds the sung pitch, pulls it to the nearest note of the scale, and leaves
 * breaths, consonants and noise exactly as they were. The delay is the same in every setting,
 * bypass included, so nothing shifts in time while you compare.
 */
export function createAutoPitch(ctx: BaseAudioContext, settings: AutoPitch): AutoPitchNode {
  const g = new Graph(ctx, 120, {});
  const node = g.worklet('ol-autopitch');
  let now = settings;
  const apply = (at: number) => {
    const clean = (v: number, fallback: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
    // Saved settings may be incomplete; without a scale every note is allowed.
    const scale = (now.scale ?? []).filter(Number.isFinite).reduce((mask, s) => mask | (1 << (((s % 12) + 12) % 12)), 0) || 4095;
    glide(audioParam(node, 'mix'), now.bypass ? 0 : clean(now.mix, 1), at, 0.0001);
    glide(audioParam(node, 'strength'), clean(now.strength, 0.5), at);
    const steps: [string, number][] = [['tonic', Number.isFinite(now.tonic) ? now.tonic : 0], ['scale', scale]];
    for (const [name, value] of steps) {
      if (at < 0) audioParam(node, name).value = value;
      else audioParam(node, name).setValueAtTime(value, at);
    }
  };
  apply(-1);
  const change = (next: () => AutoPitch, at?: number) => g.plan((from) => {
    const was = now;
    g.onUndo(() => { now = was; });
    now = next();
    apply(from);
  }, at);
  return {
    input: node,
    output: node,
    latency: tuneFrames(ctx.sampleRate) / ctx.sampleRate,
    update: (next) => change(() => next),
    set(key: string, value: ParamValue, at?: number) {
      if (key === 'bypass' || (key in now && key !== 'scale' && typeof value === 'number')) {
        change(() => ({ ...now, [key]: key === 'bypass' ? Boolean(value) : value }), at);
      }
    },
    sync: (at, songTime) => g.sync(at, songTime),
    cancel: (at) => g.cancel(at),
    dispose: () => g.dispose(),
  };
}

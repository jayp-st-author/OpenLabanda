import type { ParamValue } from '../model/types.ts';
import type { EffectDef } from './types.ts';
import { amps } from './amp.ts';
import { creative } from './creative.ts';
import { delay } from './delay.ts';
import { drives } from './drive.ts';
import { dynamics } from './dynamics.ts';
import { eq } from './eq.ts';
import { defaultParams } from './kit.ts';
import { modulation } from './modulation.ts';
import { pitch } from './pitch.ts';
import { reverb } from './reverb.ts';
import { utility } from './utility.ts';
import { noiseRemoval, vocalHarmonizer, vocalTune, vocoder } from './vocal.ts';
import { voiceCleaner } from './cleaner.ts';
import { flanger } from './flanger.ts';
import { shimmerReverb } from './shimmer.ts';
import { oneKnobs } from './one-knob.ts';

export { defaultParams, resolveParams } from './kit.ts';

/** Every effect, in the order a picker shows them. */
export const effects: EffectDef[] = [
  ...dynamics, noiseRemoval, voiceCleaner, ...eq, ...reverb, shimmerReverb, ...delay, ...modulation, flanger, ...drives, ...amps, ...pitch, vocalTune, vocalHarmonizer, vocoder, ...creative, ...oneKnobs, ...utility,
];

const byId = new Map(effects.map((def) => [def.id, def]));
const bySlug = new Map(effects.flatMap((def) => def.bandlab.map((slug) => [slug, def] as const)));

export const effectById = (id: string): EffectDef | undefined => byId.get(id);

/** Our effect for a BandLab one, with the starting values that slug implies. */
export function effectForBandlab(slug: string): { def: EffectDef; defaults: Record<string, ParamValue> } | undefined {
  const def = bySlug.get(slug);
  return def && { def, defaults: { ...defaultParams(def), ...def.bandlabDefaults?.[slug] } };
}

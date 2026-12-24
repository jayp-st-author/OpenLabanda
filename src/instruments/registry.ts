/** Every instrument in the app, and how to find one. */
import type { ParamValue } from '../model/types.ts';
import type { ParamDef } from '../effects/types.ts';
import type { InstrumentDef } from './types.ts';
import { knobs, presets, type Preset } from './presets.ts';
import { createSynth } from './synth.ts';
import { kits } from './kits.ts';
import { sampler } from './sampler.ts';
import { rules, typeRules } from './match.ts';

function melodic(preset: Preset): InstrumentDef {
  const params: ParamDef[] = preset.macros.split(' ').map((key) => (
    { ...knobs[key]!, default: preset[key as 'attack'] ?? 0 }
  ));
  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    params,
    create: (ctx, values) => createSynth(ctx, { preset, defs: params, params: values }),
  };
}

export const instruments: InstrumentDef[] = [...presets.map(melodic), ...kits, sampler];

const byId = new Map(instruments.map((i) => [i.id, i]));

export function instrumentById(id: string): InstrumentDef | undefined {
  return byId.get(id);
}

/** What to play when a project names an instrument we don't have. */
export function fallbackInstrument(kind: 'instrument' | 'drums' | 'audio'): InstrumentDef {
  return byId.get(kind === 'drums' ? 'studio-kit' : 'grand-piano')!;
}

export function defaultInstrumentParams(def: InstrumentDef): Record<string, ParamValue> {
  return Object.fromEntries(def.params.map((p) => [p.key, p.default]));
}

/**
 * Our closest sound to another app's, by the words in its name and then by its track type.
 * `confident` means the name itself said what the instrument is.
 */
export function matchImported(name: string, trackType: string): { id: string; confident: boolean } {
  const words = (s: string) => ` ${s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const text = words(name);
  const type = words(trackType);
  const drums = / (drums?|drum machine|kits?|creators kit|beats?|percussion) /;
  const melodicDrum = / (steel|tongue) (drum|pan)s? /.test(text);
  if (!melodicDrum && (drums.test(text) || drums.test(type))) {
    const hit = rules.kits.find(([re]) => re.test(text));
    return { id: hit?.[1] ?? 'studio-kit', confident: !!hit && hit[2] !== 'vague' };
  }
  const hit = rules.melodic.find(([re]) => re.test(text));
  if (hit) return { id: hit[1], confident: hit[2] !== 'vague' };
  return { id: typeRules.find(([re]) => re.test(type))?.[1] ?? fallbackInstrument('instrument').id, confident: false };
}

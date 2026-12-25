/** Every instrument in the app, and how to find one. */
import type { ParamValue } from '../model/types.ts';
import type { InstrumentCategory, InstrumentDef } from './types.ts';
import { defsOf, presets, type Preset } from './presets.ts';
import { morePresets, oldWords } from './more-presets.ts';
import { createSynth } from './synth.ts';
import { kits } from './kits.ts';
import { sampler } from './sampler.ts';
import { more, rules, typeRules } from './match.ts';

function melodic(preset: Preset): InstrumentDef {
  const { own, usual, defs } = defsOf(preset);
  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    words: preset.words ?? oldWords[preset.id],
    params: defs,
    create: (ctx, values, { bpm }) => createSynth(ctx, { preset: { ...usual, ...preset, bpm }, own, defs, params: values }),
  };
}

export const instruments: InstrumentDef[] = [...presets.map(melodic), ...morePresets.map(melodic), ...kits, sampler];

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

const wordsOf = (s: string) => ` ${s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
/** The later sounds by their whole names. No rule below has to know those. */
const byName = new Map([...morePresets, ...kits].map((i) => [wordsOf(i.name), i.id]));
/** Families that stand for each other when we guess. */
const kin: Partial<Record<InstrumentCategory, string>> = { brass: 'wind', world: 'guitar' };

/**
 * Our closest sound to another app's, by the words in its name and then by its track type.
 * `confident` means the name itself said what the instrument is.
 */
export function matchImported(name: string, trackType: string): { id: string; confident: boolean } {
  const text = wordsOf(name);
  const type = wordsOf(trackType);
  const drums = / (drums?|drum machine|kits?|creators kit|beats?|percussion) /;
  const melodicDrum = / (steel|tongue) (drum|pan)s? /.test(text);
  const same = byName.get(text);
  if (same && !(drums.test(type) && byId.get(same)!.category !== 'drums')) return { id: same, confident: true };
  if (!melodicDrum && (drums.test(text) || drums.test(type))) {
    const hit = rules.kits.find(([re]) => re.test(text));
    const later = !hit && more.kits.find(([re]) => re.test(text));
    if (later) return { id: later[1], confident: true };
    return { id: hit?.[1] ?? 'studio-kit', confident: !!hit && hit[2] !== 'vague' };
  }
  const hit = rules.melodic.find(([re]) => re.test(text));
  if (hit && hit[2] !== 'vague') return { id: hit[1], confident: true };
  const guess = hit?.[1] ?? typeRules.find(([re]) => re.test(type))?.[1];
  const guessed = guess && byId.get(guess)!.category;
  const later = more.melodic.find(([re, , family]) => re.test(text) && (!guessed || (kin[guessed] ?? guessed) === family));
  if (later) return { id: later[1], confident: true };
  return { id: guess ?? fallbackInstrument('instrument').id, confident: false };
}

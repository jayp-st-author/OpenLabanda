/** Edits to the effect chain of a track or bus, chains as plain data for copying and presets, and points on a setting's lane. */
import type { AutomationPoint, Bus, Effect, Id, ParamValue, Project, Track } from '../../model/types.ts';
import { editTrack, newId, newTrack, setAutomation } from '../../model/ops.ts';
import { effectById, resolveParams } from '../../effects/registry.ts';
import type { EffectDef, ParamDef } from '../../effects/types.ts';

/** A bus dressed as a track, so everything that shows or edits a chain works on both. Only its id, name and effects mean anything. */
export const busAsTrack = (b: Bus): Track => ({ ...newTrack('audio', b.name), id: b.id, effects: b.effects });

/** Run an edit of a track's chain on the track or bus with this id. */
export function editChain(p: Project, id: Id, run: (p: Project) => Project): Project {
  const bus = p.buses.find((b) => b.id === id);
  if (!bus) return run(p);
  const { effects } = run({ ...p, tracks: [busAsTrack(bus)] }).tracks[0]!;
  return effects === bus.effects ? p : { ...p, buses: p.buses.map((b) => (b === bus ? { ...b, effects } : b)) };
}

export interface ChainItem { type: string; params: Record<string, ParamValue>; bypass?: boolean }
export interface Chain { effects: ChainItem[]; fxMix: number }

/** The setting by which AutoMix knows its own effects; see src/ui/automix/apply.ts. */
export const AUTOMIX = 'automix';
export const toChain = (t: Track): Chain => ({
  // On another track it would be an effect like any other, and not say what this one was like.
  fxMix: t.fxMix, effects: t.effects.map(({ type, params: { [AUTOMIX]: _, ...params }, bypass }) => ({ type, params, bypass })),
});

/** Settings a chain leaves out get their usual values, so a saved chain keeps its sound if defaults change later. */
export function toEffect({ type, params, bypass = false }: ChainItem): Effect {
  const def = effectById(type);
  return { id: newId(), type, bypass, params: def ? { ...params, ...resolveParams(def, params) } : { ...params } };
}

const withoutLanes = (automation: Track['automation'], keep: (effectId: Id) => boolean): Track['automation'] => (
  Object.fromEntries(Object.entries(automation).filter(([key]) => !key.startsWith('fx:') || keep(key.split(':')[1]!)))
);

/** Use a chain instead of the track's own. */
export const replaceChain = (p: Project, trackId: Id, chain: Chain): Project => editTrack(p, trackId, (t) => (
  { ...t, effects: chain.effects.map(toEffect), fxMix: chain.fxMix, automation: withoutLanes(t.automation, () => false) }
));

/** Add a chain after the effects already there. */
export const appendChain = (p: Project, trackId: Id, chain: Chain): Project => (
  editTrack(p, trackId, (t) => ({ ...t, effects: [...t.effects, ...chain.effects.map(toEffect)] }))
);

/** A copy right after the original, with its automation. */
export function duplicateEffect(p: Project, trackId: Id, effectId: Id): Project {
  return editTrack(p, trackId, (t) => {
    const i = t.effects.findIndex((e) => e.id === effectId);
    if (i < 0) return t;
    const copy = { ...t.effects[i]!, id: newId() };
    const lanes = Object.entries(t.automation).filter(([k]) => k.startsWith(`fx:${effectId}:`))
      .map(([k, points]) => [k.replace(effectId, copy.id), points] as const);
    return { ...t, effects: t.effects.toSpliced(i + 1, 0, copy), automation: { ...t.automation, ...Object.fromEntries(lanes) } };
  });
}

/** Set a lane's value at one time, replacing a point that is already there. */
export function putPoint(p: Project, trackId: Id, key: string, time: number, value: number): Project {
  const points = p.tracks.find((t) => t.id === trackId)?.automation[key] ?? [];
  const others = points.filter((pt: AutomationPoint) => Math.abs(pt.time - time) > 0.005);
  return setAutomation(p, trackId, key, [...others, { time, value }]);
}

/** Settings that do nothing now, such as the time in seconds while an echo follows the beat. */
export function idleParams(def: EffectDef, params: Record<string, ParamValue>): Set<string> {
  const keys = new Set(def.params.map((x) => x.key));
  const idle = new Set<string>();
  for (const x of def.params) {
    if (x.type !== 'choice' || !x.options.every((o) => keys.has(o.value))) continue;
    for (const o of x.options) if (o.value !== params[x.key]) idle.add(o.value);
  }
  if (def.id === 'auto-wah') {
    for (const key of params.control === 'pedal' ? ['filter', 'sensitivity', 'release', 'polarity', 'depth', 'speed'] : ['pedal']) idle.add(key);
  }
  return idle;
}

/** How a setting reads: "1.2 kHz", "250 ms", "4:1", "30 %". */
export function formatValue(def: Extract<ParamDef, { type: 'number' }>): (v: number) => string {
  const { unit, min, max } = def;
  const round = (v: number, digits: number) => String(Number(v.toFixed(digits)));
  const plain = (v: number) => round(v, Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2);
  if (unit === 'Hz') return (v) => (v >= 1000 ? `${round(v / 1000, v >= 10000 ? 1 : 2)} kHz` : `${plain(v)} Hz`);
  if (unit === 's') return (v) => (v < 1 ? `${round(v * 1000, v < 0.01 ? 1 : 0)} ms` : `${round(v, 2)} s`);
  if (unit === 'dB') return (v) => `${round(v, 1)} dB`;
  if (unit === ':1') return (v) => `${round(v, 1)}:1`;
  if (!unit && min === 0 && max === 1) return (v) => `${Math.round(v * 100)} %`;
  return (v) => `${plain(v)}${unit ? ` ${unit}` : ''}`;
}

/** What to call an effect, also one we don't have. */
export function effectName(type: string): string {
  const known = effectById(type)?.name;
  if (known) return known;
  const words = type.replace(/^bandlab:/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Unknown effect';
}

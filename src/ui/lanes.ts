/** What each automation lane is called, what it ranges over, and how its values read. */
import type { Project, Track } from '../model/types.ts';
import { lane } from '../model/types.ts';
import { effectById } from '../effects/registry.ts';
import type { ParamDef } from '../effects/types.ts';
import { formatDb, formatPan, formatPercent } from './format.ts';
import type { Range } from './range.ts';

export interface LaneInfo extends Range {
  key: string;
  label: string;
  /** Value where the lane has no points. */
  value: number;
  format(v: number): string;
}

const formatParam = (def: Extract<ParamDef, { type: 'number' }>) => (v: number): string => {
  const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
  return `${Number(v.toFixed(digits))}${def.unit && def.unit !== ':1' ? ` ${def.unit}` : def.unit}`;
};

/** Every lane a track can have: fader, pan, effect mix, sends, then each number an effect has. */
export function lanesOf(p: Project, t: Track): LaneInfo[] {
  const lanes: LaneInfo[] = [
    { key: lane.volume, label: 'Volume', min: 0, max: 2, curve: 'gain', value: t.volume, format: formatDb },
    { key: lane.pan, label: 'Pan', min: -1, max: 1, value: t.pan, format: formatPan },
  ];
  if (t.effects.length) lanes.push({ key: lane.fxMix, label: 'Effects mix', min: 0, max: 1, value: t.fxMix, format: formatPercent });
  for (const bus of p.buses) {
    const level = t.sends.find((s) => s.busId === bus.id)?.level ?? 0;
    lanes.push({ key: lane.send(bus.id), label: `Send to ${bus.name}`, min: 0, max: 2, curve: 'gain', value: level, format: formatDb });
  }
  for (const effect of t.effects) {
    const def = effectById(effect.type);
    for (const param of def?.params ?? []) {
      if (param.type !== 'number') continue;
      const value = effect.params[param.key];
      lanes.push({
        key: lane.effect(effect.id, param.key), label: `${def!.name}: ${param.label}`, min: param.min, max: param.max,
        curve: param.curve, value: typeof value === 'number' ? value : param.default, format: formatParam(param),
      });
    }
  }
  return lanes;
}

/** The lane a track shows now. Falls back to volume when the chosen one is gone. */
export function shownLane(p: Project, t: Track, chosen: Record<string, string>): LaneInfo {
  const lanes = lanesOf(p, t);
  return lanes.find((l) => l.key === chosen[t.id]) ?? lanes[0]!;
}

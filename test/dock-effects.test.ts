import { describe, expect, test } from 'vitest';
import { newProject, newTrack } from '../src/model/ops.ts';
import { lane } from '../src/model/types.ts';
import { effectById, effects } from '../src/effects/registry.ts';
import { appendChain, duplicateEffect, effectName, formatValue, idleParams, putPoint, replaceChain, toChain, toEffect } from '../src/ui/dock/chain.ts';
import { PRESET_GROUPS, presets } from '../src/ui/dock/presets.ts';
import { freeName, parsePresets, writePresets } from '../src/ui/dock/userPresets.ts';

describe('presets', () => {
  test('there are enough, in every group, with their own names', () => {
    expect(presets.length).toBeGreaterThanOrEqual(130);
    expect(new Set(presets.map((p) => p.name)).size).toBe(presets.length);
    for (const group of PRESET_GROUPS) expect(presets.filter((p) => p.group === group).length).toBeGreaterThanOrEqual({ Vocals: 60, Guitar: 25, Bass: 15, Creative: 7 }[group as string] ?? 10);
    for (const p of presets) expect(p.part, p.name).toBeTruthy();
  });

  test.each(presets.map((p) => [p.name, p] as const))('%s uses real effects and settings', (_, preset) => {
    expect(preset.effects.length).toBeGreaterThan(0);
    for (const { type, params } of preset.effects) {
      const def = effectById(type);
      expect(def, type).toBeDefined();
      for (const [key, value] of Object.entries(params)) {
        const param = def!.params.find((x) => x.key === key);
        expect(param, `${type}.${key}`).toBeDefined();
        if (param!.type === 'number') {
          expect(value, `${type}.${key}`).toBeGreaterThanOrEqual(param!.min);
          expect(value, `${type}.${key}`).toBeLessThanOrEqual(param!.max);
        } else if (param!.type === 'choice') expect(param!.options.map((o) => o.value), `${type}.${key}`).toContain(value);
        else expect(typeof value).toBe('boolean');
        expect(idleParams(def!, toEffect({ type, params }).params).has(key), `${type}.${key} does nothing`).toBe(false);
      }
    }
  });
});

describe('own presets', () => {
  test('survive a round trip', () => {
    const mine = [{ name: 'Mine', fxMix: 0.5, effects: [{ type: 'gain', params: { gain: 3, a: 'b', c: true }, bypass: true }] }];
    expect(parsePresets(writePresets(mine))).toEqual(mine);
  });
  test('bad files are refused, bad parts are left out', () => {
    expect(() => parsePresets('nope')).toThrow('no OpenLabanda.Studio presets');
    expect(() => parsePresets('{"presets":[]}')).toThrow();
    const odd = { format: 'openlab-presets', presets: [{ name: ' ' }, 3, { name: 'Ok', fxMix: 9, effects: [null, { type: 'gain', params: { gain: {}, x: 1 } }] }] };
    expect(parsePresets(JSON.stringify(odd))).toEqual([{ name: 'Ok', fxMix: 1, effects: [{ type: 'gain', params: { x: 1 }, bypass: false }] }]);
  });
  test('names stay unique', () => expect(freeName('A', [{ name: 'A' }, { name: 'A 2' }])).toBe('A 3'));
});

describe('chain edits', () => {
  const e = toEffect({ type: 'gain', params: { gain: 6 } });
  const track = { ...newTrack('audio', 'A'), effects: [e], automation: { volume: [{ time: 0, value: 1 }], [lane.effect(e.id, 'gain')]: [{ time: 1, value: 0 }] } };
  const p = { ...newProject(), tracks: [track] };

  test('a duplicate gets its own id and automation', () => {
    const t = duplicateEffect(p, track.id, e.id).tracks[0]!;
    expect(t.effects).toHaveLength(2);
    expect(t.effects[1]!.id).not.toBe(e.id);
    expect(t.automation[lane.effect(t.effects[1]!.id, 'gain')]).toEqual([{ time: 1, value: 0 }]);
  });
  test('replacing drops the old effects and their lanes only', () => {
    const t = replaceChain(p, track.id, { fxMix: 0.4, effects: [{ type: 'chorus', params: {} }] }).tracks[0]!;
    expect(Object.keys(t.automation)).toEqual(['volume']);
    expect(t).toMatchObject({ fxMix: 0.4, effects: [{ type: 'chorus', params: { rate: 0.4 } }] });
    expect(appendChain(p, track.id, toChain(t)).tracks[0]!.effects.map((x) => x.type)).toEqual(['gain', 'chorus']);
  });
  test('unknown effects keep their settings', () => {
    expect(toEffect({ type: 'bandlab:superFuzz9', params: { a: 1 } }).params).toEqual({ a: 1 });
    expect(effectName('bandlab:superFuzz9')).toBe('Super Fuzz 9');
  });
  test('one point per moment', () => {
    const key = lane.effect(e.id, 'gain');
    const t = putPoint(putPoint(p, track.id, key, 2, 5), track.id, key, 2.001, 7).tracks[0]!;
    expect(t.automation[key]).toEqual([{ time: 1, value: 0 }, { time: 2.001, value: 7 }]);
  });
});

test('every number reads well and idle settings are found', () => {
  for (const def of effects) {
    for (const x of def.params) if (x.type === 'number') for (const v of [x.min, x.default, x.max]) expect(formatValue(x)(v), `${def.id}.${x.key}`).toMatch(/^-?\d/);
  }
  const echo = effectById('echo')!;
  const cutoff = echo.params.find((x) => x.key === 'cutoff')!;
  expect(cutoff.type === 'number' && formatValue(cutoff)(1250)).toBe('1.25 kHz');
  expect([...idleParams(echo, { delayUnitSelection: 'syncDelay' })]).toEqual(['delayTime']);
});

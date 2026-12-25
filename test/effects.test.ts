import { describe, expect, test } from 'vitest';
import { defaultParams } from '../src/effects/kit.ts';
import { effectForBandlab, effects, resolveParams } from '../src/effects/registry.ts';
import type { ParamValue } from '../src/model/types.ts';
import { changesPitch, onBeats } from '../src/model/ops.ts';
import { def, sweep } from './effects-helpers.ts';

const SLUGS = `antiSqueal autoFilter autoPan autoWah backCompr beatSyncDelay2 bigMuffPi bitBandit bossBD2 bossCE5 bossGE7 bossMT2 bossVB2 cabinet chorus
compander compr1176 compressor ddelay ddelayPlus ddelayPlus2 deEsser delay dimensionD ehSmallStone enhancer threeBandEq exciter expGate filter fuzzFace gain gain2
gater2 genericAmp guitarAmp guitarCab la2aCompr lofi masteringLimiter cleanLimiter modernRap multibandComp2 multiShifter mxrDistortion mxrPhase90 octaver overdrive phaser
pingpongDelay pitchShifter proCoRat pumper pumper2 reverbHybrid reverser rossCompr shaper simpleStudioReverb springReverb2 stereoSpreader tapeSimulator threeBandEq2
tremolo tubeScreamer tubeScreamer2 univerb oneKnobRoom vocalDoubler vocalVerb2 visualEq`.split(/\s+/);

describe('registry', () => {
  test('every BandLab effect resolves, once, with valid defaults', () => {
    for (const slug of SLUGS) {
      const hit = effectForBandlab(slug);
      expect(hit, slug).toBeDefined();
      expect(resolveParams(hit!.def, hit!.defaults)).toEqual(hit!.defaults);
    }
    const all = effects.flatMap((e) => e.bandlab);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...SLUGS].sort());
    expect(new Set(effects.map((e) => e.id)).size).toBe(effects.length);
    for (const e of effects) expect(new Set(e.params.map((p) => p.key)).size, e.id).toBe(e.params.length);
    expect(effectForBandlab('nope')).toBeUndefined();
  });

  test('no brand names where people can read them', () => {
    const text = effects.map((e) => [e.id, e.name, e.about, ...e.params.flatMap((p) => [p.label, ...(p.type === 'choice' ? p.options.map((o) => o.label) : [])])].join(' ')).join(' ');
    expect(text).not.toMatch(/boss|mxr|bandlab|shure|celestion|mesa|boogie|ampeg|1176|la-?2a|muff|tube ?screamer|small ?stone|ross|rat\b|fender|marshall|leslie|dimension/i);
  });

  test('parameters are cleaned up', () => {
    const p = resolveParams(def('echo'), { delayTime: 99, feedback: 'oops', delayUnitSelection: 'whatever', syncDelay: 'dottedEighthNote', extra: 1 });
    expect(p).toMatchObject({ delayTime: 5, feedback: 0.4, delayUnitSelection: 'delayTime', syncDelay: 'eighthNoteDotted' });
    expect(p).not.toHaveProperty('extra');
    expect(resolveParams(def('echo'), { syncDelay: 'QUARTERNOTETRIPLET' }).syncDelay).toBe('quarterNoteTriplet');
    expect(resolveParams(def('echo'), { syncDelay: 'thirtysecondNote' }).syncDelay).toBe('thirtysecondNote');
    expect(resolveParams(def('peak-compressor'), { ratio: 8 }).ratio).toBe('8');
  });
});

sweep(0);

test('knows which effects follow the tempo, whatever settings a song has for them', () => {
  for (const def of effects) {
    const notes = def.params.filter((x) => x.type === 'choice' && x.options.some((o) => o.value === 'quarterNote')).map((x) => x.key);
    const choices = def.params.filter((x) => x.key.endsWith('UnitSelection'));
    const on = (params: Record<string, ParamValue>) => onBeats({ id: 'e', type: def.id, bypass: false, params });
    const all = defaultParams(def);
    // Which setting counts is always said in the same way. Without any, a new one of these would need a name in ON_BEATS.
    const expected = (params: Record<string, ParamValue>) => (choices.length ? choices.some((c) => notes.includes(String(params[c.key]))) : notes.length > 0);
    expect([def.id, on(all), on({})]).toEqual([def.id, expected(all), expected(all)]);
    for (const c of choices) if (c.type === 'choice') for (const o of c.options) expect([def.id, o.value, on({ ...all, [c.key]: o.value })]).toEqual([def.id, o.value, expected({ ...all, [c.key]: o.value })]);
  }
});

test('knows which effects change the pitch', () => {
  expect(effects.filter((e) => changesPitch({ id: 'e', type: e.id, bypass: false, params: {} })).map((e) => e.id)).toEqual(effects.filter((e) => e.category === 'pitch').map((e) => e.id));
});

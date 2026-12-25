/**
 * Notices when an effect sounds different than before. That matters because an imported song keeps the finished mix
 * as what our own mixer leaves over from it (see src/engine/rest.ts), which only fits the effects it was measured with.
 * The table holds the loudness of one noise burst in four bands, in dB.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { buildChain } from '../src/effects/chain.ts';
import { defaultParams, effectById, effects } from '../src/effects/registry.ts';
import { random } from '../src/effects/kit.ts';
import { fft, twiddles } from '../src/engine/fft.ts';
import { presets } from '../src/ui/dock/presets.ts';
import type { Effect, ParamValue } from '../src/model/types.ts';
import { SR, db, render, samples } from './effects-helpers.ts';

const RENEW = 'npx vitest run test/effects-sound.test.ts --mode renew';
const TABLE = new URL('./fixtures/effects-sound.json', import.meta.url);
const BANDS = [[40, 250], [250, 1000], [1000, 4000], [4000, 16000]] as const;
/** Quieter than this is the same as nothing. */
const FLOOR = -80;

const one = (type: string, params: Record<string, ParamValue> = {}): Effect[] => [{ id: 'fx', type, bypass: false, params: { ...defaultParams(effectById(type)!), ...params } }];
const options = (type: string, key: string) => {
  const p = effectById(type)!.params.find((x) => x.key === key)!;
  return p.type === 'choice' ? p.options.map((o): [string, Effect[]] => [`${type}, ${o.label}`, one(type, { [key]: o.value })]) : [];
};
/** Everything at its defaults, the choices that were measured one by one, and our own chains built on them. */
const cases: [name: string, chain: Effect[]][] = [
  ...effects.map((e): [string, Effect[]] => [e.id, one(e.id)]),
  ...options('hybrid-reverb', 'irType'), ...options('spatial-chorus', 'preset'), ...options('amp-head', 'staticModel'),
  ...presets.filter((p) => p.group === 'Vocals').map((p): [string, Effect[]] => [`preset ${p.name}`, p.effects.map((e, i) => ({ id: `${i}`, bypass: false, ...e }))]),
];

/** Loudness in each band. Summing a spectrum of the whole sound takes no filters that could change too. */
function bands(out: Float32Array[]): number[] {
  const size = 2 ** Math.ceil(Math.log2(out[0]!.length)), t = twiddles(size), re = new Float64Array(size), im = new Float64Array(size);
  re.set(out[0]!); im.set(out[1]!);
  fft(re, im, t.cos, t.sin);
  return BANDS.map(([from, to]) => {
    let sum = 0;
    // Left as the real and right as the imaginary part: both halves of the spectrum together hold both sides.
    for (let k = Math.ceil(from * size / SR); k < to * size / SR; k++) sum += re[k]! ** 2 + im[k]! ** 2 + re[size - k]! ** 2 + im[size - k]! ** 2;
    return Math.round(Math.max(FLOOR, db(Math.sqrt(sum / size / SR) + 1e-9)) * 100) / 100;
  });
}

test('every effect sounds like it did', async () => {
  const noise = random(5);
  const burst = samples(1, (time) => (time < 0.4 ? 0.25 * noise() : 0));
  const now: Record<string, number[]> = {};
  // Several share a context, because starting one takes longer than rendering.
  for (let i = 0; i < cases.length; i += 12) {
    const some = cases.slice(i, i + 12);
    const outs = await render([burst], ...some.map(([, chain]) => (ctx: BaseAudioContext) => buildChain(ctx, chain, 1, { bpm: 120 })));
    for (const [k, out] of outs.entries()) now[some[k]![0]] = bands(out);
  }
  if (import.meta.env.MODE === 'renew') {
    writeFileSync(TABLE, `{\n${Object.entries(now).map(([name, v]) => `  ${JSON.stringify(name)}: [${v.join(', ')}]`).join(',\n')}\n}\n`);
    return;
  }
  const was = (existsSync(TABLE) ? JSON.parse(readFileSync(TABLE, 'utf8')) : {}) as Record<string, number[]>;
  const say = (v?: number[]) => v?.join(' / ') ?? 'nothing';
  const wrong = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((name) => (
    !was[name] || !now[name] || was[name].some((v, i) => Math.abs(v - now[name]![i]!) > 0.1)
  ));
  expect(wrong.map((name) => `${name} sounds different than before (${say(was[name])} dB, now ${say(now[name])}). `
    + `If that is on purpose, raise MIXER in src/engine/rest.ts and renew the table with ${RENEW}`), 'effects that changed').toEqual([]);
}, 60_000);

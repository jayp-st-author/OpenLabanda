/** Plays presets with the kind of sound they are for, at a normal level, and measures what comes out. */
import { expect, test } from 'vitest';
import { buildChain } from '../src/effects/chain.ts';
import { random } from '../src/effects/kit.ts';
import { effectById, resolveParams } from '../src/effects/registry.ts';
import { compareMixes } from '../src/engine/compare.ts';
import { fft, twiddles } from '../src/engine/fft.ts';
import { type Preset, type PresetGroup, presets } from '../src/ui/dock/presets.ts';
import { SR, render, samples } from './effects-helpers.ts';
import { hz, peak, spoken } from './tuning-kit.ts';

type Sound = Float32Array<ArrayBuffer>;
const SECONDS = 2;
const scaled = (x: Sound, top: number): Sound => { const p = peak(x); return x.map((v) => v * top / p); };
/** Notes that begin one after another, each with its own overtones that die away. */
const played = (notes: number[], every: number, ring: number, overtone: (k: number) => number): Sound => samples(SECONDS, (t) => notes.reduce((sum, midi, i) => {
  const since = t - i * every;
  if (since < 0) return sum;
  let v = 0;
  for (let k = 1; k <= 12 && k * hz(midi) < 9000; k++) v += overtone(k) * Math.sin(2 * Math.PI * k * hz(midi) * since) * Math.exp(-since * (1 + k * 0.4) / ring);
  return sum + v * Math.min(1, since * 400);
}, 0));
const kit = (): Sound => {
  const hiss = random(8);
  return samples(SECONDS, (t) => {
    const beat = t % 1, hat = t % 0.25, snare = beat - 0.5, n = hiss();
    return 0.9 * Math.sin(2 * Math.PI * (50 * beat + 6 * (1 - Math.exp(-beat * 30)))) * Math.exp(-beat * 9)
      + (snare >= 0 ? (0.45 * n + 0.4 * Math.sin(2 * Math.PI * 190 * snare)) * Math.exp(-snare * 16) : 0) + 0.18 * n * Math.exp(-hat * 60);
  });
};
const guitar = () => played([52, 59, 64, 67, 71, 64, 57, 60], 0.25, 0.9, (k) => 1 / k);
const bass = () => played([33, 33, 40, 36, 38], 0.4, 0.8, (k) => 1 / k ** 1.3);
const keys = () => played([48, 64, 67, 72, 53, 69, 72, 76], 0.24, 1.1, (k) => 1 / k ** 1.8);
const SOUNDS: Record<PresetGroup, () => Sound> = {
  Vocals: spoken, Guitar: () => scaled(guitar(), 0.4), Bass: () => scaled(bass(), 0.4), Drums: () => scaled(kit(), 0.5), Keys: () => scaled(keys(), 0.4),
  Mix: () => { const parts = [kit(), guitar(), bass(), keys()].map((x) => scaled(x, 0.3)); return scaled(parts[0]!.map((_, i) => parts.reduce((s, p) => s + p[i]!, 0)), 0.5); },
  Creative: () => scaled(keys(), 0.4),
};
const audio = (channels: Float32Array[]) => {
  const b = new AudioBuffer({ numberOfChannels: channels.length, sampleRate: SR, length: channels[0]!.length });
  channels.forEach((ch, i) => b.getChannelData(i).set(ch));
  return b;
};

/** How loud 20 bands are in each of 8 stretches of time, in dB against the loudest: what tells one sound from another. */
function looks(out: Float32Array[]): number[] {
  const size = 8192, t = twiddles(size), all: number[] = [];
  for (let at = 0; at + size < out[0]!.length; at += Math.floor(out[0]!.length / 8)) {
    const re = Float64Array.from({ length: size }, (_, i) => out[0]![at + i]! * Math.sin(Math.PI * i / size)), im = Float64Array.from({ length: size }, (_, i) => out[1]![at + i]! * Math.sin(Math.PI * i / size));
    fft(re, im, t.cos, t.sin);
    for (let b = 0; b < 20; b++) {
      let sum = 1e-9;
      for (let k = Math.ceil(50 * 1.34 ** b * size / SR); k < 50 * 1.34 ** (b + 1) * size / SR; k++) sum += re[k]! ** 2 + im[k]! ** 2 + re[size - k]! ** 2 + im[size - k]! ** 2;
      all.push(10 * Math.log10(sum));
    }
  }
  const top = Math.max(...all);
  return all.map((v) => Math.max(-50, v - top));
}
const apart = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]!) ** 2, 0) / a.length);

/** Checks every preset that `choose` picks. Several files share the work, so that they can run side by side. */
export function checkPresets(choose: (p: Preset) => boolean): void {
  const chosen = presets.filter(choose), seen = new Map<string, number[]>();
  const sets = [...new Set(chosen.map((p) => p.group))].flatMap((group) => {
    const list = chosen.filter((p) => p.group === group);
    // A few share a context, because starting one takes longer than rendering.
    return Array.from({ length: Math.ceil(list.length / 8) }, (_, i) => [`${group} ${i + 1}`, group, list.slice(i * 8, i * 8 + 8)] as const);
  });
  test.each(sets)('presets for %s do not clip, are as loud as the sound without them, and change it', async (_, group, some) => {
    const x = SOUNDS[group](), dry = audio([x]);
    const outs = await render([x], ...some.map((p) => (ctx: BaseAudioContext) => buildChain(ctx, p.effects.map((e, i) => ({ id: String(i), bypass: false, ...e })), p.fxMix, { bpm: 120 })));
    const plain = looks([x, x]);
    for (const [i, out] of outs.entries()) {
      for (const { type, params } of some[i]!.effects) expect(resolveParams(effectById(type)!, params)).toMatchObject(params);
      const { name } = some[i]!, top = Math.max(...out.map(peak)), { loudnessDifferenceDb } = await compareMixes(audio(out), dry);
      // Shows how to set the gain at the end of a new one.
      if (process.env.PRESETS) console.log(`@@${name}|${loudnessDifferenceDb.toFixed(2)}|${top.toFixed(2)}|${apart(plain, looks(out)).toFixed(1)}`);
      expect.soft(top, `peak of ${name}`).toBeLessThan(1);
      expect.soft(Math.abs(loudnessDifferenceDb), `loudness of ${name}`).toBeLessThan(group === 'Vocals' ? 2 : 4);
      seen.set(name, looks(out));
      if (name !== 'Last Check Limiter') expect.soft(apart(plain, seen.get(name)!), `${name} against the dry sound`).toBeGreaterThan(0.7);
    }
  }, 60_000);
  test('no two of them sound alike', () => {
    for (const a of chosen) for (const b of chosen) {
      // What a whole mix needs is subtle.
      if (a.name < b.name && a.group === b.group) expect.soft(apart(seen.get(a.name)!, seen.get(b.name)!), `${a.name} and ${b.name}`).toBeGreaterThan(a.group === 'Mix' ? 0.75 : 1);
    }
  });
}

import { describe, expect, test } from 'vitest';
import { effectById } from '../src/effects/registry.ts';
import { SR, bin, db, fx, rand, render, samples, sine } from './effects-helpers.ts';

const power = (x: Float32Array, from = 0, to = x.length) => x.slice(from, to).reduce((sum, v) => sum + v * v, 0) / (to - from);
const peakAt = (x: Float32Array, from: number, to: number, low = 150, high = 8000) => {
  let best = low, top = 0;
  for (let hz = low; hz <= high; hz += 10) {
    const level = bin(x, hz, Math.round(from * SR), Math.round(to * SR));
    if (level > top) { top = level; best = hz; }
  }
  return best;
};

describe('new modulation and reverb', () => {
  test('flanger comb notches move with its sweep', async () => {
    const [[out]] = await render([samples(1, (t) => (t < 0.9 ? 0.2 * rand() : 0))],
      fx('flanger', { rate: 1.3, depth: 0.9, manual: 0.006, feedback: 0.35, mix: 0.5 })) as [[Float32Array]];
    const notch = (from: number) => {
      let best = 500, low = Infinity;
      for (let hz = 500; hz < 7000; hz += 20) {
        const level = bin(out, hz, Math.round(from * SR), Math.round((from + 0.08) * SR));
        if (level < low) { low = level; best = hz; }
      }
      return best;
    };
    expect(Math.abs(notch(0.15) - notch(0.4))).toBeGreaterThan(100);
  });

  test('auto wah sways from its top, an octave from end to end at most', async () => {
    const [[out]] = await render([samples(1, () => 0.05 * rand())],
      fx('auto-wah', { control: 'envelope', mode: 'bpf', sensitivity: 0, depth: 100, speed: 1 })) as [[Float32Array]];
    const octaves = Math.log2(peakAt(out, 0.02, 0.1) / peakAt(out, 0.46, 0.54));
    expect(octaves).toBeGreaterThan(0.6);
    expect(octaves).toBeLessThan(1.4);
  });

  test('pedal wah follows its knob and scheduled automation', async () => {
    const noise = [samples(1, () => 0.12 * rand())];
    const [low, high, moved] = await render(noise,
      fx('auto-wah', { control: 'pedal', mode: 'bpf', pedal: 0.1 }),
      fx('auto-wah', { control: 'pedal', mode: 'bpf', pedal: 0.9 }),
      (ctx) => {
        const node = fx('auto-wah', { control: 'pedal', mode: 'bpf', pedal: 0.1 })(ctx);
        node.set('pedal', 0.9, 0.5);
        return node;
      });
    const first = peakAt(low![0]!, 0.1, 0.4);
    const last = peakAt(high![0]!, 0.1, 0.4);
    expect(last / first).toBeGreaterThan(5);
    expect(peakAt(moved![0]!, 0.15, 0.4)).toBeLessThan(first * 1.5);
    expect(peakAt(moved![0]!, 0.7, 0.95)).toBeGreaterThan(last / 1.5);
  });

  test('shimmer lifts the tail an octave and dies away at full settings', async () => {
    const input = sine(440, -12, 8).map((v, i) => (i < SR * 0.15 ? v : 0));
    const [[out]] = await render([input], fx('shimmer-reverb', { size: 1, shimmer: 1, tone: 1, mix: 1 })) as [[Float32Array]];
    const from = Math.round(0.5 * SR), to = Math.round(0.8 * SR);
    expect(bin(out, 880, from, to)).toBeGreaterThan(bin(out, 440, from, to) * 1.2);
    expect(power(out, Math.round(7.5 * SR))).toBeLessThan(power(out, from, to) * 0.001);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(out.reduce((top, v) => Math.max(top, Math.abs(v)), 0)).toBeLessThan(2);
  }, 20_000);
});

const ONE_KNOB = ['warmth', 'air', 'punch', 'echo', 'width', 'crush', 'glue'];

describe('one-knob effects', () => {
  test.each(ONE_KNOB)('%s is clean at zero and level-compensated', async (name) => {
    const id = `one-knob-${name}`;
    expect(effectById(id)?.params).toEqual([expect.objectContaining({ key: 'amount', label: 'Amount', min: 0, max: 1 })]);
    const input = [samples(1.2, () => 10 ** (-18 / 20) * rand()), samples(1.2, () => 10 ** (-18 / 20) * rand())];
    const outs = await render(input, ...[0, 0.5, 1].map((amount) => fx(id, { amount })));
    for (let c = 0; c < 2; c++) {
      expect(outs[0]![c]!.reduce((worst, v, i) => Math.max(worst, Math.abs(v - input[c]![i]!)), 0)).toBeLessThan(1e-6);
    }
    const before = power(input[0]!, SR / 5) + power(input[1]!, SR / 5);
    for (const [i, out] of outs.slice(1).entries()) {
      const after = power(out[0]!, SR / 5) + power(out[1]!, SR / 5);
      const change = db(Math.sqrt(after / before));
      expect(Math.abs(change), `${id}, amount ${(i + 1) / 2}: ${change.toFixed(3)} dB`).toBeLessThan(2);
    }
  });
});

describe('guitar and bass amps', () => {
  const MODELS = ['clean', 'tweed', 'edge', 'british', 'highGain', 'bassClean', 'bassTube', 'bassDriven'] as const;

  test('all eight amp characters sound distinct and speaker cabinets shape the highs', async () => {
    const input = [samples(0.6, (t) => 0.18 * (Math.sin(2 * Math.PI * 110 * t) + 0.6 * Math.sin(2 * Math.PI * 330 * t) + 0.3 * rand()))];
    const outs = await render(input, ...MODELS.map((model) => fx('amp-collection', { model, drive: 6, cabinet: 'auto' })));
    for (const [i, out] of outs.entries()) {
      const ch = out![0]!;
      expect(ch.every(Number.isFinite), MODELS[i]).toBe(true);
      expect(power(ch, Math.round(0.1 * SR)), MODELS[i]).toBeGreaterThan(1e-5);
    }
    const from = Math.round(0.15 * SR);
    for (let i = 0; i < MODELS.length; i++) {
      for (let j = i + 1; j < MODELS.length; j++) {
        const a = outs[i]![0]!, b = outs[j]![0]!;
        let diff = 0, ref = 0;
        for (let k = from; k < a.length; k++) { diff += (a[k]! - b[k]!) ** 2; ref += a[k]! * a[k]! + b[k]! * b[k]!; }
        expect(diff / ref, `${MODELS[i]} vs ${MODELS[j]}`).toBeGreaterThan(0.02);
      }
    }
    const [withCab, noCab] = await render(input,
      fx('amp-collection', { model: 'highGain', drive: 7, cabinet: 'auto' }),
      fx('amp-collection', { model: 'highGain', drive: 7, cabinet: 'off' }));
    expect(bin(withCab![0]!, 8000, from, Math.round(0.55 * SR))).toBeLessThan(bin(noCab![0]!, 8000, from, Math.round(0.55 * SR)) * 0.5);
  });

  test('saved amp-head and guitar-amp keep their parameter keys', () => {
    expect(effectById('amp-head')?.params.map((p) => p.key)).toEqual(['drive', 'bass', 'mid', 'treble', 'presence', 'volume', 'staticModel']);
    expect(effectById('guitar-amp')?.params.map((p) => p.key)).toEqual(['drive', 'bass', 'mid', 'treble', 'presence', 'master', 'irType']);
  });
});

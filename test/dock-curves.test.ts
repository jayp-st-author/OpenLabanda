import { describe, expect, test } from 'vitest';
import type { ParamValue } from '../src/model/types.ts';
import { effectById, resolveParams } from '../src/effects/registry.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { type Section, biquad, eqPicture, freqToX, levelCurve, response, xToFreq } from '../src/ui/dock/curves.ts';

const RATE = 44100;
const full = (id: string, params: Record<string, ParamValue> = {}) => resolveParams(effectById(id)!, params);

describe('filter maths', () => {
  test('coefficients of a known bell', () => {
    // 1 kHz, Q 1, +6 dB at 44.1 kHz.
    const k = biquad({ type: 'peaking', freq: 1000, q: 1, gain: 6 }, RATE);
    [1.0476, -1.8849, 0.8566, -1.8849, 0.9043].forEach((v, i) => expect(k[i]).toBeCloseTo(v, 3));
  });

  test.each(['lowpass', 'highpass', 'bandpass', 'notch', 'allpass', 'peaking', 'lowshelf', 'highshelf'] as const)('%s matches the browser', (type) => {
    const ctx = new OfflineAudioContext(1, 128, RATE);
    const freqs = Float32Array.from([30, 100, 440, 1000, 2500, 8000, 16000]);
    for (const s of [{ freq: 900, q: 0.7, gain: 9 }, { freq: 5000, q: 6, gain: -12 }]) {
      const node = ctx.createBiquadFilter();
      node.type = type;
      node.frequency.value = s.freq;
      node.Q.value = s.q;
      node.gain.value = s.gain;
      const mag = new Float32Array(freqs.length);
      node.getFrequencyResponse(freqs, mag, new Float32Array(freqs.length));
      freqs.forEach((f, i) => expect(10 ** (response([{ type, ...s } satisfies Section], f, RATE) / 20)).toBeCloseTo(mag[i]!, 3));
    }
  });

  test('frequency axis', () => {
    expect(freqToX(20)).toBe(0);
    expect(xToFreq(freqToX(440))).toBeCloseTo(440);
  });
});

/** Run an effect on `input` and return the result. */
async function render(id: string, params: Record<string, ParamValue>, input: Float32Array<ArrayBuffer>): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, input.length, RATE);
  await prepareWorklets(ctx);
  const buffer = new AudioBuffer({ length: input.length, numberOfChannels: 1, sampleRate: RATE });
  buffer.copyToChannel(input, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const fx = effectById(id)!.create(ctx, params, { bpm: 120 });
  source.connect(fx.input);
  fx.output.connect(ctx.destination);
  source.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Level of one frequency in a sound, in dB. */
function level(data: Float32Array, freq: number, from = 0): number {
  let re = 0;
  let im = 0;
  for (let i = from; i < data.length; i++) {
    re += data[i]! * Math.cos((2 * Math.PI * freq * i) / RATE);
    im += data[i]! * Math.sin((2 * Math.PI * freq * i) / RATE);
  }
  return 20 * Math.log10(Math.hypot(re, im));
}

describe('curves match what the effects do', () => {
  test.each([
    ['graphic-eq-7', { gainAt100Hz: 9, gainAt800Hz: -12, gainAt3200Hz: 4, gainAt6400Hz: 10, level: -3 }],
    ['three-band-eq', { lowGain: 8, midGain: -10, midFreq: 900, highGain: 5 }],
    ['cuts-and-bell-eq', { hpfFreq: 120, lpfFreq: 9000, peakGain: 12, peakQ: 3 }],
    ['filter', { filterType: 'bandpass', frequency: 700, q: 2 }],
    ['parametric-eq', { filter0Active: true, filter2Active: true, filter2Gain: 10, filter5Active: true, filter5Type: 'notch', filter5Freq: 5000, filter6Gain: 20 }],
  ] as const)('%s', async (id, params) => {
    const click = new Float32Array(16384);
    click[0] = 0.05;
    const out = await render(id, params, click);
    const { sections, level: extra } = eqPicture(id, full(id, params))!;
    for (const f of [60, 150, 500, 1100, 3500, 7000, 12000]) {
      expect(Math.abs(level(out, f) - level(click, f) - response(sections, f) - extra)).toBeLessThan(0.3);
    }
  });

  test.each([
    ['compressor', {}], ['compressor', { threshold: -40, ratio: 8, knee: 0, makeupGain: 0.5 }],
    ['smooth-compressor', { threshold: -12 }], ['leveler', { threshold: 20, mode: 'limit' }], ['peak-compressor', { gain: 18, ratio: '8' }],
  ] as const)('%s %o', async (id, params) => {
    const curve = levelCurve(id, full(id, params))!;
    const off: number[] = [];
    await Promise.all([-45, -30, -15, -4].map(async (db) => {
      const sine = Float32Array.from({ length: RATE }, (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * 1000 * i) / RATE));
      const out = await render(id, params, sine);
      off.push(Math.abs(level(out, 1000, RATE / 2) - level(sine, 1000, RATE / 2) + db - curve(db)));
    }));
    expect(Math.max(...off)).toBeLessThan(2);
  });

  test('effects without a curve have none', () => {
    expect(eqPicture('chorus', {})).toBeNull();
    expect(levelCurve('chorus', {})).toBeNull();
  });
});

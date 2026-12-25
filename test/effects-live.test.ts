import { describe, expect, test } from 'vitest';
import { createAutoPitch } from '../src/effects/autopitch.ts';
import { buildChain } from '../src/effects/chain.ts';
import { effects } from '../src/effects/registry.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import type { ParamValue } from '../src/model/types.ts';
import { SR, bin, db, fx, impulse, near, rand, render, samples, sine, type Params } from './effects-helpers.ts';

describe('time', () => {
  test('the two imported vintage amp models respond differently and can switch back to the original model', async () => {
    const input = sine(400, -35, 0.1);
    const outputs = await render([input], fx('amp-head'), fx('amp-head', { staticModel: 'orangeGraphic120' }),
      fx('amp-head', { staticModel: 'jtm45' }), (ctx) => {
        const amp = fx('amp-head', { staticModel: 'jtm45' })(ctx);
        amp.set('staticModel', 'mesaDualRectCH3', 0);
        return amp;
      });
    const [normal, round, crunch, reset] = outputs.map((pair) => pair[0]!) as [Float32Array, Float32Array, Float32Array, Float32Array];
    expect(round.every(Number.isFinite) && crunch.every(Number.isFinite)).toBe(true);
    expect(round.some((v, i) => Math.abs(v - crunch[i]!) > 0.01)).toBe(true);
    expect(normal.every((v, i) => v === reset[i])).toBe(true);
  });
  test('delays land where they should', async () => {
    const peakAt = (x: Float32Array, from: number, to: number) => {
      let best = from;
      for (let i = from; i < to; i++) if (Math.abs(x[i]!) > Math.abs(x[best]!)) best = i;
      return best / SR;
    };
    const cases: [string, Params, number, number][] = [
      ['echo', { delayTime: 0.123, dryWetMix: 1 }, 0.123, 0],
      ['echo', { delayUnitSelection: 'syncDelay', syncDelay: 'eighthNoteTriplet', dryWetMix: 1 }, 1 / 6, 0],
      ['studio-delay', { time: 0.25, dry: 0, wet: 100, lpf: 16000 }, 0.25, 0],
      ['wide-delay', { delayUnitSelection: 'delayTimeBeats', delayTimeBeats: 'dottedEighthNote', dry: 0, spread: 1 }, 0.375, 0],
      ['ping-pong-delay', { delayUnitSelection: 'delayTimeSec', delayTimeSec: 0.2, dryWetMix: 1 }, 0.4, 1],
      // Far apart, the first repeat is on both sides, and the right one as loud as the left.
      ['ping-pong-delay', { delayUnitSelection: 'delayTimeSec', delayTimeSec: 0.2, delayOffsetSec: 0.25, feedback: 0, dryWetMix: 1 }, 0.45, 1],
    ];
    const outs = await render([impulse(0.6), impulse(0.6)], ...cases.map(([id, p]) => fx(id, p)));
    cases.forEach(([id, , want, ch], i) => expect(Math.abs(peakAt(outs[i]![ch]!, 100, SR * 0.55) - want), `${id} ${want}`).toBeLessThan(0.001));
    const [left, right] = outs.at(-1)!.map((x) => Math.max(...x.map(Math.abs)));
    expect(right! / left!).toBeCloseTo(1, 2);
  });

  test('rhythm effects follow the beat and the sides', async () => {
    const x = sine(2000, 0, 1);
    const outs = await render([x, x], fx('pump', { amount: 1, period: 'quarterNote' }), fx('tremolo', { rate: 2, depth: 1, spread: 180 }), fx('tremolo', { rate: 2, depth: 1, spread: 90 }));
    const env = (o: Float32Array, t: number) => o.subarray(t * SR, (t + 0.002) * SR).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    // 120 bpm: down just after 0.5 s, back up before 1 s.
    near([env(outs[0]![0]!, 0.51), env(outs[0]![0]!, 0.48), env(outs[0]![0]!, 0.97)], [0, 1, 1], 0.1);
    near([0.125, 0.375, 0.625].flatMap((t) => [env(outs[1]![0]!, t), env(outs[1]![1]!, t)]), [1, 0, 0, 1, 1, 0], 0.05);
    near([0.125, 0.25].flatMap((t) => [env(outs[2]![0]!, t), env(outs[2]![1]!, t)]), [1, 0.5, 0.5, 0], 0.05);
  });

  test('reported latency is the real one', async () => {
    // Not the compressor: browsers look 264 frames ahead, the Node test library 384.
    const ids = effects.filter((e) => !['compressor', 'vibrato'].includes(e.id));
    const x = samples(0.5, () => 0.02 * rand());
    const nodes: number[] = [];
    const neutral: Record<string, Params> = {
      tape: { wow: 0 }, 'miked-cabinet': {}, exciter: { mix: -40 }, harmonizer: { fifthUp: 0 }, octaver: { oct1: 0 }, 'digital-wreck': { crush: 0, fidelity: 1, clipperMix: 0 },
    };
    const timed = ids.filter((e) => { const ctx = new OfflineAudioContext(1, 1, SR); return ['clean-limiter', 'loudness-limiter', 'blues-drive', 'enhancer', 'pitch-shifter', ...Object.keys(neutral)].includes(e.id) && ctx; });
    const outs = await render([x], ...timed.map((e) => (ctx: BaseAudioContext) => { const n = e.create(ctx, neutral[e.id] ?? {}, { bpm: 120 }); nodes.push(Math.round(n.latency * SR)); return n; }));
    outs.forEach(([o], i) => {
      let best = 0, top = 0;
      for (let lag = 0; lag < 1200; lag++) { let s = 0; for (let k = 2000; k < 10000; k++) s += o![k]! * x[k - lag]!; if (Math.abs(s) > top) { top = Math.abs(s); best = lag; } }
      expect(Math.abs(best - nodes[i]!), `${timed[i]!.id}: ${best} frames, reported ${nodes[i]}`).toBeLessThanOrEqual(8);
    });
  });
});

describe('changes while playing', () => {
  test('do not click', async () => {
    const x = sine(100, -12, 1);
    const cases: [string, Params, string, ParamValue][] = [
      ['gain', { gain: -24 }, 'gain', 0], ['filter', { frequency: 5000 }, 'filterType', 'highpass'], ['three-band-eq', {}, 'lowGain', 12],
      ['parametric-eq', { filter1Gain: 12 }, 'filter1Active', true], ['pitch-shifter', {}, 'shift', -5], ['echo', { dryWetMix: 0 }, 'dryWetMix', 1],
      ['clean-limiter', {}, 'threshold', -20], ['place-reverb', {}, 'irType', 'drumBooth2'], ['leveler', {}, 'threshold', 30], ['warm-overdrive', { drive: 0, level: 3 }, 'level', 6],
    ];
    const outs = await render([x], ...cases.map(([id, p, key, v]) => (ctx: BaseAudioContext) => { const n = fx(id, p)(ctx); n.set(key, v, 0.5); return n; }));
    outs.forEach(([o], i) => {
      // A click is a corner: a jump in the second difference well above what the sound has anyway.
      const rough = (a: number, b: number) => { let m = 0; for (let k = a; k < b; k++) m = Math.max(m, Math.abs(o![k + 1]! - 2 * o![k]! + o![k - 1]!)); return m; };
      const during = rough(SR * 0.49, SR * 0.6), usual = Math.max(rough(SR * 0.3, SR * 0.45), rough(SR * 0.8, SR * 0.95));
      expect(during, `${cases[i]![0]}: ${during.toExponential(1)} against ${usual.toExponential(1)}`).toBeLessThan(Math.max(usual * 3, 0.004));
    });
  });

  test('dispose stops an effect in the middle of a song', async () => {
    const ctx = new OfflineAudioContext(2, 4410, SR);
    await prepareWorklets(ctx);
    for (const e of effects) {
      const n = e.create(ctx, {}, { bpm: 120 });
      n.output.connect(ctx.destination);
      n.dispose();
    }
    const out = await ctx.startRendering();
    expect(out.getChannelData(0).every((v) => v === 0)).toBe(true);
  });
});

describe('chain', () => {
  const noise = [samples(0.5, rand), samples(0.5, rand)];
  const item = (type: string, params: Params = {}, bypass = false) => ({ id: type, type, bypass, params });

  test('bypassed and unknown effects are bit-transparent', async () => {
    const list = [item('studio-reverb', {}, true), item('from-the-future'), item('hard-distortion', {}, true)];
    const outs = await render(noise, (ctx) => buildChain(ctx, list, 1, { bpm: 120 }), (ctx) => buildChain(ctx, list, 0.5, { bpm: 120 }));
    for (const out of outs) out.forEach((ch, c) => expect(ch.every((v, i) => v === noise[c]![i])).toBe(true));
  });

  test('the dry path waits for the wet one', async () => {
    let latency = 0;
    const quietNoise = [noise[0]!.map((v) => v * 0.05)];
    const [out] = await render(quietNoise, (ctx) => {
      const c = buildChain(ctx, [item('clean-limiter', { threshold: 0 }), item('pitch-shifter')], 0.4, { bpm: 120 });
      latency = Math.round(c.latency * SR);
      expect(c.node('pitch-shifter')).toBeDefined();
      expect(c.node('missing')).toBeUndefined();
      return c;
    });
    expect(latency).toBeGreaterThan(500);
    let worst = 0;
    for (let i = latency; i < out![0]!.length; i++) worst = Math.max(worst, Math.abs(out![0]![i]! - quietNoise[0]![i - latency]!));
    expect(worst).toBeLessThan(1e-4);
  });
});

describe('pitch shifter', () => {
  test('moves a tone by the right amount and keeps its level', async () => {
    const x = sine(330, -6, 1.2);
    const shifts = [-12, -5, 3, 7, 12];
    const outs = await render([x], ...shifts.map((shift) => fx('pitch-shifter', { shift })));
    outs.forEach(([o], i) => {
      const from = SR * 0.2, half = (o!.length - from) / 2;
      near([db(bin(o!, 330 * 2 ** (shifts[i]! / 12), from) / half)], [-6], 1);
    });
  });
});

describe('auto pitch', () => {
  const settings = { bypass: false, tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 1, mix: 1 };
  const cents = (x: Float32Array, hz: number) => {
    let best = 0, top = 0;
    const from = SR, length = SR / 2;
    const w = x.slice(from, from + length).map((v, i) => v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length)));
    for (let c = -60; c <= 60; c++) { const m = bin(w, hz * 2 ** (c / 1200)); if (m > top) { top = m; best = c; } }
    return best;
  };
  const voice = (hz: number, seconds = 1.6) => samples(seconds, (t) => {
    let v = 0;
    for (let k = 1; k * hz < 8000 && k <= 12; k++) v += Math.sin(2 * Math.PI * k * hz * t) / k;
    return v * 0.25;
  });

  test.each([[110, 'A2'], [220, 'A3'], [440, 'A4'], [783.99, 'G5']])('pulls a flat %f Hz up to %s', async (hz) => {
    const [out] = await render([voice(hz * 2 ** (-30 / 1200))], (ctx) => createAutoPitch(ctx, settings));
    expect(Math.abs(cents(out![0]!, hz))).toBeLessThan(10);
    // Clean: what is left between the harmonics is small.
    const w = out![0]!.slice(SR, SR * 1.5).map((v, i) => v * (0.5 - 0.5 * Math.cos((4 * Math.PI * i) / SR)));
    expect(db(bin(w, hz * 1.5) / bin(w, hz))).toBeLessThan(-35);
  });

  test('uses only notes of the scale', async () => {
    // C sharp, a little high, in C major: goes up to D.
    const hz = 277.18 * 2 ** (20 / 1200);
    const [out] = await render([voice(hz)], (ctx) => createAutoPitch(ctx, settings));
    expect(Math.abs(cents(out![0]!, 293.66))).toBeLessThan(10);
  });

  test('keeps a held note until the voice is well past the middle, as BandLab does', async () => {
    // From A4 to 64 cents above it, where A sharp is already closer. At 75 cents it does move on.
    const slide = (to: number) => {
      let phase = 0;
      return samples(1.6, (t) => {
        phase += 440 * 2 ** ((to * Math.min(1, t / 0.6)) / 1200) / SR;
        return 0.2 * (Math.sin(2 * Math.PI * phase) + Math.sin(4 * Math.PI * phase) / 2);
      });
    };
    for (const [to, hz] of [[64, 440], [75, 466.16]] as const) {
      const [out] = await render([slide(to)], (ctx) => createAutoPitch(ctx, { ...settings, scale: [...Array(12).keys()] }));
      expect(Math.abs(cents(out![0]!, hz)), `${to} cents`).toBeLessThan(5);
    }
  });

  test('sound comes out within a millisecond, so you can sing with it', async () => {
    let latency = 1;
    await render([voice(220, 0.1)], (ctx) => { const n = createAutoPitch(ctx, settings); latency = n.latency; return n; });
    expect(latency).toBeLessThan(0.001);
  });

  test('finds a low voice at 48 kHz too', async () => {
    // 40 cents above C2.
    const rate = 48000, [low, sung] = [65.41, 66.94], ctx = new OfflineAudioContext(1, rate * 2, rate);
    await prepareWorklets(ctx);
    const buffer = new AudioBuffer({ length: rate * 2, sampleRate: rate });
    buffer.copyToChannel(Float32Array.from({ length: rate * 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * sung * i) / rate)), 0);
    const src = new AudioBufferSourceNode(ctx, { buffer });
    const tune = createAutoPitch(ctx, settings);
    src.connect(tune.input);
    tune.output.connect(ctx.destination);
    src.start();
    const y = (await ctx.startRendering()).getChannelData(0).slice(rate / 4);
    const power = (hz: number) => bin(y, (hz * SR) / rate);
    expect(power(low)).toBeGreaterThan(3 * power(sung));
  });

  test('a pause makes it forget: the sound after it is the same whatever was sung before', async () => {
    const hiss = samples(1.4, () => 1e-5 * rand());
    const [a, b] = [[190, 0.5], [287, 0.43]].map(([hz, end]) => samples(1.4, (t) => (t < end! ? 0.3 * Math.sin(2 * Math.PI * hz! * t) : t < 0.75 ? 0 : 0.3 * Math.sin(2 * Math.PI * 205 * (t - 0.75)))).map((v, i) => v + hiss[i]!));
    const [[one], [two]] = await Promise.all([a!, b!].map(async (x) => (await render([x], (ctx) => createAutoPitch(ctx, settings)))[0]!)) as [Float32Array[], Float32Array[]];
    expect(one!.findIndex((v, i) => i > SR * 0.74 && v !== two![i])).toBe(-1);
  });

  test('goes back to its place without a click in deep sound that has no pitch', async () => {
    // 20 Hz moves by at most 0.0015 from one frame to the next. The jump is a good part of a wave of 170 Hz.
    const x = samples(1.2, (t) => (t < 0.5 ? 0.3 * Math.sin(2 * Math.PI * 170 * t) : 0.5 * Math.sin(2 * Math.PI * 20 * t)));
    const [out] = await render([x], (ctx) => createAutoPitch(ctx, settings)), y = out![0]!;
    let step = 0;
    for (let i = Math.round(0.56 * SR); i < SR; i++) step = Math.max(step, Math.abs(y[i]! - y[i - 1]!));
    expect(step).toBeLessThan(0.005);
  });

  test('still tunes after jumping back in the song, at half strength too', async () => {
    const [out] = await render([voice(226, 2)], (ctx) => {
      const n = createAutoPitch(ctx, { ...settings, strength: 0.5 });
      n.sync!(0, 10);
      n.sync!(0.7, 0);
      return n;
    });
    expect(bin(out![0]!.slice(SR), 220)).toBeGreaterThan(1000);
    expect(Math.abs(cents(out![0]!, 220))).toBeLessThan(5);
  });

  test('leaves noise alone, exactly, and reports its delay', async () => {
    const x = [samples(1, () => 0.3 * rand())];
    let latency = 0;
    const [out, off] = await render(x, (ctx) => { const n = createAutoPitch(ctx, settings); latency = Math.round(n.latency * SR); return n; }, (ctx) => createAutoPitch(ctx, { ...settings, bypass: true }));
    for (const o of [out!, off!]) for (let i = latency; i < SR; i++) if (o[0]![i] !== x[0]![i - latency]) throw new Error(`changed at ${i}`);
  });
});

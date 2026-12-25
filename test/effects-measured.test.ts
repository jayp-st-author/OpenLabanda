import { describe, expect, test } from 'vitest';
import { SR, bin, db, fx, gains, impulse, level, near, rand, render, response, samples, sine, type Params } from './effects-helpers.ts';

describe('measured effects', () => {
  test('compressor is the native one', async () => {
    const settings = { threshold: -30, ratio: 6, knee: 8, attack: 0.01, release: 0.2 };
    const x = sine(500, -6, 1);
    const [ours, native] = await render([x], fx('compressor', { ...settings, makeupGain: 2 }), (ctx) => { const c = new DynamicsCompressorNode(ctx, settings); return { input: c, output: c }; });
    ours![0]!.forEach((v, i) => { if (Math.abs(v - 2 * native![0]![i]!) > 1e-4) throw new Error(`differs at ${i}`); });
  });

  test('smooth compressor and leveler', async () => {
    // 0.3 dB of gain for every step of the threshold, then a very soft knee, then 1.75 dB in for 1 dB out.
    const levels = [-50, -40, -30, -20, -12, -6];
    near(await gains('smooth-compressor', { threshold: -10, ratio: 4, makeupGain: 2 }, levels), [5, 5, 4.6, 2.6, 0.2, -2], 0.5);
    near(await gains('leveler', { threshold: 20, mode: 'compress' }, levels), [5.6, 3.6, 0.5, -3.4, -6.7, -9.3], 0.5);
    near(await gains('leveler', { threshold: 20, mode: 'limit' }, levels), [5.6, 3.3, -0.2, -4.4, -8.1, -10.9], 0.5);
  });

  test('the leveler catches a loud note in 10 ms and lets go in about a second', async () => {
    const x = samples(3, (t) => level(t >= 1 && t < 2 ? -6 : -40) * Math.sin(2 * Math.PI * 1000 * t));
    const [[out]] = await render([x], fx('leveler', { threshold: 14 })) as [[Float32Array]];
    const gain = (at: number) => { const i = Math.round(at * SR), n = SR / 100; return db(bin(out, 1000, i, i + n) / bin(x, 1000, i, i + n)); };
    expect(gain(1.01) - gain(1.9)).toBeLessThan(1);
    expect(gain(0.9) - gain(2.05)).toBeGreaterThan(3);
    expect(gain(0.9) - gain(2.9)).toBeLessThan(1);
  });

  test('fast peak compressor', async () => {
    // Whatever `gain` lifts above -8 dBFS is held; steady tones get through a little louder than the ratio says.
    const levels = [-40, -24, -12, -6];
    near(await gains('peak-compressor', { gain: 12, ratio: '4' }, levels), [13.4, 13.4, 7.4, 2.9], 0.5);
    near(await gains('peak-compressor', { gain: 12, ratio: '12' }, levels), [13.4, 13.4, 6.1, 0.6], 0.5);
  });

  test('overdrive has a ceiling that more drive only pushes against', async () => {
    // Quiet sound follows the drive, 1.7 dB a step. Loud sound ends up at the same loudness whatever the drive.
    const p = { tone: 20000, outputGain: 6 };
    const [a, b] = [await gains('overdrive', { ...p, amount: 1 }, [-50, 0]), await gains('overdrive', { ...p, amount: 5 }, [-50, 0])];
    near([a[0]!, b[0]! - a[0]!], [1.7, 6.8], 0.4);
    expect(Math.abs(b[1]! - a[1]!)).toBeLessThan(2);
  });

  test('noise gate', async () => {
    // Threshold -40: shut below -43, but not to silence, 0.6 dB less reduction per dB, open from -28.
    near(await gains('gate', { threshold: -40, release: 0.05 }, [-50, -41, -36, -25]), [-36, -7.8, -4.8, 0], 1);
  });

  test('de-esser turns everything down, by what is above its frequency', async () => {
    const p = { frequency: 5000, threshold: -25 };
    near(await gains('de-esser', p, [-3], 200), [0], 0.5);
    // It starts at about twice the threshold, gently: 0.43 dB less for every dB above.
    near(await gains('de-esser', p, [-60, -40, -23, -3], 9000), [-0.3, -5.6, -12.7, -21.3], 1);
    near(await gains('de-esser', { ...p, threshold: 0 }, [-20], 9000), [0], 0.5);
  });

  test('squeal tamer is four low passes in a row', async () => {
    const one = (f: number) => -10 * Math.log10(1 + (Math.tan(Math.PI * f / SR) / Math.tan(Math.PI * 3785 / SR)) ** 4);
    const freqs = [200, 2000, 3785, 6000];
    near(await response('squeal-tamer', { amount: 0.27 }, freqs), freqs.map((f) => 4 * one(f)), 0.1);
    near(await response('squeal-tamer', { amount: 0 }, [1000, 8000]), [0, 0], 0.5);
  });

  test('dry sound beside the wet one', async () => {
    // Both echoes keep the power even; the reverbs simply fade over; the chorus leaves it alone.
    const first = async (id: string, params: Params) => db((await render([impulse(0.05)], fx(id, params)))[0]![0]![0]!);
    near([
      await first('echo', { dryWetMix: 0.3 }), await first('ping-pong-delay', { dryWetMix: 0.5 }), await first('hybrid-reverb', { dryWetMix: 0.4 }),
      await first('studio-reverb', { mix: 2.5 }), await first('spatial-chorus', { preset: '01' }),
    ], [db(Math.cos(0.15 * Math.PI)), db(Math.SQRT1_2), db(0.6), db(0.75), 0], 0.05);
  });

  test('spatial chorus: the middle passes, the sides have little bass', async () => {
    const x = samples(4, () => rand() * 0.2);
    const [[left, right]] = await render([x], fx('spatial-chorus', { preset: '03' })) as [[Float32Array, Float32Array]];
    expect(left.reduce((most, v, i) => Math.max(most, Math.abs((v + right[i]!) / 2 - x[i]!)), 0)).toBeLessThan(1e-4);
    const side = left.map((v, i) => (v - right[i]!) / 2);
    const power = (y: Float32Array, hz: number) => { let e = 0; for (let k = 0; k < 40; k++) e += bin(y, hz * 2 ** ((k - 20) / 60), k * 4000, k * 4000 + 4410) ** 2; return 10 * Math.log10(e); };
    near([120, 350, 3000].map((hz) => power(side, hz) - power(x, hz)), [-25, -15, -7], 4);
  });

  test('7-band graphic EQ', async () => {
    for (const [set, height, octaves] of [[3, 2.6, 3.2], [6, 4.5, 3], [12, 10.5, 1.9], [15, 18.3, 1.4]] as const) {
      const freqs = [800, 800 * 2 ** (octaves / 2), 800 * 2 ** (-octaves / 2)];
      near(await response('graphic-eq-7', { gainAt800Hz: set }, freqs), [height, height / 2, height / 2], 0.7);
      near(await response('graphic-eq-7', { gainAt800Hz: -set }, freqs), [-height, -height / 2, -height / 2], 0.7);
    }
    near(await response('graphic-eq-7', { gainAt6400Hz: 12 }, [100, 1200, 4000, 10000]), [0, 4.3, 8.6, 8.6], 1);
    near(await response('graphic-eq-7', { level: -6 }, [1000]), [-6], 0.1);
  });

  test('the other equalizers match plain filters', async () => {
    const freqs = [60, 220, 900, 1500, 7000, 15000];
    const chain = (...list: BiquadFilterOptions[]) => async () => {
      const [[out]] = await render([impulse(1)], (ctx) => {
        const nodes = list.map((o) => new BiquadFilterNode(ctx, o));
        nodes.reduce((a, b) => { a.connect(b); return b; });
        return { input: nodes[0]!, output: nodes.at(-1)! };
      }) as [[Float32Array]];
      return freqs.map((f) => db(bin(out, f)));
    };
    near(
      await response('three-band-eq', { lowGain: 9, midGain: -12, midFreq: 900, highGain: 6 }, freqs),
      await chain({ type: 'lowshelf', frequency: 220, gain: 9 }, { type: 'peaking', frequency: 900, Q: 1.2, gain: -12 }, { type: 'highshelf', frequency: 7000, gain: 6 })(), 0.05,
    );
    near(
      await response('cuts-and-bell-eq', { hpfFreq: 200, lpfFreq: 7000, peakFreq: 1500, peakGain: 8, peakQ: 2 }, freqs),
      await chain({ type: 'highpass', frequency: 200 }, { type: 'peaking', frequency: 1500, Q: 2, gain: 8 }, { type: 'lowpass', frequency: 7000 })(), 0.05,
    );
    near(await response('filter', { filterType: 'highshelf', frequency: 3000, gain: -10 }, freqs), await chain({ type: 'highshelf', frequency: 3000, gain: -10 })(), 0.05);
    near(
      await response('parametric-eq', { filter2Active: true, filter2Type: 'peaking', filter2Freq: 900, filter2Gain: 7, filter2Bandwidth: 3, filter4Gain: 12 }, freqs),
      await chain({ type: 'peaking', frequency: 900, Q: 3, gain: 7 })(), 0.05,
    );
    near(await response('gain', { gain: -7.5 }, [1000]), [-7.5], 0.01);
  });

  test('studio reverb length, color and dry level', async () => {
    const make = (p: Params) => fx('studio-reverb', { mix: 10, color: 10, ...p });
    // Seconds until the tail is 60 dB down.
    const sizes: [number, number][] = [[0, 0.6], [1, 1.5], [2.5, 3.5], [4.5, 7], [7.9, 18], [10, 27]];
    const outs = await render([impulse(5)], ...sizes.map(([size]) => make({ size })));
    outs.forEach(([wet], i) => {
      // Without the treble, which dies away sooner.
      let low = 0;
      const out = wet!.map((v) => low += (v - low) * 0.1);
      const want = sizes[i]![1];
      const hop = SR / 5;
      const pts: [number, number][] = [];
      for (let k = 1; (k + 1) * hop < out.length && k / 5 < want * 0.8; k++) {
        pts.push([k / 5, 10 * Math.log10(out.subarray(k * hop, (k + 1) * hop).reduce((s, v) => s + v * v, 0))]);
      }
      const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const slope = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
      expect(Math.abs(-60 / slope / want - 1), `size ${sizes[i]![0]}: ${(-60 / slope).toFixed(2)} s, want ${want}`).toBeLessThan(0.2);
    });
    // Dry level is the first sample of the impulse response.
    const dry = await render([impulse(0.05)], ...[1, 5, 10].map((mix) => make({ mix, size: 0, color: 5 })));
    near(dry.slice(0, 2).map(([o]) => db(o![0]!)), [db(0.9), db(0.5)], 0.1);
    expect(Math.abs(dry[2]![0]![0]!)).toBeLessThan(0.001);
    // Short and long tails begin equally loud.
    const early = (o: Float32Array) => 10 * Math.log10(o.subarray(8820, 13230).reduce((sum, v) => sum + v * v, 0));
    expect(Math.abs(early(outs[2]![0]!) - early(outs[4]![0]!))).toBeLessThan(2);
    // Color takes the bass out and keeps the treble longer.
    const [dark, bright] = await render([impulse(1)], make({ color: 0 }), make({ color: 10 }));
    const band = (o: Float32Array, lo: number) => { let e = 0; for (let f = lo; f < lo * 1.3; f += 7) e += bin(o, f, 4410) ** 2; return 10 * Math.log10(e); };
    near([150, 6000].map((hz) => band(bright![0]!, hz) - band(dark![0]!, hz)), [-18.5, 6], 1.5);
  });

  test('tape: more drive is not louder, and slow tape keeps its highs', async () => {
    const quiet = (await Promise.all([0, 5, 10].map((drive) => gains('tape', { drive, level: 0, wow: 0 }, [-50])))).flat();
    near(quiet, [quiet[0]!, quiet[0]!, quiet[0]!], 0.5);
    const highs = await response('tape', { speed: 4.5, bias: 25, drive: 0, wow: 0 }, [1000, 5000, 10000]);
    near(highs, [highs[0]!, highs[0]!, highs[0]!], 2.5);
  });

  test('both choruses let the dry sound pass at full level', async () => {
    for (const [id, p] of [['chorus', { depth: 0, rate: 0.1 }], ['ensemble-chorus', { wet: 0 }]] as const) {
      const [[out]] = await render([impulse(0.2)], fx(id, p)) as [[Float32Array]];
      const peak = out.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
      expect(peak, id).toBeGreaterThan(0.95);
      expect(peak, id).toBeLessThan(1.05);
    }
  });

  test('spring reverb is the same on both sides', async () => {
    const [[l, r]] = await render([impulse(0.5)], fx('spring-reverb', { intensity: 100 })) as [[Float32Array, Float32Array]];
    expect(l.reduce((s, v) => s + v * v, 0)).toBeGreaterThan(0.1);
    expect(l.reduce((worst, v, i) => Math.max(worst, Math.abs(v - r[i]!)), 0)).toBeLessThan(1e-6);
  });

  test('the close tweed cabinet falls to a shelf, others go silent up high', async () => {
    const fall = async (cabModel: string) => { const [mid, high] = await response('miked-cabinet', { cabModel }, [1000, 10000]); return high! - mid!; };
    expect(await fall('1x12TweedDeluxe')).toBeGreaterThan(-15);
    expect(await fall('4x12MesaBoogie')).toBeLessThan(-20);
  });

  test('the short room, the plate and the large hall return less sound than the chamber', async () => {
    const wet = await render([impulse(1)], ...['roomShort', 'longPlateShort', 'largeHallShort', 'chamberShort'].map((irType) => fx('hybrid-reverb', { irType, roomSize: 1, spread: 0, dryWetMix: 1 })));
    const [room, plate, hall, chamber] = wet.map(([o]) => 10 * Math.log10(o!.reduce((sum, v) => sum + v * v, 0)));
    near([room! - chamber!, plate! - chamber!, hall! - chamber!], [-7, -7, -11], 1.5);
  });

  test('the tail of the hybrid reverb begins equally loud, short or long', async () => {
    const wet = await render([impulse(1)], ...[0.5, 4].map((roomSize) => fx('hybrid-reverb', { irType: 'roomShort', roomSize, dampening: 20000, spread: 0, dryWetMix: 1 })));
    // Before the shortest delay has gone round twice, neither has lost anything yet.
    const [short, long] = wet.map(([o]) => 10 * Math.log10(o!.slice(0.045 * SR, 0.065 * SR).reduce((sum, v) => sum + v * v, 0)));
    expect(Math.abs(short! - long!)).toBeLessThan(1);
  });

  test('a little spring reverb is less than its number says', async () => {
    const wet = await render([impulse(1)], ...[15, 100].map((intensity) => fx('spring-reverb', { intensity })));
    const [some, all] = wet.map(([o]) => 10 * Math.log10(o!.slice(0.05 * SR).reduce((sum, v) => sum + v * v, 0)));
    near([some! - all!], [-21.4], 0.5);
  });
});

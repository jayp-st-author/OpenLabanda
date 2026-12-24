import { describe, expect, test } from 'vitest';
import { SR, bin, db, fx, gains, impulse, near, render, response, sine, type Params } from './effects-helpers.ts';

describe('measured effects', () => {
  test('compressor is the native one', async () => {
    const settings = { threshold: -30, ratio: 6, knee: 8, attack: 0.01, release: 0.2 };
    const x = sine(500, -6, 1);
    const [ours, native] = await render([x], fx('compressor', { ...settings, makeupGain: 2 }), (ctx) => { const c = new DynamicsCompressorNode(ctx, settings); return { input: c, output: c }; });
    ours![0]!.forEach((v, i) => { if (Math.abs(v - 2 * native![0]![i]!) > 1e-4) throw new Error(`differs at ${i}`); });
  });

  test('smooth compressor and leveler', async () => {
    // Knee at -27.5 dBFS and 3 dB of gain; slope above is 1/(2 - 1/ratio).
    const curve = (t: number, ratio: number, x: number) => 0.3 * t - Math.max(0, x + 8 + 1.95 * t) * (1 - 1 / (2 - 1 / ratio));
    const levels = [-50, -35, -18, -6];
    near(await gains('smooth-compressor', { threshold: -10, ratio: 4, makeupGain: 2 }, levels), levels.map((x) => 2 + curve(10, 4, x)), 1);
    near(await gains('leveler', { threshold: 20, mode: 'limit' }, levels), levels.map((x) => curve(20, 10, x)), 1);
    near(await gains('leveler', { threshold: 20, mode: 'compress' }, levels), levels.map((x) => curve(20, 4, x)), 1);
  });

  test('fast peak compressor', async () => {
    const curve = (gain: number, slope: number, x: number) => gain - Math.max(0, x + gain + 9.5) * (1 - 1 / slope);
    const levels = [-40, -20, -6];
    for (const [ratio, slope] of [['4', 6], ['8', 7.5], ['12', 9]] as const) near(await gains('peak-compressor', { gain: 12, ratio }, levels), levels.map((x) => curve(12, slope, x)), 1);
  });

  test('noise gate', async () => {
    // Threshold -40: shut below -43, 0.6 dB less reduction per dB, open from -28.
    near(await gains('gate', { threshold: -40, release: 0.05 }, [-50, -41, -36, -25]), [-80, -7.8, -4.8, 0], 1);
  });

  test('de-esser turns everything down, by what is above its frequency', async () => {
    const p = { frequency: 5000, threshold: -25 };
    near(await gains('de-esser', p, [-3], 200), [0], 0.5);
    near(await gains('de-esser', p, [-3], 9000), [-12], 1.5);
    near(await gains('de-esser', { ...p, threshold: -35 }, [-3], 9000), [-18], 1.5);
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

  test('studio reverb length, tilt and dry level', async () => {
    const make = (p: Params) => fx('studio-reverb', { mix: 10, color: 10, ...p });
    const sizes: [number, number][] = [[0, 1.2], [1.5, 3.3], [3.5, 6.9], [5, 9.7], [7.9, 22.4], [10, 31]];
    const outs = await render([impulse(5)], ...sizes.map(([size]) => make({ size })));
    outs.forEach(([out], i) => {
      const want = sizes[i]![1];
      const hop = SR / 5;
      const pts: [number, number][] = [];
      for (let k = 1; (k + 1) * hop < out!.length && k / 5 < want * 0.8; k++) {
        pts.push([k / 5, 10 * Math.log10(out!.subarray(k * hop, (k + 1) * hop).reduce((s, v) => s + v * v, 0))]);
      }
      const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const slope = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
      expect(Math.abs(-60 / slope / want - 1), `size ${sizes[i]![0]}: ${(-60 / slope).toFixed(2)} s, want ${want}`).toBeLessThan(0.2);
    });
    // Dry level is the first sample of the impulse response.
    const dry = await render([impulse(0.05)], ...[1, 5, 10].map((mix) => make({ mix, size: 0, color: 5 })));
    near(dry.map(([o]) => db(o![0]!)), [-0.2, -0.8, -1.6], 0.3);
    const [dark, bright] = await render([impulse(1)], make({ color: 0 }), make({ color: 10 }));
    const band = (o: Float32Array, lo: number) => { let e = 0; for (let f = lo; f < lo * 1.3; f += 7) e += bin(o, f, 4410) ** 2; return 10 * Math.log10(e); };
    const tilt = band(bright![0]!, 6000) - band(dark![0]!, 6000) - (band(bright![0]!, 150) - band(dark![0]!, 150));
    expect(Math.abs(tilt - 18)).toBeLessThan(1.5);
  });
});

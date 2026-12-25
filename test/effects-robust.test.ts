import { resolveObjectURL } from 'node:buffer';
import { describe, expect, test, vi } from 'vitest';
import { createAutoPitch } from '../src/effects/autopitch.ts';
import { buildChain } from '../src/effects/chain.ts';
import { measureCompressorFrames } from '../src/effects/dynamics.ts';
import { Graph, follower, morphFilter, series } from '../src/effects/kit.ts';
import { effects } from '../src/effects/registry.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import type { AutoPitch } from '../src/model/types.ts';
import { SR, bin, db, fx, impulse, near, rand, render, samples, sine, type Params } from './effects-helpers.ts';

const env = { bpm: 120 };
const item = (type: string, params: Params = {}, id = type) => ({ id, type, bypass: false, params });
const worst = (a: Float32Array, b: (i: number) => number, from: number, to = a.length) => {
  let most = 0;
  for (let i = Math.round(from * SR); i < Math.round(to); i++) most = Math.max(most, Math.abs(a[i]! - b(i)));
  return most;
};

describe('beat sync', () => {
  const ones = samples(2.2, () => 1);
  const pump = { amount: 1, period: 'quarterNote' };

  test('pump dips on the beats, wherever the song starts', async () => {
    const [start, middle] = await render([ones], ...[0, 7.3].map((song) => (ctx: BaseAudioContext) => {
      const n = fx('pump', pump)(ctx);
      n.sync!(0.3, song);
      return n;
    }));
    const at = (o: Float32Array[][number], t: number) => o[Math.round(t * SR)]!;
    // Deepest 10 ms after each beat, open again just before the next.
    near([0.31, 0.81, 1.31, 1.81].map((t) => at(start![0]!, t)), [0, 0, 0, 0], 0.03);
    near([0.79, 1.29, 1.79].map((t) => at(start![0]!, t)), [1, 1, 1], 0.03);
    // Song second 7.5 is a beat and sounds at 0.5.
    near([0.51, 1.01, 1.51].map((t) => at(middle![0]!, t)), [0, 0, 0], 0.03);
    near([0.49, 0.99, 1.49].map((t) => at(middle![0]!, t)), [1, 1, 1], 0.03);
  });

  test('every moving effect sounds the same from the same place in the song', async () => {
    const song = samples(2.6, (t) => 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.1 * Math.sin(2 * Math.PI * 97 * t));
    const late = 4410;
    const shifted = song.map((_, i) => (i < late ? 0 : song[i - late]!));
    const cases: [string, Params][] = [
      ['pump', { ...pump, phase: 0.3 }], ['chopper', { period: 'eighthNoteTriplet' }], ['tremolo', { rate: 3.3, depth: 1, spread: 60 }],
      ['auto-pan', { rateUnitSelection: 'rateBeats', rateBeats: 'quarterNoteDotted' }], ['auto-pan', { rateUnitSelection: 'rateHz', rateHz: 1.7 }],
      ['auto-filter', { lfoRateUnitSelection: 'syncLfoRate', lfoDepth: 0.5 }], ['auto-wah', { depth: 50, speed: 1.3 }],
      ['reverser', { intervalUnitSelection: 'intervalTimeBeats', intervalTimeBeats: 'quarterNote', dryWetMix: 1 }],
    ];
    const make = (at: number, time: number) => cases.map(([id, p]) => (ctx: BaseAudioContext) => { const n = fx(id, p)(ctx); n.sync!(at, time); return n; });
    const whole = await render([song], ...make(0, 0));
    const part = await render([shifted], ...make(0.3, 0.2));
    cases.forEach(([id], c) => [0, 1].forEach((side) => {
      expect(worst(part[c]![side]!, (i) => whole[c]![side]![i - late]!, 1.2), `${id}, side ${side}`).toBeLessThan(2e-3);
    }));
  });

  test('can move again while playing, ahead of time, without a click', async () => {
    const [seek, period, knob] = await render([ones], (ctx) => {
      const n = fx('pump', pump)(ctx);
      n.sync!(0, 0);
      n.sync!(0.63, 5.2);
      return n;
    }, (ctx) => {
      const n = fx('pump', pump)(ctx);
      n.sync!(0.1, 0);
      n.set('period', 'halfNote', 0.75);
      return n;
    }, (ctx) => {
      // Free speed: a turned knob goes on from where the movement is.
      const n = fx('tremolo', { rate: 2, depth: 1 })(ctx);
      for (let t = 0.2; t < 1; t += 0.01) n.set('rate', 2 + t * 3, t);
      return n;
    });
    const at = (o: Float32Array[], t: number) => o[0]![Math.round(t * SR)]!;
    // Beats at 0 and 0.5, then song second 5.5 at 0.93.
    near([0.01, 0.51, 0.94, 1.44].map((t) => at(seek!, t)), [0, 0, 0, 0], 0.03);
    near([0.92, 1.42].map((t) => at(seek!, t)), [1, 1], 0.03);
    // Half notes begin at song seconds 0, 1, 2.
    near([1.12, 1.6].map((t) => at(period!, t)), [0, at(period!, 1.6)], 0.05);
    expect(at(period!, 1.62)).toBeGreaterThan(0.4);
    for (const [name, o] of Object.entries({ seek, period, knob })) {
      let step = 0;
      for (let i = 1; i < o![0]!.length; i++) step = Math.max(step, Math.abs(o![0]![i]! - o![0]![i - 1]!));
      expect(step, name).toBeLessThan(0.01);
    }
  });

  test('a chain allows for the delay of the effects before', async () => {
    let frames = 0;
    const [alone, behind] = await render([ones.map(() => 0.25)], (ctx) => { const n = fx('pump', pump)(ctx); n.sync!(0.3, 0.1); return n; }, (ctx) => {
      const c = buildChain(ctx, [item('pitch-shifter'), item('pump', pump)], 1, env);
      c.sync(0.3, 0.1);
      frames = Math.round(c.latency * SR);
      return c;
    });
    expect(frames).toBeGreaterThan(500);
    expect(worst(behind![0]!, (i) => alone![0]![i - frames]!, 0.5)).toBeLessThan(1e-3);
  });
});

describe('processors on their own', () => {
  test('a listening input without sound counts as silence', async () => {
    // Browsers hand over no channels when nothing upstream is active; the Node library never does.
    let source = '';
    await prepareWorklets({ audioWorklet: { addModule: async (url: string) => { source = await resolveObjectURL(url)!.text(); } } } as unknown as BaseAudioContext);
    type Processor = { process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, number[]>): boolean };
    const found = new Map<string, (new (o: object) => Processor) & { parameterDescriptors: { name: string; defaultValue: number }[] }>();
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(class { port = {}; }, (name: string, c: never) => found.set(name, c), SR);
    const loud = new Float32Array(128).fill(0.5);
    for (const id of ['ol-dynamics', 'ol-squeeze']) {
      const Proc = found.get(id)!;
      const params = Object.fromEntries(Proc.parameterDescriptors.map((p) => [p.name, [p.defaultValue]]));
      Object.assign(params, { thr: [-30], slope: [1] });
      const run = (key: Float32Array[][]) => {
        const node = new Proc({ processorOptions: {} });
        const out = [new Float32Array(128), new Float32Array(128)];
        for (let i = 0; i < 100; i++) {
          Object.assign(globalThis, { currentFrame: i * 128 });
          node.process([[loud], ...key], [out], params);
        }
        return out[0]![127]!;
      };
      expect(run([[]]), id).toBeCloseTo(0.5, 5);
      // With one input it listens to the sound itself.
      expect(run([]), id).toBeLessThan(0.05);
    }
  });

  test('the level follower smooths like a native low-pass, also far below hearing', async () => {
    const seconds = 3;
    const left = samples(seconds, (t) => (t < 2 ? 1 : 0.3 * Math.sin(2 * Math.PI * 220 * t)));
    const right = left.map((v) => v * 0.6);
    // Auto Wah at its slowest and fastest release, and Auto Filter.
    const releases = [0.6, 0.03, 0.12];
    const outs = await render([left, right], ...releases.flatMap((release) => [
      (ctx: BaseAudioContext) => {
        const g = new Graph(ctx, 120, {});
        const input = g.gain();
        return { input, output: follower(g, input, release).node };
      },
      // Node's own filter is exact, only Chromium's isn't.
      (ctx: BaseAudioContext) => {
        const g = new Graph(ctx, 120, {});
        const input = g.mono();
        return { input, output: series(input, g.shaper([1, 0, 1]), g.biquad('lowpass', 0.35 / release, -6)) };
      },
    ]));
    releases.forEach((release, i) => {
      const [ours, native] = [outs[i * 2]![0]!, outs[i * 2 + 1]![0]!];
      let off = 0;
      for (let n = 0; n < ours.length; n++) off = Math.max(off, Math.abs(ours[n]! - native[n]!));
      expect(off, `release ${release}`).toBeLessThan(1e-3);
      // A steady sound is followed to its level.
      expect(ours[2 * SR - 1], `release ${release}`).toBeCloseTo(0.8, 2);
    });
  });

  test('no native filter starts below 10 Hz, where Chromium gets them wrong', async () => {
    const ctx = new OfflineAudioContext(2, 128, SR);
    await prepareWorklets(ctx);
    const make = vi.spyOn(Graph.prototype, 'biquad');
    const low: string[] = [];
    for (const def of effects) for (const end of ['min', 'max'] as const) {
      make.mockClear();
      def.create(ctx, Object.fromEntries(def.params.flatMap((p) => (p.type === 'number' ? [[p.key, p[end]]] : []))), { bpm: 120 });
      for (const r of make.mock.results) {
        const hz = (r.value as BiquadFilterNode).frequency.value;
        if (hz < 9.99) low.push(`${def.id}: ${hz} Hz`);
      }
    }
    make.mockRestore();
    expect(low).toEqual([]);
  });

  test('a moved filter stops at 20 Hz, where Chromium still gets it right', async () => {
    const x = samples(1, () => 0.5 * rand());
    // Two movers in cents, the filter's own frequency, and where it should end up.
    const cases = [[-9000, 700, 1000, 20], [-3000, 5000, 100, 100 * 2 ** (2000 / 1200)], [-1200, 0, 20, 20], [-2400, 0, 800, 200]] as const;
    for (const type of ['lowpass', 'bandpass', 'highpass'] as const) {
      const outs = await render([x], ...cases.flatMap(([a, b, hz, end]) => [
        (ctx: BaseAudioContext) => {
          const g = new Graph(ctx, 120, {});
          const f = morphFilter(g, [g.constant(a), g.constant(b)]);
          f.load(type, 3000, 6, 0, -1);
          f.set(hz, 6, 0, -1);
          return f;
        },
        (ctx: BaseAudioContext) => { const f = new Graph(ctx, 120, {}).biquad(type, end, 6); return { input: f, output: f }; },
      ]));
      cases.forEach(([, , hz, end], c) => {
        expect(worst(outs[c * 2]![0]!, (i) => outs[c * 2 + 1]![0]![i]!, 0), `${type} from ${hz} to ${end} Hz`).toBeLessThan(1e-3);
      });
    }
  });

  test('auto wah and auto filter never go below 20 Hz, however loud or far they move', async () => {
    // At its cutoff a high-pass lifts by its resonance, here 9 dB; had it gone lower, 20 Hz would pass unchanged.
    const cases: [string, Params, number][] = [
      ['auto-wah', { mode: 'hpf', polarity: 'negative', sensitivity: 100, release: 100 }, 9],
      ['auto-wah', { mode: 'hpf', polarity: 'negative', sensitivity: 100, release: 100, depth: 100, speed: 20 }, 9],
      // The LFO reaches its lowest place at 3 s and stays below 20 Hz for the time measured. The drive stage takes 2.4 dB.
      ['auto-filter', { filterType: 'hpf', frequency: 25, resonance: 9, sensitivity: 0, lfoDepth: 1, lfoRate: 0.25 }, 6.6],
    ];
    const outs = await render([sine(20, 0, 3.2)], ...cases.map(([id, p]) => fx(id, p)));
    outs.forEach(([out], i) => {
      const from = Math.round(2.8 * SR);
      expect(db(bin(out!, 20, from) / ((out!.length - from) / 2)), `${cases[i]![0]} ${i}`).toBeCloseTo(cases[i]![2], 0);
    });
  });

  test('recover from samples that are not numbers', async () => {
    const seconds = 0.8;
    const x = samples(seconds, (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.02 * rand());
    const bad = x.slice();
    [NaN, Infinity, -Infinity].forEach((v, i) => { bad[3000 + i * 700] = v; });
    const make = (name: string, options: object, params: Record<string, number>, inputs = 1) => (side: number) => (ctx: BaseAudioContext) => {
      const node = new Graph(ctx, 120, {}).worklet(name, options, inputs);
      for (const [key, v] of Object.entries(params)) node.parameters.get(key)!.value = v;
      const input = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      for (let i = 0; i < inputs; i++) input.connect(node, side, i);
      return { input, output: node };
    };
    const nodes = {
      dynamics: make('ol-dynamics', { ahead: 100 }, { thr: -20, slope: 0.5 }), idle: make('ol-dynamics', {}, {}), keyed: make('ol-dynamics', {}, { thr: -20, slope: 0.5 }, 2),
      transient: make('ol-transient', {}, { transient: 6, sustain: 6 }), level: make('ol-level', { damping: -6 }, { frequency: 5 }), drive: make('ol-drive', {}, { gain: 3 }), crush: make('ol-crush', {}, { bits: 8, hold: 3 }),
      reverse: make('ol-reverse', { max: 1 }, { rate: 10 }), shift: make('ol-shift', {}, { ratio: 1.5 }), autopitch: make('ol-autopitch', {}, { scale: 1 }),
    };
    const damaged = await render([bad, x], ...Object.values(nodes).map((n) => n(0)));
    const clean = await render([bad, x], ...Object.values(nodes).map((n) => n(1)));
    Object.keys(nodes).forEach((name, i) => {
      expect(damaged[i]![0]!.every(Number.isFinite), name).toBe(true);
      const energy = (o: Float32Array) => o.subarray(SR / 2).reduce((s, v) => s + v * v, 0);
      expect(Math.sqrt(energy(damaged[i]![0]!) / energy(clean[i]![0]!)), name).toBeCloseTo(1, 1);
    });
  });
});

describe('odd values', () => {
  const tuning = { bypass: false, tonic: 0, scale: [0, 4, 7], strength: 1, mix: 1 };

  test('are replaced instead of breaking the graph', async () => {
    const x = sine(220, -12, 0.3);
    const outs = await render([x],
      ...[{ ...tuning, tonic: NaN }, { ...tuning, scale: undefined }, { ...tuning, scale: [NaN, 0] }, { ...tuning, strength: undefined, mix: NaN }]
        .map((s) => (ctx: BaseAudioContext) => createAutoPitch(ctx, s as AutoPitch)),
      ...[NaN, undefined].map((mix) => (ctx: BaseAudioContext) => {
        const c = buildChain(ctx, [item('gain')], mix as number, env);
        c.setMix(NaN, NaN);
        return c;
      }),
      (ctx) => {
        const n = fx('gain')(ctx);
        n.set('gain', -6, NaN);
        n.sync!(NaN, 1);
        return n;
      },
      (ctx) => buildChain(ctx, [{ ...item('gain'), params: undefined as unknown as Params }], 1, env));
    outs.forEach(([o], i) => {
      expect(o!.every(Number.isFinite), `case ${i}`).toBe(true);
      expect(Math.max(...o!), `case ${i}`).toBeGreaterThan(0.1);
    });
  });
});

describe('graph upkeep', () => {
  test('every delay is a whole number of frames', async () => {
    for (const rate of [44100, 48000]) {
      const ctx = new OfflineAudioContext(2, 128, rate);
      await prepareWorklets(ctx);
      for (const e of effects) {
        const frames = e.create(ctx, {}, env).latency * rate;
        expect(Math.abs(frames - Math.round(frames)), `${e.id} at ${rate}: ${frames}`).toBeLessThan(1e-6);
      }
      // The Node audio library only ends a context's thread after rendering.
      await ctx.startRendering();
    }
    // One number for the delay and the report: the impulse stays one sample wide.
    let latency = 0;
    const [out] = await render([impulse(0.1)], (ctx) => { const n = fx('vibrato', { amount: 0 })(ctx); latency = Math.round(n.latency * SR); return n; });
    expect(out![0]![latency]).toBeCloseTo(1, 3);
  });

  test('two effects with the same id both work', async () => {
    const [out] = await render([samples(0.1, () => 0.1)], (ctx) => {
      const c = buildChain(ctx, [item('gain', { gain: 6 }, 'a'), item('gain', { gain: 14 }, 'a')], 1, env);
      expect(c.node('a')).toBeDefined();
      return c;
    });
    expect(out![0]!.at(-1)).toBeCloseTo(1, 3);
  });

  test('a replaced filter is let go completely', async () => {
    const ctx = new OfflineAudioContext(2, 128, SR);
    await prepareWorklets(ctx);
    const wired = new Set<AudioParam>();
    const real = { connect: AudioNode.prototype.connect, disconnect: AudioNode.prototype.disconnect } as unknown as Record<string, (...a: unknown[]) => unknown>;
    const spies = (['connect', 'disconnect'] as const).map((name) => vi.spyOn(AudioNode.prototype, name).mockImplementation(function (this: AudioNode, ...args: unknown[]) {
      if (args[0] instanceof AudioParam) wired[name === 'connect' ? 'add' : 'delete'](args[0]);
      return real[name]!.apply(this, args);
    } as never));
    const n = fx('auto-filter')(ctx);
    const before = wired.size;
    for (const type of ['hpf', 'bpf', 'lpf']) n.set('filterType', type);
    spies.forEach((s) => s.mockRestore());
    await ctx.startRendering();
    expect(before).toBeGreaterThan(0);
    expect(wired.size).toBe(before);
  });

  test('the compressor delay can be measured', async () => {
    const frames = await measureCompressorFrames(SR);
    const [out] = await render([samples(0.1, (_, i) => (i < 1000 ? 0 : 0.01))], fx('compressor', { threshold: 0, ratio: 1 }));
    expect(out![0]!.findIndex((v) => Math.abs(v) > 1e-4)).toBe(1000 + frames);
  });
});

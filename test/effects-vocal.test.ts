import { resolveObjectURL } from 'node:buffer';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { expect, test } from 'vitest';
import { buildChain } from '../src/effects/chain.ts';
import { random } from '../src/effects/kit.ts';
import { resolveParams } from '../src/effects/registry.ts';
import { compareMixes } from '../src/engine/compare.ts';
import { presets } from '../src/ui/dock/presets.ts';
import { bin, db, def, fx, near, render, samples, sine, SR } from './effects-helpers.ts';

const rms = (x: Float32Array, start = 0, end = x.length / SR) => {
  const data = x.subarray(Math.round(start * SR), Math.round(end * SR));
  return Math.sqrt(data.reduce((sum, v) => sum + v*v, 0) / data.length);
};
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const wave = (f: number, t: number) => Math.sin(2 * Math.PI * f * t);
const ids = ['noise-removal', 'vocal-harmonizer', 'vocoder', 'vocal-tune'];

test('steady fan, hum and hiss fall by the requested amount while voice bands stay clear', async () => {
  const rand = random(7);
  const tones = [190, 380, 760, 1520, 3040];
  const input = [1, 0.7].map((gain) => {
    let fan = 0;
    return samples(2, (t) => {
      fan = 0.92 * fan + rand() * 0.003;
      const voice = t >= 0.45 && t < 1.35 ? tones.reduce((sum, f, j) => sum + 0.18 / (1+j) * wave(f, t), 0) : 0;
      return gain * (voice + fan + 0.012 * wave(60, t) + rand() * 0.013);
    });
  });
  let lag = 0;
  const amounts = [0, 12, 24];
  const result = await render(input, ...amounts.map((amount) => (ctx: BaseAudioContext) => {
    const n = fx(ids[0]!, { amount })(ctx);
    lag = Math.round(n.latency * SR);
    return n;
  }));
  expect(lag).toBeGreaterThan(0);
  for (const [i, out] of result.entries()) for (const [c, ch] of out.entries()) {
    const x = input[c]!, y = ch.subarray(lag);
    if (!i) expect(y.every((v, k) => v === x[k])).toBe(true);
    const cuts = [0.2, 1.68].map((at) => db(rms(y, at, at+0.2) / rms(x, at, at+0.2)));
    const gains = tones.map((f) => db(bin(y, f, 0.6*SR, 1.2*SR) / bin(x, f, 0.6*SR, 1.2*SR)));
    near(cuts, cuts.map(() => -amounts[i]!), 2);
    near(gains, gains.map(() => 0), 1);
  }
});

test('each harmony part follows its scale or fixed interval and its own pan', async () => {
  const voice = sine(220, -14, 1);
  const nodes = [1, 2, 3, 4].map((n) => fx('vocal-harmonizer', {
    dry: 0, level1: 0, ['level'+n]: 1, ['interval'+n]: [2, -2, 7, -12][n-1]!, ['pan'+n]: n % 2 ? -1 : 1,
    ['spread'+n]: 0, ['mode'+n]: n > 2 ? 'fixed' : 'steps', tonic: '9', scale: n === 1 ? 'major' : 'minor',
  }));
  const result = await render([voice], ...nodes);
  for (const [i, out] of result.entries()) {
    const channel = out[i%2]!, target = hz([61, 53, 64, 45][i]!);
    expect(peak(out[1-i%2]!)).toBe(0);
    const power = bin(channel, target, SR/4);
    expect(power).toBeGreaterThan(500);
    expect(power).toBeGreaterThan(bin(channel, 220, SR/4));
    for (const cents of [-12, 12]) expect(power).toBeGreaterThan(bin(channel, target * 2 ** (cents / 1200), SR/4));
  }
});

test('a high vowel resonance stays in place when the harmony rises an octave', async () => {
  const vowel = samples(1, (t) => 0.16 * wave(200, t) + 0.12 * wave(2000, t));
  const [out] = await render([vowel], fx('vocal-harmonizer', { dry: 0, mode1: 'fixed', interval1: 12, level1: 1, spread1: 0 }));
  const power = (f: number) => bin(out![0]!, f, SR / 4);
  expect(power(400)).toBeGreaterThan(500);
  expect(power(2000)).toBeGreaterThan(500);
  expect(power(2000)).toBeGreaterThan(5 * power(4000));
});

test('the vocoder plays the requested chord, follows a sung pitch and releases in gaps', async () => {
  const rand = random(4);
  const voice = samples(2, (t) => t < 0.85 ? rand() * 0.16 : t > 1.15 ? wave(246.94, t) * 0.17 : 0);
  const settings = { noise: 0, sibilance: 0, release: 25, root: '2', chord: 'minor' };
  const [fixed, sung] = await render([voice], fx('vocoder', settings), fx('vocoder', { ...settings, mode: 'follow' }));
  const y = fixed![0]!;
  for (const note of [50, 53, 57]) {
    const power = bin(y, hz(note), SR/5, SR*0.8);
    expect(power).toBeGreaterThan(4 * bin(y, hz(note+1), SR/5, SR*0.8));
  }
  expect(db(rms(y, 1.05, 1.14) / rms(y, 0.4, 0.8))).toBeLessThan(-35);
  expect(bin(sung![0]!, 246.94, Math.round(SR*1.4))).toBeGreaterThan(10 * bin(sung![0]!, 220, Math.round(SR*1.4)));
});

function spoken() {
  const rand = random(41);
  let phase = 0;
  return samples(2, (t) => {
    const syllable = t * 3, u = syllable % 1;
    phase += (155 + 42 * Math.sin(7*t) + 20 * u) / SR;
    let v = 0;
    for (let j = 1; j <= 22; j++) v += wave(j, phase) * (1 + 2 * Math.exp(-((j-4)**2)/3) + Math.exp(-((j-12)**2)/8)) / j;
    return t < 0.18 || t > 1.91 ? 0 : (u < 0.14 ? 0.065 * rand() : 0.12 * v * Math.sin(Math.PI * u) ** 2);
  });
}

const audio = (channels: Float32Array[]) => {
  const b = new AudioBuffer({ numberOfChannels: channels.length, sampleRate: SR, length: channels[0]!.length });
  channels.forEach((ch, i) => b.getChannelData(i).set(ch));
  return b;
};

test('all vocal chains have valid settings, similar weighted loudness and headroom', async () => {
  const x = spoken(), reference = audio([x]);
  const vocals = presets.filter((p) => p.group === 'Vocals');
  expect(vocals.length).toBeGreaterThanOrEqual(12);
  const result = await render([x], ...vocals.map((p) => (ctx: BaseAudioContext) => {
    for (const { type, params } of p.effects) expect(resolveParams(def(type), params)).toMatchObject(params);
    return buildChain(ctx, p.effects.map((e, i) => ({ id: String(i), bypass: false, ...e })), p.fxMix, { bpm: 120 });
  }));
  for (const [i, out] of result.entries()) {
    const name = vocals[i]!.name;
    const { loudnessDifferenceDb } = await compareMixes(audio(out), reference);
    const top = Math.max(...out.map(peak));
    expect.soft(top, name).toBeLessThan(1);
    expect.soft(Math.abs(loudnessDifferenceDb), name).toBeLessThan(2);
  }
}, 30000);

test('silence stays silent on both channels', async () => {
  const result = await render([samples(0.25, () => 0)], ...ids.map((id) => fx(id)));
  for (const out of result) for (const channel of out) expect(peak(channel)).toBe(0);
});

test('a start inside a vowel and a later seek do not swallow it', async () => {
  const x = samples(2, (t) => 0.12 * wave(210, t) + 0.05 * wave(630, t) + 0.03 * wave(1470, t));
  const [out] = await render([x], (ctx) => {
    const node = fx('noise-removal')(ctx);
    node.sync!(0, 7.3);
    node.sync!(1, 53);
    return node;
  });
  for (const at of [0.12, 0.8, 1.12, 1.8]) for (const f of [210, 630, 1470]) {
    const power = (y: Float32Array) => bin(y, f, Math.round(SR*at), Math.round(SR*(at+0.1)));
    expect(Math.abs(db(power(out![0]!) / power(x))), String(f)).toBeLessThan(1);
  }
});

test('restarting the same vocoder phrase resets carrier phase and noise', async () => {
  const length = 128 * 300;
  const x = samples(2*length/SR, (_, i) => 0.1 * wave(220, (i % length) / SR));
  const [out] = await render([x], (ctx) => {
    const n = fx('vocoder', { noise: 0.2 })(ctx);
    n.sync!(0, 2);
    n.sync!(length / SR, 2);
    return n;
  });
  const y = out![0]!;
  expect(peak(y.subarray(length + 10000).map((v, i) => v - y[i + 10000]!))).toBeLessThan(1e-5);
});

test('automation and scheduled restarts are smooth and cancellable', async () => {
  const cases = [
    ['noise-removal', 'amount', 24], ['vocal-harmonizer', 'interval1', -7], ['vocoder', 'bands', 40],
    ['vocoder', 'formant', 9], ['vocal-tune', 'mix', 0],
  ] as const;
  const x = samples(1, (t) => 0.16 * wave(212, t) + 0.006 * wave(60, t));
  const outputs = await render([x], ...cases.flatMap(([id, key, value]) => [0, 1, 2].map((action) => (ctx: BaseAudioContext) => {
    const n = fx(id)(ctx);
    n.sync!(0, 1);
    if (action) {
      n.set(key, value, 0.4);
      n.sync!(0.7, 19.5);
      if (action === 1) n.cancel!(0.3);
    }
    return n;
  })));
  for (const [i, [id, key]] of cases.entries()) {
    const [plain, cancelled, changed] = outputs.slice(i*3, i*3+3).map((o) => o[0]!);
    expect(cancelled!.every((v, k) => v === plain![k]), id).toBe(true);
    expect.soft(peak(changed!.slice(SR/2, SR*0.65).map((v, k) => v - plain![k+SR/2]!)), key).toBeGreaterThan(0.0001);
    const corners = changed!.map((v, j, y) => v - 2*y[j-1]! + y[j-2]!);
    const corner = (from: number, to: number) => peak(corners.subarray(SR*from, SR*to));
    const normal = Math.max(corner(0.2, 0.38), corner(0.52, 0.69), corner(0.84, 0.98));
    expect.soft(Math.max(corner(0.39, 0.52), corner(0.69, 0.84)), key).toBeLessThan(Math.max(0.005, normal * 3));
  }
});

async function processors() {
  let source = '';
  await prepareWorklets({ audioWorklet: { addModule: async (url: string) => { source = await resolveObjectURL(url)!.text(); } } } as unknown as BaseAudioContext);
  type Processor = { process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, number[]>): boolean };
  const found = new Map<string, (new () => Processor) & { parameterDescriptors: { name: string; defaultValue: number }[] }>();
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(class { port = {}; }, (name: string, c: never) => found.set(name, c), SR);
  return found;
}

test('streaming the same stereo input in uneven blocks agrees with the offline noise processor', async () => {
  const rand = random(6);
  const input = [170, 370].map((f) => samples(0.75, (t) => 0.01 * rand() + (t > 0.22 ? 0.1 * wave(f, t) : 0)));
  const [offline] = await render(input, fx('noise-removal'));
  const Noise = (await processors()).get('ol-noise')!;
  const node = new Noise();
  const settings = Object.fromEntries(Noise.parameterDescriptors.map((p) => [p.name, [p.defaultValue]]));
  const live = input.map((ch) => new Float32Array(ch.length));
  for (let i = 0; i < input[0]!.length; i += 173) {
    Object.assign(globalThis, { currentFrame: i });
    const block = (x: Float32Array) => x.subarray(i, i+173);
    node.process([input.map(block)], [live.map(block)], settings);
  }
  live.forEach((ch, c) => expect(peak(ch.map((v, i) => v - offline![c]![i]!))).toBeLessThan(1e-7));
});

test('processor CPU per second of stereo sound, excluding graph and context setup', async () => {
  const found = await processors();
  const x = samples(1, (t) => 0.1 * wave(196, t) + 0.08 * wave(392, t));
  const blocks = Array.from({ length: Math.floor(SR/128) }, (_, i) => [[x.subarray(128*i, 128*i+128), x.subarray(128*i, 128*i+128)]]);
  const out = [[new Float32Array(128), new Float32Array(128)]];
  for (const name of ['ol-autopitch', 'ol-shift', 'ol-noise', 'ol-harmony', 'ol-vocoder']) {
    const Worklet = found.get(name)!, node = new Worklet();
    const settings = Object.fromEntries(Worklet.parameterDescriptors.map((p) => [p.name, [p.defaultValue]]));
    Object.assign(settings, { ratio: [1.5], scale: [2741], level2: [0.5], level3: [0.5], level4: [0.5], bands: [40], mode: [1] });
    const run = () => blocks.forEach((b, i) => { Object.assign(globalThis, { currentFrame: i * 128 }); node.process(b, out, settings); });
    run();
    const usage = process.threadCpuUsage ?? process.cpuUsage;
    const start = usage();
    for (let j = 0; j < 5; j++) run();
    const cpu = usage(start);
    const ms = (cpu.user + cpu.system) / 5000;
    console.log(name, ms.toFixed(1), 'ms/s');
    expect(ms, name).toBeLessThan(200);
    expect(peak(out[0]![0]!)).toBeGreaterThan(0);
  }
}, 15000);

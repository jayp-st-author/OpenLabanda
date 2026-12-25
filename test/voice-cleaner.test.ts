/** What the Voice Cleaner does, measured in a made-up room. */
import { expect, test } from 'vitest';
import { random } from '../src/effects/kit.ts';
import { SR, bin, db, fx, render, samples } from './effects-helpers.ts';
import { peak, rms, sing } from './tuning-kit.ts';

const BANDS = [125, 250, 500, 1000, 2000, 4000];
const LAG = 2048;
/** Loudness of an octave band: the sum over a comb of frequencies in it. */
function band(x: Float32Array, centre: number, from: number, to: number): number {
  const part = x.slice(Math.round(from * SR), Math.round(to * SR)).map((v, i, all) => v * Math.sin(Math.PI * i / all.length) ** 2);
  let sum = 0;
  for (let hz = centre / Math.SQRT2; hz < centre * Math.SQRT2; hz += Math.max(4, centre / 50)) sum += bin(part, hz) ** 2;
  return 10 * Math.log10(sum + 1e-12);
}
/** Two phrases of syllables with a consonant each, and a long pause after both. */
const PHRASES = [[0.2, 1.7], [2.7, 4.2]] as const;
function dryVoice(): Float32Array<ArrayBuffer> {
  const hiss = random(9), within = (t: number) => PHRASES.find(([a, b]) => t >= a && t < b);
  const vowels = sing(5.2, (t) => {
    const p = within(t), u = p ? (t - p[0]) % 0.3 : 0;
    return p && u > 0.05 && u < 0.24 ? 55 + [0, 4, 2, 7, 5][Math.floor((t - p[0]) / 0.3)]! + 0.2 * Math.sin(35 * t) : NaN;
  });
  return vowels.map((v, i) => { const p = within(i / SR); return v + (p && (i / SR - p[0]) % 0.3 < 0.05 ? 0.05 * hiss() : 0); });
}
/** Direct sound, a few early echoes and a tail of noise that rings for `seconds`, shorter in the treble. */
function inRoom(x: Float32Array, seconds: number, wet = 0.22): Float32Array<ArrayBuffer> {
  const out = x.slice() as Float32Array<ArrayBuffer>, noise = random(21);
  for (const [ms, g] of [[11, 0.35], [19, -0.28], [31, 0.22]] as const) for (let i = Math.round(ms * SR / 1000); i < x.length; i++) out[i]! += g * x[i - Math.round(ms * SR / 1000)]!;
  // Sparse, so that it is quick; dense enough to have no rhythm.
  for (let k = 0; k < 1400; k++) {
    const at = 0.025 + (noise() + 1) / 2 * seconds * 0.9, from = Math.round(at * SR), g = wet * noise() * 10 ** (-3 * at / seconds);
    for (let i = from; i < x.length; i++) out[i]! += g * x[i - from]!;
  }
  return out;
}

const voice = dryVoice();
const only = (part: string) => ({ amount: 1, noise: part === 'noise', echo: part === 'echo', tone: part === 'tone' });

test('room echo: the tail falls by at least 8 dB and what is sung stays', async () => {
  // A living room and a stairwell.
  for (const seconds of [0.5, 0.9]) {
    const wet = inRoom(voice, seconds);
    const [strong, usual] = (await render([wet], fx('voice-cleaner', only('echo')), fx('voice-cleaner', { noise: false, tone: false }))).map((o) => o[0]!.slice(LAG));
    // From 0.1 s after each phrase, while there is something left to hear.
    const tail = (y: Float32Array, end: number) => db(rms(y, end + 0.1, end + 0.1 + seconds * 0.5) / rms(wet, end + 0.1, end + 0.1 + seconds * 0.5));
    const fell = [strong!, usual!].map((y) => PHRASES.map(([, end]) => tail(y, end)));
    const kept = BANDS.map((hz) => band(strong!, hz, 2.7, 4.2) - band(wet, hz, 2.7, 4.2));
    console.log(`room of ${seconds} s: tail after both phrases ${fell.map((f) => f.map((v) => v.toFixed(1)).join(' / ')).join(' dB at full, ')} dB as usual; sung bands ${kept.map((v) => v.toFixed(1)).join(', ')} dB`);
    for (const f of fell) for (const v of f) expect.soft(v).toBeLessThan(-8);
    for (const [i, v] of kept.entries()) expect.soft(Math.abs(v), `${BANDS[i]} Hz in a room of ${seconds} s`).toBeLessThan(1.5);
  }
});

test('room echo: a dry recording keeps every band, and the attacks', async () => {
  const [out] = await render([voice], fx('voice-cleaner', only('echo')));
  const y = out![0]!.slice(LAG), off = BANDS.map((hz) => band(y, hz, 0.2, 4.2) - band(voice, hz, 0.2, 4.2));
  console.log(`dry: ${off.map((v) => v.toFixed(2)).join(', ')} dB`);
  for (const v of off) expect.soft(Math.abs(v)).toBeLessThan(1.5);
  for (let k = 0; k < 5; k++) expect.soft(Math.abs(db(rms(y, 2.7 + k * 0.3, 2.74 + k * 0.3) / rms(voice, 2.7 + k * 0.3, 2.74 + k * 0.3)))).toBeLessThan(1);
});

test('noise goes in the pauses and the voice stays', async () => {
  const hiss = random(5), x = voice.map((v) => v + 0.006 * hiss());
  const [out] = await render([x], fx('voice-cleaner', only('noise')));
  const y = out![0]!.slice(LAG);
  expect(db(rms(y, 4.6, 5) / rms(x, 4.6, 5))).toBeLessThan(-15);
  for (const hz of [250, 500, 1000]) expect(Math.abs(band(y, hz, 2.7, 4.2) - band(x, hz, 2.7, 4.2))).toBeLessThan(1.5);
});

test('tone: boom and harshness come down, a dull voice gets presence, a balanced one stays, rumble goes', async () => {
  // Bands of noise as loud as in a balanced voice, some of them changed.
  const tones = [125, 250, 500, 1000, 2000, 4000, 8000], balanced = [-4, 0, 0, -5, -9, -11, -15];
  const make = (change: Record<number, number>) => samples(4, (t) => tones.reduce((s, hz, i) => s + 0.12 * 10 ** ((balanced[i]! + (change[hz] ?? 0)) / 20) * Math.sin(2 * Math.PI * hz * t), 0.03 * Math.sin(2 * Math.PI * 30 * t)));
  const run = async (change: Record<number, number>) => {
    const x = make(change), [out] = await render([x], fx('voice-cleaner', only('tone')));
    return [30, ...tones].map((hz) => db(bin(out![0]!, hz, 3 * SR, 3.9 * SR) / bin(x, hz, 3 * SR, 3.9 * SR)));
  };
  const [even, boomy, harsh, dull] = await Promise.all([{}, { 125: 10 }, { 4000: 12 }, { 2000: -10, 4000: -10 }].map((c) => run(c as Record<number, number>)));
  for (const v of even!.slice(1)) expect.soft(Math.abs(v)).toBeLessThan(1.5);
  expect.soft(even![0]!).toBeLessThan(-15);
  expect.soft(boomy![1]!).toBeLessThan(-2);
  expect.soft(harsh![6]!).toBeLessThan(-3);
  expect.soft(dull![5]!).toBeGreaterThan(1.5);
});

test('a passage sounds the same wherever playback came from, whatever the block it falls on', async () => {
  const passage = inRoom(voice, 0.5).slice(0, SR), n = 128 * 200, hiss = random(4);
  const loud = samples(n / SR, (t) => 0.3 * Math.sin(2 * Math.PI * 300 * t) * Math.exp(-6 * (t % 0.25)) + 0.02 * hiss()), quiet = samples(n / SR, () => 0.001 * hiss());
  // Frames are due every 512, so only one of these has one in its first block.
  for (const block of [0, 1, 2, 3]) {
    const [[a], [b]] = await Promise.all([loud, quiet].map(async (before) => {
      const x = new Float32Array(n + passage.length);
      x.set(before); x.set(passage, n);
      return (await render([x], (ctx) => {
        const node = fx('voice-cleaner', { amount: 1 })(ctx);
        node.sync!(0, 20);
        node.sync!(n / SR, (512 * 100 + 128 * block) / SR);
        return node;
      }))[0]!;
    })) as [Float32Array[], Float32Array[]];
    // Once the last window with sound from before the jump has gone by.
    const from = n + 2 * LAG;
    expect(rms(a!.slice(from))).toBeGreaterThan(0.005);
    expect.soft(peak(a!.slice(from).map((v, i) => v - b![from + i]!)), `block ${block}`).toBeLessThan(1e-6);
  }
});

test('silence stays silent, and with every part or the amount off it is the same sound, later', async () => {
  const x = voice.slice(0, SR), off = { noise: false, echo: false, tone: false };
  const [none, still] = await render([x], fx('voice-cleaner', off), fx('voice-cleaner', { amount: 0 }));
  for (const y of [none!, still!]) expect(y[0]!.slice(LAG).every((v, i) => v === x[i])).toBe(true);
  const [silent] = await render([samples(0.5, () => 0)], fx('voice-cleaner'));
  expect(peak(silent![0]!)).toBe(0);
});

import { expect, test } from 'vitest';
import type { SamplerPad } from '../src/model/types.ts';
import { defaultInstrumentParams, fallbackInstrument, instrumentById, instruments, matchImported } from '../src/instruments/registry.ts';
import type { InstrumentNode } from '../src/instruments/types.ts';
import { RATE, cents, cut, db, each, jump, peak, probe, render, rms, type Sound } from './instruments-render.ts';

const kits = instruments.filter((i) => i.category === 'drums');
const get = (id: string) => instrumentById(id)!;
const first = (x: Float32Array, over = 1e-6) => x.findIndex((v) => Math.abs(v) > over);

// --- Drum kits ---

test('at least 8 kits of 16 named pads, each with the basic General MIDI drums', () => {
  expect(kits.length).toBeGreaterThanOrEqual(8);
  for (const k of kits) {
    expect(k.pads).toHaveLength(16);
    expect(k.pads!.map((p) => p.pitch)).toEqual(expect.arrayContaining([36, 38, 42, 46]));
    expect(k.pads!.every((p) => p.name)).toBe(true);
  }
});

test('every pad of every kit sounds, stays below full scale and ends', async () => {
  const quiet = await each(kits, async (kit) => {
    const at = (i: number) => 0.1 + i * 0.25;
    const s = await render(kit, at(18), (n) => kit.pads!.forEach((p, i) => n.play(p.pitch, 1, at(i), 0.1)), { params: { length: 0.3 } });
    expect(peak(s)).toBeLessThan(0.99);
    expect(peak(cut(s, at(17.5), at(18)))).toBeLessThan(1e-4);
    return kit.pads!.flatMap((p, i) => {
      const before = i ? peak(cut(s, at(i) - 0.03, at(i) - 0.001)) : 0;
      return peak(cut(s, at(i), at(i) + 0.1)) > Math.max(0.03, before * 1.5) ? [] : [`${kit.id} ${p.name}`];
    });
  });
  expect(quiet.flat()).toEqual([]);
});

test('a closed hat cuts an open one, and only then', async () => {
  const drops = await each(kits, async (kit) => {
    const [open, choked] = await Promise.all([false, true].map((closed) => render(kit, 0.6, (n) => {
      n.play(46, 1, 0.05, 0.1);
      if (closed) n.play(42, 0.02, 0.12, 0.1);
    })));
    return [db(rms(cut(open!, 0.14, 0.18))), db(rms(cut(choked!, 0.14, 0.18)))] as const;
  });
  for (const [open, choked] of drops) { expect(open).toBeGreaterThan(-60); expect(open - choked).toBeGreaterThan(25); }
});

test('a key let go, written down as the softest hit, lets a hat ring on', async () => {
  for (const pitch of [44, 46]) {
    const [alone, followed] = await Promise.all([false, true].map((soft) => render(get('studio-kit'), 0.4, (n) => {
      n.play(pitch, 100 / 127, 0.05, 0.1);
      if (soft) n.play(pitch, 1 / 127, 0.13, 0.1);
    })));
    expect(Math.abs(db(rms(cut(followed!, 0.15, 0.19)) / rms(cut(alone!, 0.15, 0.19))))).toBeLessThan(0.5);
  }
});

test('notes a kit has no pad for play the nearest drum', async () => {
  const [a, b] = await Promise.all([35, 36].map((p) => render(get('club-kit'), 0.3, (n) => n.play(p, 0.8, 0.01, 0.1))));
  expect(a![0]).toEqual(b![0]);
});

/** The largest difference between a sound and the sum of others. */
const apart = (whole: Sound, parts: Sound[]) => whole[0].reduce((a, v, i) => Math.max(a, Math.abs(v - parts.reduce((sum, p) => sum + p[0][i]!, 0))), 0);

test('drums ring on under later hits, and through a fast roll', async () => {
  const play = (id: string, notes: [number, number, number][]) => render(get(id), 1.2, (n) => notes.forEach(([p, v, at]) => n.play(p, v, at, 0.1)));
  const together = async (id: string, notes: [number, number, number][]) => {
    const [whole, ...parts] = await Promise.all([play(id, notes), ...notes.map((n) => play(id, [n]))]);
    expect(peak(cut(parts[0]!, 0.6, 0.7))).toBeGreaterThan(0.001);
    return apart(whole!, parts);
  };
  expect(await together('studio-kit', [[49, 1, 0.05], [42, 0.1, 0.5]])).toBeLessThan(1e-4);
  expect(await together('studio-kit', [0, 1, 2, 3, 4, 5].map((i) => [41, 0.25, 0.3 + i * 0.06]))).toBeLessThan(1e-4);
});

/** How much quieter a sound is later on, in dB: from its first 60 ms to 30 ms further along. */
const fall = async (id: string, pitch: number, at: number, length = 2) => {
  const s = await render(get(id), at + 0.2, (n) => n.play(pitch, 0.8, 0.01, length));
  return db(rms(cut(s, 0.01, 0.07)) / rms(cut(s, 0.01 + at, 0.04 + at)));
};

// Bounds between what these sounds did when they died away too soon and what real recordings of their kind do.
test.each([
  ['house-kit kick', 'house-kit', 36, 0.12, 4], ['dusty-kit kick', 'dusty-kit', 36, 0.12, 10], ['dusty-kit low tom', 'dusty-kit', 41, 0.3, 18], ['dusty-kit closed hat', 'dusty-kit', 42, 0.06, 36], ['rock-kit closed hat', 'rock-kit', 42, 0.06, 33], ['studio-kit closed hat', 'studio-kit', 42, 0.06, 25],
  ['808', 'boom-bass', 36, 1.2, 6], ['pizzicato', 'pizzicato', 60, 0.4, 20],
])('%s keeps its body', async (_, id, pitch, at, most) => {
  expect(await fall(id, pitch, at)).toBeLessThan(most);
});

test.each([['boom-bass', 36, 4, -36], ['synth-bass', 36, 8, -36], ['tine-piano', 60, 3, -20]])('%s keeps its overtones while a note is held', async (id, pitch, harmonic, least) => {
  const s = await render(get(id), 1.2, (n) => n.play(pitch, 0.8, 0.01, 1.1));
  const hz = 440 * 2 ** ((pitch - 69) / 12) * harmonic;
  expect(db(probe(s[0], hz, 0.7 * RATE, 0.4 * RATE).level / rms(cut(s, 0.7, 1.1)))).toBeGreaterThan(least);
});

test.each([[38, 0.3], [48, 0.3], [60, 0.8]])('the electric piano keeps its own pitch under the overtones: note %i at %f', async (pitch, velocity) => {
  const s = await render(get('tine-piano'), 1.6, (n) => n.play(pitch, velocity, 0.01, 1.5)), hz = 440 * 2 ** ((pitch - 69) / 12);
  for (const at of [0.02, 0.2, 0.5, 1.2]) {
    const [first, second] = [1, 2].map((h) => probe(s[0], hz * h, Math.round(at * RATE), Math.round((8 / hz) * RATE)).level);
    expect(db(first! / second!)).toBeGreaterThan(-6);
  }
});

// --- Sampler ---

const tone = (hz: number, seconds: number, rate = RATE) => {
  const b = new AudioBuffer({ length: seconds * rate, sampleRate: rate, numberOfChannels: 1 });
  b.copyToChannel(Float32Array.from({ length: b.length }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate)), 0);
  return b;
};
const pad = (over: Partial<SamplerPad>): SamplerPad =>
  ({ pitch: 60, name: 'a', assetId: 'a', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true, ...over });
const sampler = get('sampler');

test('sampler pads: tuning, length, gain, pan and the sample\'s own rate', async () => {
  const audio = { a: tone(440, 2), b: tone(440, 2, 22050) };
  const play = (p: Partial<SamplerPad>) => render(sampler, 1.2, (n) => n.play(60, 1, 0.1, 0.05), { pads: [pad(p)], audio });
  const [plain, up, other, short, panned] = await Promise.all([play({}), play({ tune: 7 }), play({ assetId: 'b' }), play({ length: 0.3, gain: 0.5 }), play({ pan: -1 })]);
  const from = (s: typeof plain) => cut(s, 0.1, 1.2);
  expect(first(plain[0])).toBe(4411); // sin(0) = 0 at the start itself
  expect(peak(plain)).toBeCloseTo(0.5, 2);
  expect(Math.abs(cents(from(plain), 440))).toBeLessThan(1);
  expect(Math.abs(cents(from(up), 440 * 2 ** (7 / 12)))).toBeLessThan(1);
  expect(Math.abs(cents(from(other), 440))).toBeLessThan(1);
  expect(peak(short)).toBeCloseTo(0.25, 2);
  expect(short[0].findLastIndex((v) => Math.abs(v) > 1e-5) / RATE).toBeCloseTo(0.4, 2);
  expect(peak([panned[1], panned[1]])).toBe(0);
});

test('sampler pads: the offset starts at the right sample', async () => {
  const b = new AudioBuffer({ length: RATE, sampleRate: RATE, numberOfChannels: 2 });
  b.copyToChannel(Float32Array.from({ length: RATE }, (_, i) => (i === 22050 + 100 ? 1 : 0)), 1);
  const s = await render(sampler, 0.5, (n) => n.play(60, 1, 0.1, 0.05), { pads: [pad({ offset: 0.5 })], audio: { a: b } });
  expect(s[1].findIndex((v) => v > 0.5)).toBe(4410 + 100);
  expect(peak([s[0], s[0]])).toBe(0);
});

test('sampler pads: gated pads stop with the key, one-shots play on, choke groups cut', async () => {
  const audio = { a: tone(440, 1) };
  const pads = [pad({ oneShot: false }), pad({ pitch: 61 }), pad({ pitch: 62, chokeGroup: 2 }), pad({ pitch: 63, chokeGroup: 2, gain: 0 })];
  const play = (...notes: [number, number][]) => render(sampler, 0.8, (n) => notes.forEach(([p, at]) => n.play(p, 1, at, 0.2)), { pads, audio });
  const [gated, shot, cutOff, unknown] = await Promise.all([play([60, 0]), play([61, 0]), play([62, 0], [63, 0.3]), play([99, 0])]);
  expect(peak(cut(gated, 0.3, 0.8))).toBe(0);
  expect(peak(cut(shot, 0.3, 0.8))).toBeCloseTo(0.5, 2);
  expect(peak(cut(cutOff, 0.2, 0.3))).toBeCloseTo(0.5, 2);
  expect(peak(cut(cutOff, 0.32, 0.8))).toBe(0);
  expect(jump(cutOff)).toBeLessThan(0.05);
  expect(peak(unknown)).toBe(0);
});

test('sampler pads: one-shots ring over each other, and stopAll still ends them', async () => {
  const audio = { a: tone(440, 1), b: tone(550, 1) }, pads = [pad({ gain: 0.4 }), pad({ pitch: 61, assetId: 'b', gain: 0.4 })];
  const play = (...notes: [number, number][]) => render(sampler, 0.8, (n) => notes.forEach(([p, at]) => n.play(p, 1, at, 0.1)), { pads, audio });
  const [both, a, b] = await Promise.all([play([60, 0], [61, 0.3]), play([60, 0]), play([61, 0.3])]);
  expect(apart(both, [a, b])).toBeLessThan(1e-4);
  const stopped = await render(sampler, 0.8, (n) => {
    n.play(60, 1, 0, 0.1);
    const ctx = n.output.context as OfflineAudioContext;
    void ctx.suspend(0.3).then(() => { n.stopAll(); return ctx.resume(); });
  }, { pads, audio });
  expect(peak(cut(stopped, 0.2, 0.3))).toBeGreaterThan(0.1);
  expect(peak(cut(stopped, 0.35, 0.8))).toBe(0);
});

test('sampler keys: one pad across the keyboard, from its root note', async () => {
  const s = await render(sampler, 1.2, (n) => n.play(72, 1, 0, 1.1), { params: { mode: 'keys', pad: 60 }, pads: [pad({ pitch: 36 }), pad({ assetId: 'b' })], audio: { a: tone(300, 3), b: tone(220, 3) } });
  expect(Math.abs(cents(s, 440))).toBeLessThan(1);
});

/** Something with no repeats in it, so that every place in it can be told. */
const wander = (seconds: number, level = 0.5) => {
  const b = new AudioBuffer({ length: Math.round(seconds * RATE), sampleRate: RATE, numberOfChannels: 1 });
  let [seed, y] = [7, 0];
  b.copyToChannel(Float32Array.from({ length: b.length }, () => { seed = (seed * 16807) % 2147483647; return y = 0.9 * y + 0.1 * level * (seed / 1073741823.5 - 1); }), 0);
  return b;
};
/** How far one stretch of the output is from what it should be. */
const off = (out: Float32Array, at: number, want: Float32Array) => want.reduce((m, v, i) => Math.max(m, Math.abs(out[at + i]! - v)), 0);

test('sampler pads: one without any of the later settings plays its sound sample for sample', async () => {
  const a = wander(0.5), x = a.getChannelData(0).slice();
  const s = await render(sampler, 0.6, (n) => n.play(60, 1, 0, 0.05), { pads: [pad({})], audio: { a } });
  expect(off(s[0], 0, x.subarray(0, 0.49 * RATE))).toBe(0);
  expect(off(s[1], 0, s[0])).toBe(0);
  expect(peak(cut(s, 0.5, 0.6))).toBe(0);
});

test('sampler pads: reversed, the part is played from its end to its start', async () => {
  const a = wander(0.5), x = a.getChannelData(0).slice(), half = RATE / 10;
  const s = await render(sampler, 0.6, (n) => n.play(60, 1, 0, 0.05), { pads: [pad({ reversed: true, offset: 0.1, length: 0.2 })], audio: { a } });
  const part = x.slice(0.1 * RATE, 0.3 * RATE).reverse();
  // The first and last moments fade, as they do forwards when the part is cut out of a longer sound.
  expect(off(s[0], 100, part.subarray(100, half))).toBeLessThan(1e-6);
  expect(off(s[0], half, part.subarray(half, part.length - 100))).toBeLessThan(1e-6);
  expect(peak(cut(s, 0.2, 0.6))).toBe(0);
});

// A quarter of a wave too long, so that the end and the start of the part don't meet.
const ROUND = 0.1 + 0.25 / 440;
test.each([
  ['sound before the part', { offset: 0.05, length: ROUND }, 1], ['sound only after it', { length: ROUND }, 1], ['the whole sound', {}, ROUND],
  ['a part played backwards', { offset: 0.05, length: ROUND, reversed: true }, 1],
])('sampler pads: a loop goes round without a click, until the key is let go: %s', async (_, part, seconds) => {
  const play = (over: Partial<SamplerPad>, held = 1) => render(sampler, 1.4, (n) => n.play(60, 1, 0, held), { pads: [pad({ oneShot: false, loop: true, ...part, ...over })], audio: { a: tone(440, seconds) } });
  const [s, once, whole] = await Promise.all([play({}), play({ loop: false }), play({ oneShot: true })]);
  // A step of the wave itself is 0.031; without a crossfade the seam is one of 0.5. Fading out and in takes a millisecond.
  expect(jump(cut(s, 0.01, 1))).toBeLessThan('offset' in part || 'length' in part ? 0.045 : 0.06);
  for (const at of [0.2, 0.5, 0.9]) expect(rms(cut(s, at, at + 0.1))).toBeGreaterThan(0.3);
  // Every round lasts as long as the part, so that it stays in time.
  const next = Math.round(ROUND * RATE);
  const [a, b] = [s[0].subarray(0.3 * RATE, 0.4 * RATE), s[0].subarray(0.3 * RATE + next, 0.4 * RATE + next)];
  expect(off(b, 0, a)).toBeLessThan(0.02);
  expect(peak(cut(s, 1.1, 1.4))).toBe(0);
  expect(peak(cut(once, 0.11, 1.4))).toBe(0);
  // One that plays to the end would never stop, so there it doesn't loop.
  expect(peak(cut(whole, 0.11, 1.4))).toBe(0);
});

test('sampler pads: normalised, the loudest moment of the part is as loud as a pad can be and the sound stays as it was', async () => {
  const a = wander(1, 0.05);
  a.getChannelData(0)[30000] = 0.4;
  const before = a.getChannelData(0).slice();
  const play = (p: Partial<SamplerPad>) => render(sampler, 1, (n) => n.play(60, 1, 0, 0.9), { pads: [pad({ normalised: true, ...p }), pad({ pitch: 61 })], audio: { a } });
  const [all, part, half] = await Promise.all([play({}), play({ length: 0.5 }), play({ gain: 0.5 })]);
  // The one loud sample is outside the shorter part.
  for (const [s, level] of [[all, 0.8], [part, 0.8], [half, 0.4]] as const) expect(peak(s)).toBeCloseTo(level, 3);
  expect(off(a.getChannelData(0), 0, before)).toBe(0);
});

test('sampler pads: normalised too when the sound arrives after the sampler was made', async () => {
  const audio: Record<string, AudioBuffer> = {};
  const s = await render(sampler, 0.6, (n) => { audio.a = tone(440, 0.5); n.play(60, 1, 0.1, 0.05); }, { pads: [pad({ normalised: true })], audio });
  expect(peak(s)).toBeCloseTo(0.8, 2);
});

test('sampler pads: attack, release and tone of its own, and the shared ones for the others', async () => {
  const audio = { a: tone(4000, 2) }, own = { attack: 0.3, release: 0.4, tone: 800 };
  const play = (pitch: number, params = {}) => render(sampler, 1.2, (n) => n.play(pitch, 1, 0, 0.6), { pads: [pad({ oneShot: false, ...own }), pad({ pitch: 61, oneShot: false })], audio, params });
  const [mine, plain, shared, both] = await Promise.all([play(60), play(61), play(61, own), play(60, { attack: 0.01, release: 0.01, tone: 5000 })]);
  expect(peak(cut(plain, 0, 0.05))).toBeGreaterThan(0.45);
  expect(peak(cut(plain, 0.7, 1.2))).toBe(0);
  // One pad with settings of its own sounds like all pads with those.
  for (const other of [shared, both]) expect(off(mine[0], 0, other[0])).toBeLessThan(1e-6);
  expect(db(rms(cut(plain, 0.4, 0.6)) / rms(cut(mine, 0.4, 0.6)))).toBeGreaterThan(20);
  expect(rms(cut(mine, 0, 0.05))).toBeLessThan(0.3 * rms(cut(mine, 0.4, 0.6)));
  expect(peak(cut(mine, 0.7, 0.75))).toBeGreaterThan(0.001);
});

test('sampler keys: loop, reverse and normalise as on a pad, also for one that plays to the end by itself', async () => {
  const audio = { a: wander(0.3, 0.1) }, more = { loop: true, reversed: true, normalised: true, offset: 0.05, length: 0.1 };
  const play = (oneShot: boolean, params: object) => render(sampler, 1, (n) => n.play(60, 1, 0, 0.8), { pads: [pad({ ...more, oneShot })], audio, params: { ...params } });
  const [keys, pads] = await Promise.all([play(true, { mode: 'keys', pad: 60 }), play(false, {})]);
  expect(off(keys[0], 0, pads[0])).toBeLessThan(1e-6);
  expect(rms(cut(keys, 0.6, 0.8))).toBeGreaterThan(0.1);
  expect(peak(cut(keys, 0.9, 1))).toBe(0);
});

// --- Playing ---

test('two renders are identical, for every engine', async () => {
  const same = await each(['grand-piano', 'tine-piano', 'string-ensemble', 'nylon-guitar', 'rock-organ', 'dusty-kit'], async (id) => {
    const run = () => render(get(id), 1, (n) => [48, 60, 64, 60].forEach((p, i) => n.play(p, 0.7, 0.05 + i * 0.2, 0.3)));
    const [a, b] = await Promise.all([run(), run()]);
    return a[0].every((v, i) => v === b[0][i]) && a[1].every((v, i) => v === b[1][i]) && peak(a) > 0.01;
  });
  expect(same).toEqual(same.map(() => true));
});

test('the order of play calls does not matter, and back-to-back notes both sound', async () => {
  const notes: [number, number][] = [[60, 0.1], [60, 0.3], [60, 0.5], [67, 0.3]];
  const run = (list: typeof notes) => render(get('square-lead'), 0.8, (n) => list.forEach(([p, at]) => n.play(p, 0.8, at, 0.2)));
  const [a, b] = await Promise.all([run(notes), run([...notes].reverse())]);
  expect(a[0]).toEqual(b[0]);
  for (const at of [0.2, 0.4, 0.6]) expect(rms(cut(a, at, at + 0.08))).toBeGreaterThan(0.02);
});

test('a held note lasts until it is released, even by a very late or early call', async () => {
  const s = await render(get('drawbar-organ'), 1.5, (n) => {
    const off = n.play(60, 0.8, 0.1, null);
    off(0.6); off(0.9);
    n.play(72, 0.8, 1, 0.4)(1.2);
  });
  expect(rms(cut(s, 0.4, 0.6))).toBeGreaterThan(0.01);
  expect(peak(cut(s, 0.75, 0.99))).toBeLessThan(1e-4);
  expect(rms(cut(s, 1.05, 1.2))).toBeGreaterThan(0.01);
  expect(peak(cut(s, 1.35, 1.5))).toBeLessThan(1e-4);
});

test('stopAll silences ringing, held and queued notes without a click', async () => {
  const s = await render(get('warm-pad'), 0.5, (n) => {
    n.play(60, 1, 0, null);
    n.play(64, 1, 0.2, 0.2);
    n.stopAll();
    n.play(48, 0.02, 0.4, 0.1);
  });
  expect(peak(cut(s, 0.03, 0.4))).toBe(0);
});

test('more notes than voices steals without clicks', async () => {
  const s = await render(get('soft-lead'), 1.6, (n) => { for (let i = 0; i < 60; i++) n.play(40 + (i % 40), 0.5, 0.05 + i * 0.02, i % 3 ? null : 1); });
  const steady = jump(cut(s, 0.3, 0.45));
  expect(peak(s)).toBeLessThan(0.99);
  expect(jump(s)).toBeLessThan(steady * 3);
});

test('with every voice busy, a note may start just where others end', async () => {
  // Pure tones without randomness, so a missing note can't hide.
  const extra = { params: { mode: 'keys', pad: 60 }, pads: [pad({})], audio: { a: tone(261.63, 3) } };
  const pitches = Array.from({ length: 24 }, (_, i) => 48 + i);
  const chord = (n: InstrumentNode, at: number) => pitches.forEach((p) => n.play(p, 0.1, at, 0.5));
  const held = (n: InstrumentNode) => pitches.slice(1).forEach((p) => n.play(p, 0.1, 0.05, null));
  const [after, alone, full, keys, high] = await Promise.all([
    (n: InstrumentNode) => { chord(n, 0.05); chord(n, 0.55); },
    (n: InstrumentNode) => chord(n, 0.55),
    // The key that is ending gives up its voice, not the one held longest.
    (n: InstrumentNode) => { held(n); n.play(48, 0.1, 0.1, 0.45); n.play(84, 0.1, 0.55, 0.5); },
    held,
    (n: InstrumentNode) => n.play(84, 0.1, 0.55, 0.5),
  ].map(async (score) => cut(await render(sampler, 1.05, score, extra), 0.65, 1.05)));
  expect(peak(alone!)).toBeGreaterThan(0.05);
  expect(apart(after!, [alone!])).toBeLessThan(1e-4);
  expect(apart(full!, [keys!, high!])).toBeLessThan(1e-4);
});

test('input that is not a number is ignored, and pitches between keys are rounded once', async () => {
  const s = await render(get('saw-lead'), 0.3, (n) => {
    n.play(NaN, 1, 0, 0.1); n.play(60, 1, NaN, 0.1); n.play(60, 1, Infinity, 0.1); n.play(60, NaN, 0, 0.1); n.play(60, 1, 0, NaN);
    n.set('bend', Infinity); n.set('bend', NaN);
  });
  expect(peak(s)).toBe(0);
  const audio = { a: tone(440, 1) }, pads = [pad({ pitch: 60, oneShot: false })];
  for (const [def, pitch] of [[get('saw-lead'), 60], [sampler, 60], [get('club-kit'), 36]] as const) {
    const [whole, between] = await Promise.all([pitch, pitch + 0.3].map((p) => render(def, 0.4, (n) => { n.play(p, 0.8, 0, null)(NaN); n.play(p, 0.8, 0.1, 0.1); }, { pads, audio })));
    expect(peak(whole!)).toBeGreaterThan(0.01);
    expect(between![0]).toEqual(whole![0]);
  }
});

test('a plucked string starts clean, whatever its buffer held before', async () => {
  // Bent down, the string reads a little further back than its pluck was written.
  const after = (velocity: number) => render(get('harp'), 1.9, (n) => {
    n.set('release', 0.05); n.set('bend', -12);
    n.play(52, velocity, 0, 0.3); n.play(64, 0.8, 1.4, 0.4);
  });
  const [soft, hard] = await Promise.all([after(0.3), after(1)]);
  expect(peak(cut(hard, 1.4, 1.9))).toBeGreaterThan(0.01);
  expect(apart(cut(hard, 1.4, 1.9), [cut(soft, 1.4, 1.9)])).toBeLessThan(1e-3);
});

test('overlapping notes slide on a glide bass; a chord does not', async () => {
  const play = (gap: number) => render(get('boom-bass'), 1.4, (n) => { n.play(48, 0.8, 0.05, 1.2); n.play(55, 0.8, 0.05 + gap, 1); });
  const [slide, chord] = await Promise.all([play(0.2), play(0)]);
  const level = (s: typeof slide, pitch: number) => probe(s[0], 440 * 2 ** ((pitch - 69) / 12), Math.floor(0.6 * RATE), Math.floor(0.4 * RATE)).level;
  expect(db(level(slide, 55) / level(slide, 48))).toBeGreaterThan(20);
  expect(Math.abs(db(level(chord, 55) / level(chord, 48)))).toBeLessThan(6);
});

test('knobs and the pitch wheel reach the sound', async () => {
  const [plain, dark, bent] = await Promise.all([
    render(get('saw-lead'), 1.2, (n) => n.play(57, 0.8, 0, 1.1)),
    render(get('saw-lead'), 1.2, (n) => { n.set('cutoff', 200); n.play(57, 0.8, 0, 1.1); }),
    render(get('soft-lead'), 1.2, (n) => { n.set('bend', 2); n.play(57, 0.8, 0, 1.1); }),
  ]);
  expect(jump(plain) / jump(dark)).toBeGreaterThan(3);
  expect(Math.abs(cents(bent, 220 * 2 ** (2 / 12)))).toBeLessThan(10);
});

// --- Registry ---

test('ids are unique, defaults are in range and names are neutral', () => {
  expect(new Set(instruments.map((i) => i.id)).size).toBe(instruments.length);
  for (const i of instruments) {
    const values = defaultInstrumentParams(i);
    for (const p of i.params) if (p.type === 'number') {
      expect(values[p.key], `${i.id} ${p.key}`).toBeGreaterThanOrEqual(p.min);
      expect(values[p.key], `${i.id} ${p.key}`).toBeLessThanOrEqual(p.max);
    }
    const shown = [i.id, i.name, ...i.params.map((p) => p.label), ...(i.pads ?? []).map((p) => p.name)].join(' ');
    expect(shown).not.toMatch(/\d{3}|bandlab|roland|moog|korg|yamaha|casio|rhodes|wurli|hammond|leslie|hohner|clavinet|melodica|mellotron|steinway|fender|gibson|stratocaster|telecaster|reese|serum|juno|dx7/i);
  }
  expect(fallbackInstrument('drums').category).toBe('drums');
  expect(fallbackInstrument('instrument').id).toBe('grand-piano');
});

test.each([
  ['Grand Piano', 'piano', 'grand-piano'], ['Deep 808', 'synth-bass', 'boom-bass'], ['Warm Strings', 'strings', 'warm-strings'],
  ['Trap Kit', 'drum-machine', 'trap-kit'], ['acoustic-nylon-guitar', 'guitars', 'nylon-guitar'], ['Electric Guitar Clean', 'guitars', 'clean-guitar'],
  ['808 Kit', 'creators-kit', 'boom-kit'], ['Atlanta Hip Hop', 'drum-machine', 'trap-kit'], ['Lo-Fi Drums', '', 'dusty-kit'], ['Synth Bass 1', 'bass', 'synth-bass'], ['Upright Bass', 'bass', 'upright-bass'],
  ['Church Organ', 'synth-keys', 'pipe-organ'], ['Supersaw', 'synth-leads', 'stacked-lead'], ['Steel Drums', '', 'steel-pan'], ['Electric Piano', 'piano', 'tine-piano'],
  ['Garage Kit', '', 'house-kit'], ['UK Garage Drums', '', 'house-kit'], ['Organic Pad', '', 'warm-pad'], ['Warm Tones Pad', '', 'warm-pad'],
  ['Growl Sax', '', 'reed-lead'], ['Growl Bass', '', 'detuned-bass'], ['Clav', '', 'funk-keys'], ['English Horn', '', 'clarinet'], ['Orchestral Harp', '', 'harp'], ['Finnish Kantele', 'strings', 'zither'],
  ['Alto Sax', '', 'reed-lead'], ['Pizzicato Strings', 'strings', 'pizzicato'], ['StringEnsemble', '', 'string-ensemble'], ['Distortion Guitar', 'guitars', 'drive-guitar'],
])('matches %s (%s) to %s', (name, type, id) => {
  expect(matchImported(name, type)).toEqual({ id, confident: true });
});

test('every sound of ours is matched by its own name', () => {
  const ours = instruments.filter((i) => i.category !== 'sampler');
  expect(ours.filter((i) => { const m = matchImported(i.name, ''); return m.id !== i.id || !m.confident; }).map((i) => `${i.name} -> ${matchImported(i.name, '').id}`)).toEqual([]);
});

test.each(['Organic Keys', 'Bones Lead', 'Platinum Kit', 'Rocket Kit', 'Celestial Keys', 'Entrance Lead', 'Thorn Lead', 'Electronic Kit'])('"%s" only contains another word: no confidence', (name) => {
  expect(matchImported(name, '').confident).toBe(false);
});

test('unknown names fall back to the track type, without confidence', () => {
  const by = (type: string) => matchImported('Zorblax', type);
  expect(['piano', 'synth-bass', 'synth-leads', 'synth-pads', 'synth-keys', 'guitars', 'bass', 'strings', 'drum-machine', 'creators-kit', ''].map((t) => by(t).id))
    .toEqual(['grand-piano', 'synth-bass', 'saw-lead', 'warm-pad', 'synth-keys', 'steel-guitar', 'synth-bass', 'string-ensemble', 'studio-kit', 'studio-kit', 'grand-piano']);
  expect(by('synth-pads').confident).toBe(false);
});

test('every id the matcher can answer exists', async () => {
  const { rules, typeRules } = await import('../src/instruments/match.ts');
  expect([...rules.melodic, ...rules.kits, ...typeRules].map((r) => r[1]).filter((id) => !instrumentById(id))).toEqual([]);
});

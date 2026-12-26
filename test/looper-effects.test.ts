/** The live effects of the Looper, rendered for real, and the automation that a recording makes of them. */
import { describe, expect, it, vi } from 'vitest';
import { FakeDb, openFake } from './fake-db.ts';
import { brightness, cut, db, peak, RATE, rms, type Sound } from './instruments-render.ts';
import { type Change, effectsPlayed, filterAt, gateAt, type Held, LooperEffects, NOTHING, RATES } from '../src/engine/looper-effects.ts';
import { renderProject } from '../src/engine/offline.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { automationAt, newProject, newTrack } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';

vi.stubGlobal('indexedDB', openFake(new FakeDb()));
const { audio } = await import('../src/ui/session.ts');

const SECONDS = 5;
/** At 120 bpm: a beat is half a second, an eighth a quarter. */
const BPM = 120, EIGHTH = 0.25;
type Wave = (i: number) => number;
let seed = 1;
const noise: Wave = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 - 0.5; };
/** Rises all the time, so that no eighth is like another. The delay leaves the middle alone and takes a little off both ends. */
const rising: Wave = (i) => 0.5 * Math.sin(2 * Math.PI * (300 + 150 * (i / RATE)) * (i / RATE));
const tone = (hz: number): Wave => (i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE);
function waves(wave: Wave): AudioBuffer {
  seed = 1;
  const buffer = new AudioBuffer({ length: SECONDS * RATE, numberOfChannels: 2, sampleRate: RATE });
  const data = Float32Array.from({ length: buffer.length }, (_, i) => wave(i));
  for (const c of [0, 1]) buffer.copyToChannel(data, c);
  return buffer;
}
const sound = (b: AudioBuffer): Sound => [b.getChannelData(0).slice(), b.getChannelData(1).slice()];
const held = (change: Partial<Held>): Held => ({ ...NOTHING, ...change });

async function live(wave: Wave, changes: Change[], also?: (fx: LooperEffects) => void): Promise<{ dry: Sound; out: Sound }> {
  const ctx = new OfflineAudioContext(2, SECONDS * RATE, RATE), buffer = waves(wave);
  await prepareWorklets(ctx);
  const fx = new LooperEffects(ctx, BPM, NOTHING), source = new AudioBufferSourceNode(ctx, { buffer });
  source.connect(fx.input);
  fx.output.connect(ctx.destination);
  fx.sync(0, 0);
  for (const c of changes) fx.change(c.held, c.time);
  also?.(fx);
  source.start();
  return { dry: sound(buffer), out: sound(await ctx.startRendering()) };
}
const apart = (a: Sound, b: Sound): Sound => a.map((c, i) => c.map((v, k) => v - b[i]![k]!)) as Sound;
/** The sharpest corner: a click has one, a low tone hasn't. */
const corner = ([x]: Sound) => x.reduce((most, v, i) => (i > 1 ? Math.max(most, Math.abs(v - 2 * x[i - 1]! + x[i - 2]!)) : most), 0);

it('reads the fields: off in the middle, the lowest at the left, and five rates', () => {
  expect([filterAt({ x: 0.5, y: 1 }), filterAt({ x: 0.47, y: 1 })]).toEqual([null, null]);
  expect(filterAt({ x: 0, y: 1 })).toMatchObject({ pass: 'low', q: 15 });
  expect(filterAt({ x: 0, y: 0 })!.frequency).toBeCloseTo(100);
  expect(filterAt({ x: 1, y: 0 })!.frequency).toBeCloseTo(8000);
  expect([0, 0.3, 0.5, 0.7, 1].map((x) => gateAt({ x, y: 1 }).rate)).toEqual(RATES);
});

describe('live', () => {
  it('changes not one bit with nothing held', async () => {
    const { dry, out } = await live(noise, []);
    expect(peak(apart(out, dry))).toBe(0);
  });
  it('the filter takes away the highs at the left and the lows at the right, and lets go', async () => {
    const low = await live(noise, [{ time: 1, held: held({ filter: { x: 0.1, y: 0 } }) }, { time: 3, held: NOTHING }]);
    expect(db(rms(cut(low.out, 1.5, 2.9))) - db(rms(cut(low.dry, 1.5, 2.9)))).toBeLessThan(-15);
    expect(peak(cut(apart(low.out, low.dry), 3.3, 5))).toBeLessThan(1e-5);
    expect(peak(cut(apart(low.out, low.dry), 0, 1))).toBe(0);
    const high = await live(tone(100), [{ time: 1, held: held({ filter: { x: 1, y: 0 } }) }]);
    expect(db(rms(cut(high.out, 1.5, 5)))).toBeLessThan(-60);
    expect(brightness(cut(low.out, 1.5, 2.9))).toBeLessThan(0.3 * brightness(cut(low.dry, 1.5, 2.9)));
  });
  it('the gate opens on the beat and shuts halfway, at every rate, as deep as it is set', async () => {
    for (const [i, length] of [0.5, 0.25, 0.5 / 3, 0.125, 0.0625].entries()) {
      const { out } = await live(tone(1000), [{ time: 0.93, held: held({ gate: { x: 0.1 + i * 0.2, y: 1 } }) }]);
      const first = Math.ceil(1.1 / length);
      for (let k = first; k < first + 6; k++) {
        expect(rms(cut(out, (k + 0.1) * length, (k + 0.4) * length))).toBeGreaterThan(0.3);
        expect(rms(cut(out, (k + 0.6) * length, (k + 0.9) * length))).toBeLessThan(0.001);
      }
    }
    const { out } = await live(tone(1000), [{ time: 0, held: held({ gate: { x: 0.3, y: 0.5 } }) }]);
    expect(rms(cut(out, 1.15, 1.23)) / rms(cut(out, 1.02, 1.1))).toBeCloseTo(0.5, 1);
  });
  it('the stutter repeats the last eighth or sixteenth, and hears nothing new', async () => {
    for (const [stutter, length] of [['eighthNote', EIGHTH], ['sixteenthNote', EIGHTH / 2]] as const) {
      const { dry, out } = await live(rising, [{ time: 2, held: held({ stutter }) }, { time: 3, held: NOTHING }]);
      const last = cut(dry, 2 - length + 0.06, 2 - 0.01);
      for (let k = 0; k < 4; k++) {
        const round = cut(out, 2 + k * length + 0.06, 2 + (k + 1) * length - 0.01);
        const alike = round[0].reduce((sum, v, i) => sum + v * last[0][i]!, 0) / (rms(round) * rms(last) * round[0].length);
        expect(alike).toBeGreaterThan(0.95);
        // The delay keeps 97 % each time round.
        expect(rms(round) / rms(last)).toBeGreaterThan(0.85);
      }
      expect(peak(cut(apart(out, dry), 3.3, 5))).toBeLessThan(1e-5);
    }
  });
  it('the tape slows down to silence within half a bar, and is back in time', async () => {
    const { dry, out } = await live(tone(1000), [], (fx) => { fx.stop(1, 1); fx.start(3); });
    const crossings = ([x]: Sound) => x.reduce((n, v, i) => n + (i && v >= 0 !== x[i - 1]! >= 0 ? 1 : 0), 0);
    const [whole, half] = [crossings(cut(out, 0.5, 0.7)), crossings(cut(out, 1.4, 1.6))];
    expect(half / whole).toBeCloseTo(0.5, 1);
    expect(peak(cut(out, 1.8, 2))).toBeGreaterThan(0);
    expect(db(peak(cut(out, 2.15, 3)))).toBeLessThan(-60);
    expect(peak(cut(apart(out, dry), 3.1, 5))).toBe(0);
  });
  it('ends without a click, also in the middle of a stutter', async () => {
    const { out } = await live(tone(100), [{ time: 1.003, held: held({ stutter: 'eighthNote' }) }], (fx) => { fx.end(4); fx.end(2.003); });
    expect(corner(out)).toBeLessThan(corner(waves100()) + 0.01);
    expect(peak(cut(out, 1.5, 2))).toBeGreaterThan(0.3);
    expect(peak(cut(out, 2.1, 5))).toBe(0);
  });
  it('none of them clicks, neither when it begins nor at the end', async () => {
    const plain = corner(waves100());
    const all: [string, Change[], ((fx: LooperEffects) => void)?][] = [
      ['filter', [{ time: 1.003, held: held({ filter: { x: 0.2, y: 0 } }) }, { time: 2.501, held: NOTHING }]],
      ['stutter', [{ time: 1.003, held: held({ stutter: 'eighthNote' }) }, { time: 2.501, held: NOTHING }]],
      ['gate', [{ time: 1.003, held: held({ gate: { x: 0.3, y: 1 } }) }, { time: 2.51, held: NOTHING }]],
      ['tape', [], (fx) => { fx.stop(1.003, 1); fx.start(1.503); fx.stop(2.503, 1); fx.start(4.003); }],
      // Pressed again before it was back.
      ['tape twice', [], (fx) => { fx.stop(1.003, 1); fx.start(1.503); fx.stop(1.403, 1); fx.start(3.003); }],
    ];
    for (const [name, changes, also] of all) {
      const { out } = await live(tone(100), changes, also);
      // A step to or from the tone would be fifty times this.
      expect(corner(out), name).toBeLessThan(plain + 0.01);
    }
  });
});
const waves100 = () => sound(waves(tone(100)));

describe('recorded', () => {
  const changes: Change[] = [
    { time: -Infinity, held: NOTHING },
    { time: 0.5, held: held({ filter: { x: 0.2, y: 0.5 } }) },
    { time: 1, held: held({ filter: { x: 0.8, y: 0.2 }, gate: { x: 0.3, y: 1 } }) },
    { time: 2, held: held({ gate: { x: 0.7, y: 0.6 } }) },
    { time: 2.5, held: held({ stutter: 'eighthNote' }) },
    { time: 3.5, held: NOTHING },
  ];
  it('is nothing at all when nothing was held', () => {
    expect(effectsPlayed([{ time: -Infinity, held: NOTHING }, { time: 1, held: held({ tape: true }) }], 0, 4, 0)).toEqual({});
    expect(effectsPlayed(changes, 4, 6, 0)).toEqual({});
  });
  it('begins with what was held already, moves with the clips, and lets go at the end', () => {
    const { effects, automation } = effectsPlayed([{ time: -Infinity, held: held({ gate: { x: 0.3, y: 0.7 } }) }], 2, 4, 10);
    expect(effects!.map((e) => [e.type, e.params.period])).toEqual([['chopper', 'eighthNote']]);
    expect(automation![`fx:${effects![0]!.id}:depth`]).toEqual([{ time: 12, value: 0 }, { time: 12, value: 0.7 }, { time: 14, value: 0.7 }, { time: 14, value: 0 }]);
    expect(automation!.fxMix!.map((p) => p.value)).toEqual([0, 1, 1, 0]);
  });
  it('leaves out a stutter that is held already, until it is pressed again', () => {
    const stutter = held({ stutter: 'eighthNote' }), before: Change[] = [{ time: 1, held: stutter }, { time: 3, held: { ...stutter, gate: { x: 0.3, y: 1 } } }];
    expect(effectsPlayed(before, 2, 6, 0).effects!.map((e) => e.type)).toEqual(['chopper']);
    const { effects, automation } = effectsPlayed([...before, { time: 4, held: NOTHING }, { time: 5, held: stutter }], 2, 6, 0);
    expect(automation![`fx:${effects!.find((e) => e.type === 'gain')!.id}:gain`]!.map((p) => p.time)).toEqual([5, 5, 6, 6]);
  });
  it('writes few enough points for 45 minutes with eight tracks, and stays near what was played', () => {
    const LONG = 45 * 60;
    const path = (time: number): Held => held({
      filter: { x: 0.25 + 0.2 * Math.sin(time), y: 0.5 + 0.4 * Math.sin(1.3 * time) }, gate: { x: 0.3, y: 0.5 + 0.4 * Math.cos(time) },
    });
    // The second one shakes over every border of the fields.
    const shaken = (_: number, i: number): Held => held({ filter: { x: (i * 0.37) % 1, y: (i * 0.61) % 1 }, gate: { x: (i * 0.73) % 1, y: (i * 0.29) % 1 } });
    for (const at of [path, shaken]) {
      const changes: Change[] = Array.from({ length: LONG * 30 }, (_, i) => ({ time: i / 30, held: at(i / 30, i) }));
      const { effects, automation } = effectsPlayed(changes, 0, LONG, 0), lanes = Object.values(automation!);
      expect(8 * lanes.reduce((n, points) => n + points.length, 0)).toBeLessThan(2_000_000);
      for (const points of lanes) {
        // In any ten seconds, with a little for the ends.
        for (let i = 104; i < points.length; i++) if (points[i]!.time - points[i - 104]!.time < 10) throw new Error(`Too many points at ${points[i]!.time} s.`);
      }
      if (at !== path) continue;
      const line = (type: string, key: string) => automation![`fx:${effects!.find((e) => e.type === type)!.id}:${key}`]!;
      const [frequency, depth] = [line('filter', 'frequency'), line('chopper', 'depth')];
      for (let time = 1.01; time < 60; time += 0.37) {
        const now = path(time);
        expect(Math.abs(Math.log(automationAt(frequency, time)! / filterAt(now.filter!)!.frequency))).toBeLessThan(0.2);
        expect(Math.abs(automationAt(depth, time)! - now.gate!.y)).toBeLessThan(0.04);
      }
    }
  });
  it('waits where the hand waited, and gets to where it ended', () => {
    const y = (time: number, to: number): Change => ({ time, held: held({ gate: { x: 0.3, y: to } }) });
    const { effects, automation } = effectsPlayed([y(0, 0.2), y(3, 0.4), y(3.03, 0.6), y(3.06, 0.9)], 0, 6, 0);
    const depth = automation![`fx:${effects![0]!.id}:depth`]!;
    expect([1, 2.99, 3.11, 5.9].map((time) => +automationAt(depth, time)!.toFixed(3))).toEqual([0.2, 0.2, 0.9, 0.9]);
  });
  it('sounds in the song as it did live', async () => {
    const { dry, out } = await live(noise, changes);
    audio.put('noise', waves(noise));
    const region: AudioRegion = {
      type: 'audio', id: 'r', name: 'Noise', assetId: 'noise', start: 0, duration: SECONDS, offset: 0, loopLength: 0, gain: 1, fadeIn: 0, fadeOut: 0,
      muted: false, playbackRate: 1, pitchShift: 0, preservePitch: true, reversed: false,
    };
    const track = { ...newTrack('audio', 'Noise'), regions: [region], ...effectsPlayed(changes, 0, SECONDS, 0) };
    const song = sound(await renderProject({ ...newProject('Song'), bpm: BPM, tracks: [track] }, audio, { start: 0, end: SECONDS, tail: 0, includeMaster: false }));
    const close = (from: number, to: number) => db(rms(cut(apart(song, out), from, to))) - db(rms(cut(out, from, to)));
    expect(peak(cut(apart(song, dry), 0, 0.5))).toBeLessThan(1e-6);
    // Not right at a change or where the stutter goes round: automation comes up to a hundredth of a second late.
    const each = [[0.7, 1], [1.2, 2], [2.2, 2.5], [2.55, 2.74], [3.3, 3.49], [3.8, 5]].map(([a, b]) => close(a!, b!));
    expect(Math.max(...each), each.join(' ')).toBeLessThan(-30);
  });
});

/** Renders add tracks without effects up themselves. That has to give what the same mixer gives live, node by node. */
import { describe, expect, test } from 'vitest';
import { createGraph } from '../src/engine/graph.ts';
import { renderProject } from '../src/engine/offline.ts';
import { packSilence } from '../src/engine/audio-store.ts';
import { type AudioSource, type Clip, clipOf, laneValues } from '../src/engine/regions.ts';
import { automationAt } from '../src/model/ops.ts';
import { type AutomationPoint, lane, type Project, type Track } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR, standIns } from './engine-kit.ts';

const SECONDS = 7;
const sounds = new Map([['a', audio(noise(SECONDS * SR, 1), noise(SECONDS * SR, 2))], ['b', audio(noise(3 * SR, 3))]]);
type Sides = [Float32Array, Float32Array];
const copy = (b: AudioBuffer): Sides => [0, 1].map((c) => {
  const data = new Float32Array(b.length);
  b.copyFromChannel(data, c);
  return data;
}) as Sides;

/** The mixer as it plays live, with a strip for every track. */
async function live(p: Project, from = 0): Promise<Sides> {
  const ctx = new OfflineAudioContext(2, Math.round((SECONDS - from) * SR), SR);
  const graph = await createGraph(ctx, p, sounds, { deps: standIns() });
  graph.schedule(from, 0, SECONDS, SECONDS);
  return copy(await ctx.startRendering());
}
const render = async (p: Project, start = 0) => copy(await renderProject(p, sounds, { deps: standIns(), start, end: SECONDS, tail: 0 }));
const worst = (a: Sides, b: Sides) => Math.max(...a.map((x, c) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - b[c]![i]!)), x.length === b[c]!.length ? 0 : Infinity)));

const exact = (id: string, extra: Partial<Track> = {}) => audioTrack(id, [], { playback: 'exact', exact: { assetId: 'a' }, ...extra });
const clips = (id: string, extra: Partial<Track> = {}) => audioTrack(id, [
  { assetId: 'b', start: 0.33, duration: 1.7, offset: 0.2 },
  { assetId: 'b', start: 4, duration: 2, loopLength: 0.7, gain: 0.8, fadeIn: 0.1, fadeOut: 0.4 },
  { assetId: 'b', start: 2.5, duration: 1, playbackRate: 1.3, preservePitch: false, reversed: true },
], extra);
const sweep = [{ time: 0.5, value: 0.1 }, { time: 3, value: 0.9 }, { time: 3, value: 0.3 }, { time: 5.5, value: -0.7 }];
const loud = sweep.map((p) => ({ ...p, value: Math.abs(p.value) }));
const bus = { id: 'b', name: 'B', returnLevel: 0.5, effects: [{ id: 'late', type: 'late', bypass: false, params: { frames: 512 } }] };

describe('the same samples as with a strip for every track', () => {
  test('volume, pan, mute and solo, bit for bit', async () => {
    const p = song(exact('1', { volume: 0.7, pan: 0.3 }), clips('2', { volume: 1.3 }), exact('3', { pan: -0.61 }), clips('4', { muted: true }), exact('5', { volume: 0.123, pan: 1 }));
    expect(worst(await render(p), await live(p))).toBe(0);
    expect(worst(await render(p, 1.2345), await live(p, 1.2345))).toBe(0);
    const solo = { ...p, tracks: p.tracks.map((t) => ({ ...t, solo: t.id === '1' || t.id === '2' })) };
    expect(worst(await render(solo), await live(solo))).toBe(0);
  });

  test('renders whose silences were left out, bit for bit', async () => {
    const quiet = sounds.get('a')!;
    const sides = [0, 1].map((c) => quiet.getChannelData(c).map((v, i) => (i < 0.7 * SR || (i > 2 * SR && i < 5.3 * SR) || i > 6.5 * SR ? 0 : v)));
    const whole = audio(...sides);
    const packed = packSilence(clipOf(whole));
    expect(packed.segments).toHaveLength(2);
    const p = { ...song(exact('1', { volume: 0.7, pan: 0.3, sends: [{ busId: 'b', level: 0.4 }] }), exact('2', { pan: -0.61, automation: { volume: loud } })), buses: [bus] };
    const from = (clip?: Clip) => ({ get: () => whole, ...(clip && { clip: () => clip }) });
    const play = async (source: AudioSource, start = 0) => copy(await renderProject(p, source, { deps: standIns(), start, end: SECONDS, tail: 0 }));
    for (const start of [0, 1.2345]) expect(worst(await play(from(packed), start), await play(from(), start))).toBe(0);
  });

  test('automation, sends and tracks with effects, up to a hundred thousandth', async () => {
    const effects: Track['effects'] = [{ id: 'g', type: 'gain', bypass: false, params: { gain: 0.5 } }, { id: 'l', type: 'late', bypass: false, params: { frames: 256 } }];
    const p = {
      ...song(
        exact('1', { automation: { volume: loud, pan: sweep }, sends: [{ busId: 'b', level: 0.4 }] }), clips('2', { effects, pan: 0.2 }),
        clips('3', { volume: 0.2, sends: [{ busId: 'b', level: 0 }], automation: { [lane.send('b')]: loud } }), exact('4', { volume: 0.5, sends: [{ busId: 'b', level: 0 }] }),
      ), buses: [bus],
    };
    // The live mixer lets the delays be heard; a render cuts them off.
    const late = 768;
    const [a, b] = [await render(p), await live(p)];
    const n = SECONDS * SR - late;
    expect(worst(a.map((x) => x.subarray(0, n)) as Sides, b.map((x) => x.subarray(late)) as Sides)).toBeLessThan(1e-5);
  });
});

test('a lane as one value for each frame', () => {
  const cases: AutomationPoint[][] = [sweep, [{ time: 1, value: 0.5 }], [{ time: 0, value: 0 }, { time: 0, value: 1 }], [...sweep, { time: 5.5, value: 0.2 }]];
  for (const points of cases) {
    for (const from of [0, 0.4999, 3, 5.4999, 6].map((t) => Math.round(t * SR))) {
      const got = laneValues(points, from, 2 * SR, SR);
      let error = 0;
      for (let i = 0; i < got.length; i += 7) error = Math.max(error, Math.abs(got[i]! - automationAt(points, (from + i) / SR)!));
      expect(error).toBeLessThan(1e-6);
    }
  }
});

describe('the live mixer changes without a jump', () => {
  const steady = new Map([['a', audio(new Float32Array(SECONDS * SR).fill(0.5))]]);
  /** The biggest step between two samples, after the start, and the last sample. */
  async function during(before: Project, after: Project): Promise<{ step: number; end: [number, number] }> {
    const ctx = new OfflineAudioContext(2, 2 * SR, SR);
    const graph = await createGraph(ctx, before, steady, { deps: standIns() });
    graph.schedule(0, 0, 2, 2);
    void ctx.suspend(0.5).then(() => { graph.update(after); return ctx.resume(); });
    const out = copy(await ctx.startRendering());
    let step = 0;
    for (const x of out) for (let i = 1000; i < x.length; i++) step = Math.max(step, Math.abs(x[i]! - x[i - 1]!));
    return { step, end: [out[0].at(-1)!, out[1].at(-1)!] };
  }
  const angle = (pan: number) => ((pan + 1) * Math.PI) / 4;
  const sides = (pan: number) => [Math.cos(angle(pan)), Math.sin(angle(pan))].map((v) => expect.closeTo(v * Math.SQRT2 * 0.5, 5));

  test('pan by hand, then by automation', async () => {
    const t = exact('t', { pan: 0.4 });
    const moved = await during(song(t), song({ ...t, pan: -0.6 }));
    expect(moved.end).toEqual(sides(-0.6));
    expect(moved.step).toBeLessThan(0.002);
    const automated = await during(song(t), song({ ...t, automation: { pan: [{ time: 0, value: 0.4 }, { time: 1, value: 0.4 }, { time: 1.5, value: -0.2 }] } }));
    expect(automated.end).toEqual(sides(-0.2));
    expect(automated.step).toBeLessThan(0.002);
  });

  test('a send that was all the way down opens', async () => {
    const t = exact('t', { sends: [{ busId: 'b', level: 0 }] });
    const p = { ...song(t), buses: [{ ...bus, effects: [] }] };
    const opened = await during(p, { ...p, tracks: [{ ...t, sends: [{ busId: 'b', level: 1 }] }] });
    expect(opened.end).toEqual([0.75, 0.75]);
    expect(opened.step).toBeLessThan(0.002);
    const closed = await during({ ...p, tracks: [{ ...t, sends: [{ busId: 'b', level: 1 }] }] }, p);
    expect(closed.end).toEqual([0.5, 0.5]);
    expect(closed.step).toBeLessThan(0.002);
  });
});

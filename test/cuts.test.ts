/** Which samples a clip plays doesn't depend on whether it was cut, moved or saved. */
import { expect, test } from 'vitest';
import { addRegionAudio, type Clip, clipOf, stretchRate } from '../src/engine/regions.ts';
import { piecesOf } from '../src/engine/kept.ts';
import { joinSpans, spanOf, stretched } from '../src/engine/stretch.ts';
import * as ops from '../src/model/ops.ts';
import type { AudioRegion, Project, Region } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { dice, type Dice } from './edits-kit.ts';
import { audio, audioTrack, noise, song, SR } from './engine-kit.ts';

const LONG = 2;
const recording = audio(noise(LONG * SR), noise(LONG * SR, 2));
const all = (p: Project) => new Set(p.tracks.flatMap((t) => t.regions.map((r) => r.id)));

/** As long as a stretched copy would be. Which sounds are in it makes no difference here. */
const copyOf = (r: AudioRegion): Clip => {
  const { channels, sampleRate } = clipOf(recording);
  const length = Math.round((LONG * SR) / Math.max(1, stretchRate(r)));
  return { channels, sampleRate, length, segments: [{ at: 0, from: 0, frames: length }] };
};
/** All clips together, in blocks of any length. */
function play(regions: readonly Region[], block: number, soundOf: (r: AudioRegion) => Clip | null = copyOf): Float32Array[] {
  const out = [0, 1].map(() => new Float32Array(9 * SR));
  for (let from = 0; from < out[0]!.length; from += block) {
    for (const r of regions as AudioRegion[]) {
      const clip = soundOf(r);
      if (clip) addRegionAudio({ from, sampleRate: SR, channels: out.map((c) => c.subarray(from, from + block)) }, r, clip);
    }
  }
  return out;
}
/** Times as they come up: on the grid, in milliseconds, anywhere, and exactly halfway between two samples. */
const time = (d: Dice, most: number): number => d.pick([
  () => d.int(most * 32) / 32, () => d.int(most * 1000) / 1000, () => d.between(0, most), () => (d.int(most * SR) + 0.5) / SR,
])();
const anyClip = (d: Dice): Partial<AudioRegion> => {
  const duration = 0.3 + time(d, 2);
  return {
    id: 'a', assetId: 'a', start: time(d, 2), duration, offset: time(d, 1) - (d.chance(0.2) ? 0.5 : 0), playbackRate: d.pick([1, 1, 1.25, 0.8, d.between(0.5, 2)]), preservePitch: d.chance(0.5),
    reversed: d.chance(0.3), gain: d.pick([1, 0.7]), loopLength: d.chance(0.4) ? 0.05 + time(d, 1) : 0,
  };
};
const cutUp = (p: Project, d: Dice): Project => (
  Array.from({ length: 1 + d.int(6) }).reduce((q: Project) => ops.splitRegions(q, all(q), time(d, 5)), p)
);
const reopened = (p: Project): Project => validateProject(JSON.parse(JSON.stringify(p)));

test('the parts of a clip play the very samples the whole one did, also moved together, saved and opened', () => {
  let parts = 0;
  for (let seed = 0; seed < 120; seed++) {
    const d = dice(seed);
    let whole: Project = { ...song(audioTrack('t', [anyClip(d)])), assets: { a: { id: 'a', name: 'A', kind: 'audio', ext: 'wav', duration: LONG } } };
    let cut = cutUp(whole, d);
    for (let i = 0; i < 2; i++) {
      const by = time(d, 1);
      [whole, cut] = [ops.moveRegions(whole, all(whole), by), ops.moveRegions(cut, all(cut), by)];
      cut = cutUp(d.chance(0.5) ? reopened(cut) : cut, d);
    }
    const [one, many] = [whole, cut].map((p) => p.tracks[0]!.regions as AudioRegion[]) as [AudioRegion[], AudioRegion[]];
    parts += many.length;
    const [a, b] = [play(one, 9 * SR), play(many, 1000 + d.int(50_000))];
    for (const c of [0, 1]) expect(a[c]!.findIndex((x, i) => x !== b[c]![i]), `clip ${seed}, side ${c}: first sample that differs`).toBe(-1);
    // They share the stretched copy the whole one had, whose phases depend on where it begins.
    const spans = many.flatMap((r) => spanOf(r, recording) ?? []);
    if (!one[0]!.loopLength) expect(joinSpans(spans), `clip ${seed}`).toEqual([spanOf(one[0]!, recording) ?? []].flat());
  }
  expect(parts).toBeGreaterThan(400);
});

test('so do the parts of a clip that stretches as BandLab does', async () => {
  let parts = 0;
  for (let seed = 0; seed < 60; seed++) {
    const d = dice(seed);
    const clip = { ...anyClip(d), preservePitch: true, ...d.pick([{ playbackRate: 1.25 }, { playbackRate: 0.8 }, { playbackRate: 1, pitchShift: 2 }]) };
    const { start, offset, loopLength } = clip as AudioRegion;
    // Some had their content moved since they were imported, so their stretching began anew.
    const changed = d.chance(0.3);
    let whole = song(audioTrack('t', [{ ...clip, stretch: { start, offset: offset + (changed ? 0.1 : 0), loopLength, into: 0 } }]));
    let cut = cutUp(whole, d);
    if (!changed) {
      const by = time(d, 1);
      [whole, cut] = [ops.moveRegions(whole, all(whole), by), cutUp(ops.moveRegions(cut, all(cut), by), d)];
    }
    const [one, many] = [whole, cut].map((p) => p.tracks[0]!.regions as AudioRegion[]) as [AudioRegion[], AudioRegion[]];
    parts += many.length;
    const spans = joinSpans(many.flatMap((r) => spanOf(r, recording) ?? []));
    expect(spans, `clip ${seed}`).toEqual([spanOf(one[0]!, recording) ?? []].flat());
    const copy = spans[0] ? await stretched(recording, spans[0]) : null;
    const soundOf = (r: AudioRegion) => (spanOf(r, recording) ? copy : null);
    const [a, b] = [play(one, 9 * SR, soundOf), play(many, 1000 + d.int(50_000), soundOf)];
    for (const c of [0, 1]) expect(a[c]!.findIndex((x, i) => x !== b[c]![i]), `clip ${seed}, side ${c}: first sample that differs`).toBe(-1);
  }
  expect(parts).toBeGreaterThan(150);
}, 60_000);

test.each([
  ['halfway between two samples', 0, Array.from({ length: 100 }, (_, i) => (30_000 + 397 * i + 0.5) / SR)],
  // The stretching sounds up to a window earlier than the recording, which begins at second 1.
  ['just before the recording begins', -0.4, [0.97]],
])('cuts %s leave a clip that stretches as BandLab does as it was', async (_, offset, cuts) => {
  const start = 0.5 + 0.3 / SR;
  const clip = { id: 'a', assetId: 'a', start, duration: 1.5, offset, playbackRate: 0.8, stretch: { start, offset, loopLength: 0, into: 0 } };
  const whole = song(audioTrack('t', [clip]));
  const cut = cuts.reduce((p, at) => ops.splitRegions(p, all(p), at), whole);
  // Moved by whole samples, which changes the last digits of the times.
  const moved = (p: Project) => ops.moveRegions(p, all(p), 12_345 / SR).tracks[0]!.regions;
  const copy = await stretched(recording, spanOf(whole.tracks[0]!.regions[0] as AudioRegion, recording)!);
  const [a, b] = [whole, cut].map((p) => play(moved(p), 9 * SR, (r) => (spanOf(r, recording) ? copy : null))) as [Float32Array[], Float32Array[]];
  expect(cut.tracks[0]!.regions).toHaveLength(cuts.length + 1);
  expect(a[0]!.findIndex((x, i) => x !== b[0]![i])).toBe(-1);
});

test('a cut just beside a repeat leaves no hole', () => {
  // The repeat begins just after the middle between two samples, the cut is just before it.
  const at = (1000.5 + 0.001) / SR;
  const p = song(audioTrack('t', [{ id: 'a', start: 0, duration: 3 * at, loopLength: at }]));
  const cut = ops.splitRegions(p, all(p), at - 5e-8).tracks[0]!.regions;
  expect(play(cut, 9 * SR)).toEqual(play(p.tracks[0]!.regions, 9 * SR));
});

test("clips that move together by half a sample take BandLab's render along by as much", () => {
  for (let seed = 0; seed < 100; seed++) {
    const d = dice(seed);
    const p = ops.withOriginals(song(audioTrack('t', [{ id: 'a', start: time(d, 2), duration: 3 }], { playback: 'exact', exact: { assetId: 'render' } })));
    const cut = cutUp(p, d);
    const moved = ops.moveRegions(cut, all(cut), 4 + (d.int(1000) + 0.5) / SR).tracks[0]!;
    expect(new Set(piecesOf(moved).flatMap(({ shift }) => (shift ? [shift] : []))).size, `clip ${seed}`).toBe(1);
  }
});

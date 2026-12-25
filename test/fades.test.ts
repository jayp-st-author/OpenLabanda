/** Fades that reach beyond a clip, because it was cut inside of them: the parts together sound like the whole. */
import { describe, expect, test } from 'vitest';
import { changes, isUncut, piecesOf } from '../src/engine/kept.ts';
import { envelope, slopeOf } from '../src/engine/regions.ts';
import { describeTrack } from '../src/engine/rest.ts';
import * as ops from '../src/model/ops.ts';
import type { AudioRegion, MidiRegion, Project, Region, Track } from '../src/model/types.ts';
import { withinReach } from '../src/share/batch.ts';
import { validateProject } from '../src/storage/validate.ts';
import { resetClip, setFade } from '../src/ui/dock/audioEdits.ts';
import { reverseRegion } from '../src/ui/edits.ts';
import { hitClip, type Row } from '../src/ui/timeline/layout.ts';
import { compsOn, moveJoin, putTake, setJoin } from '../src/ui/takes.ts';
import { dice, type Dice } from './edits-kit.ts';
import { audioTrack, midiTrack, song } from './engine-kit.ts';

const RATE = 4410;
const all = (p: Project) => new Set(p.tracks.flatMap((t) => t.regions.map((r) => r.id)));
const clip = (change: Partial<AudioRegion>): AudioRegion => ({ ...ops.newAudioRegion('a', 1, 4, 'Clip'), ...change });
/** How loud the clips are together at each sample. */
function heard(regions: readonly Region[], rate = RATE): Float64Array {
  const out = new Float64Array(12 * rate);
  for (const r of regions) {
    const level = envelope(r);
    for (let i = Math.round(r.start * rate); i < Math.round(ops.regionEnd(r) * rate); i++) out[i]! += level?.(i / rate) ?? 1;
  }
  return out;
}
const apart = (a: readonly Region[], b: readonly Region[]): number => {
  const [x, y] = [heard(a), heard(b)];
  return x.reduce((most, v, i) => Math.max(most, Math.abs(v - y[i]!)), 0);
};
const faded = (d: Dice): Partial<AudioRegion> => {
  const ms = (a: number, b: number) => Math.round(d.between(a, b) * 1000) / 1000;
  const duration = ms(0.5, 6);
  return {
    start: ms(0, 5), duration, offset: ms(0, 3), gain: d.pick([1, 0.4, 1.7]), loopLength: d.chance(0.3) ? ms(0.2, duration) : 0,
    fadeIn: d.chance(0.8) ? ms(0, duration) : 0, fadeOut: d.chance(0.8) ? ms(0, duration) : 0,
  };
};
const cutUp = (p: Project, d: Dice): Project => (
  Array.from({ length: 1 + d.int(5) }).reduce((q: Project) => ops.splitRegions(q, all(q), Math.round(d.between(0.2, 9) * 1000) / 1000), p)
);

describe('cutting a clip inside its fades', () => {
  test('the parts are as loud as the whole at every sample, however often it is cut', () => {
    let cut = 0;
    for (let seed = 0; seed < 150; seed++) {
      const d = dice(seed);
      const p = song(audioTrack('t', [{ id: 'a', ...faded(d) }]));
      const parts = cutUp(p, d).tracks[0]!.regions;
      cut += parts.filter((r) => r.fadeInCut || r.fadeOutCut).length;
      expect(apart(p.tracks[0]!.regions, parts), `clip ${seed}`).toBeLessThan(1e-6);
      // The middle alone, as when both ends are cut out.
      const r = p.tracks[0]!.regions[0]!, [from, to] = [r.start + r.duration * 0.2, r.start + r.duration * 0.7];
      const [middle, whole] = [heard(ops.sliceRegion(r, from, to)), heard([r])];
      let off = 0;
      for (let i = Math.ceil(from * RATE) + 1; i < to * RATE - 1; i++) off = Math.max(off, Math.abs(middle[i]! - whole[i]!));
      expect(off, `middle of clip ${seed}`).toBeLessThan(1e-6);
    }
    expect(cut).toBeGreaterThan(100);
  });

  test("BandLab's render plays on uncut, and so does what our own clips have of the rest", () => {
    for (let seed = 0; seed < 150; seed++) {
      const d = dice(seed);
      const clips = [{ id: 'a', ...faded(d) }];
      const p = ops.withOriginals(song(audioTrack('t', clips, { playback: 'exact', exact: { assetId: 'render' } })));
      const now = cutUp(p, d).tracks[0]!;
      expect([isUncut(now), piecesOf(now).length], `clip ${seed}`).toEqual([true, 1]);
      const own = song(audioTrack('t', clips));
      const [was, is] = [own, cutUp(own, dice(seed + 1000))].map((x) => describeTrack(x.tracks[0]!, x, 44100).sounds);
      expect(changes(was!, is!), `clip ${seed}`).toEqual([]);
    }
  });

  test('a moved half takes the render along, and a changed fade does not', () => {
    const p = ops.withOriginals(song(audioTrack('t', [{ id: 'a', start: 1, duration: 4, fadeOut: 3 }], { playback: 'exact', exact: { assetId: 'render' } })));
    const cut = ops.splitRegions(p, all(p), 3);
    const right = cut.tracks[0]!.regions[1]!;
    const shifts = (q: Project) => piecesOf(q.tracks[0]!).map((x) => x.shift);
    expect(shifts(ops.moveRegions(cut, new Set([right.id]), 4))).toContain(4);
    expect(shifts(ops.mapRegions(cut, new Set([right.id]), (r) => setFade(r, 'out', 1)))).toContain(null);
  });

  test('a held note stays as loud as it began', () => {
    const notes = [{ start: 0.5, duration: 5, pitch: 60, velocity: 0.8 }, { start: 3, duration: 1, pitch: 64, velocity: 0.8 }];
    const p = ops.withOriginals(song(midiTrack('t', notes, { duration: 6, fadeIn: 1, fadeOut: 4 } as Partial<MidiRegion>, { playback: 'exact', exact: { assetId: 'render' } })));
    // Inside the fade, and after it.
    for (const at of [0.8, 2.5]) expect(isUncut(ops.splitRegions(p, all(p), at).tracks[0]!)).toBe(true);
  });

  test('a loop cut just before a repeat has no hole there', () => {
    const p = ops.withOriginals(song(audioTrack('t', [{ id: 'a', start: 0, duration: 4, loopLength: 1 }], { playback: 'exact', exact: { assetId: 'render' } })));
    const cut = ops.splitRegions(p, all(p), 1.997).tracks[0]!;
    expect([apart(cut.regions, p.tracks[0]!.regions), isUncut(cut)]).toEqual([0, true]);
  });

  test('nothing is written down without a need, and songs are checked', () => {
    const p: Project = {
      ...song(audioTrack('t', [{ id: 'a', assetId: 'a', start: 0, duration: 4, fadeIn: 1, fadeOut: 1 }])),
      assets: { a: { id: 'a', name: 'A', kind: 'audio', ext: 'wav', duration: 4 } },
    };
    for (const r of ops.splitRegions(p, all(p), 2).tracks[0]!.regions) expect(Object.keys(r).filter((k) => k.endsWith('Cut'))).toEqual([]);
    const cut = ops.splitRegions(p, all(p), 0.25);
    expect(validateProject(JSON.parse(JSON.stringify(cut))).tracks[0]!.regions).toEqual(cut.tracks[0]!.regions);
    const wrong = (fadeInCut: number) => ops.mapRegions(cut, all(cut), (r) => ({ ...r, fadeInCut }));
    expect(() => validateProject(wrong(-1))).toThrow();
    expect([withinReach(cut), withinReach(wrong(1e6))]).toEqual([true, false]);
  });
});

describe('edits to a clip that was cut inside its fades', () => {
  const whole = clip({ fadeIn: 2, fadeOut: 1 });
  const [left, right] = ops.splitRegions(song({ ...audioTrack('t', []), regions: [whole] }), new Set([whole.id]), 2).tracks[0]!.regions as [AudioRegion, AudioRegion];

  test('the halves', () => {
    expect([left.fadeIn, left.fadeInCut, left.fadeOut, right.fadeIn, right.fadeInCut, right.fadeOut]).toEqual([2, undefined, 0, 2, 1, 1]);
    expect(slopeOf(left, 'in')).toEqual({ reach: 1, low: 0, high: 0.5 });
    expect(slopeOf(right, 'in')).toEqual({ reach: 1, low: 0.5, high: 1 });
  });

  test('a trimmed edge fades in anew, and the other one stays as it is', () => {
    const at = ops.trimStart(right, 2.5);
    expect([at.fadeIn, at.fadeInCut, at.fadeOut]).toEqual([2, undefined, 1]);
    expect(ops.trimStart(right, right.start)).toBe(right);
    expect(ops.trimEnd(right, ops.regionEnd(right))).toBe(right);
    for (const [r, to] of [[left, 1.7], [right, 2.6]] as const) {
      const short = ops.trimEnd(r, to);
      expect([short.fadeIn, short.fadeInCut]).toEqual([r.fadeIn, r.fadeInCut]);
    }
    // As ever: a fade that fitted gets shorter with the clip.
    expect(ops.trimEnd(clip({ fadeIn: 2 }), 2).fadeIn).toBe(1);
  });

  test('a fade that is set begins at the edge', () => {
    const set = setFade(right, 'in', 0.5);
    expect([set.fadeIn, 'fadeInCut' in set, set.fadeOut]).toEqual([0.5, false, 1]);
    // It can go up to where the other one really is.
    expect(setFade(right, 'out', 9)).toMatchObject({ fadeIn: 2, fadeInCut: 1, fadeOut: 2 });
    expect(Object.keys(resetClip(right, 10)).filter((k) => k.endsWith('Cut'))).toEqual([]);
  });

  test('turned around, stretched, moved and copied, the slopes go along', () => {
    expect(reverseRegion(right, 10)).toMatchObject({ fadeIn: 1, fadeOut: 2, fadeOutCut: 1 });
    expect(reverseRegion(reverseRegion(right, 10), 10)).toEqual(right);
    expect(ops.stretchTo(right, right.duration * 2)).toMatchObject({ fadeIn: 4, fadeInCut: 2 });
    const p = song({ ...audioTrack('t', []), regions: [right] });
    expect(ops.duplicateRegions(p, all(p)).project.tracks[0]!.regions[1]).toMatchObject({ fadeIn: 2, fadeInCut: 1 });
  });

  test('its handle is where the fade ends', () => {
    const track: Track = { ...audioTrack('t', []), regions: [right] };
    const rows = [{ type: 'track', track, index: 0, y: 0, height: 72, clipHeight: 72, takeHeight: 0, takesTop: 0 }] as unknown as Row[];
    expect(hitClip(rows, (right.start + 1) * 100, 20, 100, { selected: new Set([right.id]) })?.part).toBe('fadeIn');
  });
});

describe('takes with a cut in a fade', () => {
  const family = '00000000-0000-4000-8000-000000000001';
  const [one, two] = [`take-${family}-1`, `take-${family}-2`];
  const take = (id: string) => ({ id, name: id, kind: 'audio' as const, ext: 'wav', duration: 8 });
  const whole = clip({ id: 'a', assetId: one!, start: 0, duration: 8, fadeIn: 3, fadeOut: 4 });
  const p: Project = { ...song({ ...audioTrack('t', []), regions: [whole] }), assets: { [one!]: take(one!), [two!]: take(two!) } };
  const cut = [1, 5, 6].reduce((q, at) => ops.splitRegions(q, all(q), at), p);
  const regions = (q: Project) => q.tracks[0]!.regions as AudioRegion[];

  test('putting them together again gives the old clip', () => {
    expect(regions(cut)).toHaveLength(4);
    const comp = compsOn(cut, 't')[0]!;
    for (const q of [setJoin(cut, comp, 0, 0), moveJoin(cut, comp, 0, 1.5), moveJoin(cut, comp, 2, 6.5)]) {
      expect(regions(q)).toHaveLength(1);
      expect(apart(regions(q), [whole])).toBeLessThan(1e-6);
    }
  });

  test('another take in the middle has its own fades, and what is left keeps its slopes', () => {
    const q = putTake(cut, compsOn(cut, 't')[0]!, two!, 2, 5.5);
    expect(regions(q).map((r) => r.assetId)).toEqual([one, two, one]);
    const [first, middle, last] = regions(q);
    expect([first!.fadeIn, first!.fadeInCut, first!.fadeOutCut]).toEqual([3, undefined, undefined]);
    expect(Object.keys(middle!).filter((k) => k.endsWith('Cut'))).toEqual([]);
    expect([last!.fadeInCut, last!.fadeOut, last!.fadeOutCut]).toEqual([undefined, 4, undefined]);
    // Away from where the two meet, everything is as loud as before.
    const [now, before] = [heard([first!, last!]), heard([whole])];
    for (const t of [0.5, 1, 1.9, 5.6, 6, 7]) expect(now[t * RATE]).toBeCloseTo(before[t * RATE]!, 5);
  });
});

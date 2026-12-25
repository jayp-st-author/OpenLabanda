/** Moved notes as part of a clip and a song. */
import { expect, test } from 'vitest';
import { middlePitch, soundToSung } from '../src/analysis/notes.ts';
import { renderProject } from '../src/engine/offline.ts';
import { spanOf, stretched } from '../src/engine/stretch.ts';
import { newProject, sliceRegion, trimStart } from '../src/model/ops.ts';
import type { AudioRegion, PitchEdit } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, song, SR, standIns } from './engine-kit.ts';
import { at, mean, phrase, pitches, sing } from './pitch-kit.ts';

const EDITS: PitchEdit[] = [{ start: 0.5, end: 1.1, shift: 3 }, { start: 1.1, end: 1.6, shift: -2, drift: 1 }];
const clip = (change: Partial<AudioRegion> = {}) => audioTrack('t', [{ duration: 1.6, pitchEdits: EDITS, ...change }]);
const only = (t: ReturnType<typeof clip>) => t.regions[0] as AudioRegion;
async function render(track: ReturnType<typeof clip>, source: AudioBuffer): Promise<Float32Array> {
  const out = await renderProject(song(track), new Map([['a', source]]), { deps: { ...standIns(), stretched } });
  const data = new Float32Array(out.length);
  out.copyFromChannel(data, 0);
  return data;
}
const furthest = (x: Float32Array, y: Float32Array) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i]!)), 0);

test.each([{}, { reversed: true }, { pitchShift: 2 }, { playbackRate: 1.25, duration: 1.28 }])('splitting and trimming keep edited notes as they sound: %o', async (change) => {
  const source = () => audio(phrase(57));
  const track = clip(change);
  const r = only(track);
  const x = await render(track, source());
  const pieces = [...sliceRegion(r, 0, 0.7), ...sliceRegion(r, 0.7, 9)];
  const y = await render({ ...track, regions: pieces }, source());
  expect(furthest(x, y)).toBeLessThan(1e-5);
  const trimmed = await render({ ...track, regions: [trimStart(r, 0.6)] }, source());
  expect(furthest(x.subarray(at(0.6)), trimmed.subarray(at(0.6)))).toBeLessThan(1e-5);
});

test('works together with speed, pitch and reverse of the clip', async () => {
  const x = phrase(57);
  const plain = await render(clip(), audio(x));
  expect(mean(plain, 0.65)).toBeCloseTo(62, 1);
  const back = await render(clip({ reversed: true }), audio(x));
  expect(furthest(back, plain.toReversed())).toBeLessThan(1e-6);
  const high = await render(clip({ pitchShift: 2 }), audio(x));
  expect(mean(high, 0.65)).toBeCloseTo(64, 1);
  const slow = await render(clip({ playbackRate: 0.5, duration: 3.2 }), audio(x));
  expect(slow.length).toBe(2 * x.length);
  expect(pitches(slow, 1.3, 1.3 + 4 / 5.5).reduce((a, b, _, all) => a + b / all.length, 0)).toBeCloseTo(62, 1);
});

// Again if need be, because something else may keep the computer busy during just one of the three.
test('one more note in five seconds of singing is ready in time, and only that one is made', { retry: 2 }, async () => {
  const x = sing(Array.from({ length: 10 }, (_, i) => ({ for: 0.5, pitch: 57 + (i % 5) })));
  const source = audio(x);
  const edits = Array.from({ length: 10 }, (_, i) => ({ start: i / 2, end: (i + 1) / 2, shift: 1 }));
  const time = async (list: PitchEdit[]) => {
    const t = performance.now();
    await stretched(source, spanOf(only(clip({ duration: 5, pitchEdits: list })), source)!);
    return performance.now() - t;
  };
  const first = await time(edits);
  const one = await time(edits.map((e, i) => (i === 4 ? { ...e, shift: 3, drift: 1 } : e)));
  const again = await time(edits);
  console.log(`ten notes ${first.toFixed(0)} ms, one more ${one.toFixed(0)} ms, back to before ${again.toFixed(0)} ms`);
  // Against the ten, because computers differ and may be busy.
  expect(one).toBeLessThan(0.8 * first);
  expect(again).toBeLessThan(Math.max(20, one));
});

test('finds the notes of a voice, and says when it is more than one', () => {
  const found = soundToSung([phrase(57)], SR);
  expect(found.single).toBe(true);
  expect(found.notes.map((n) => Math.round(middlePitch(found, n.start, n.end)!))).toEqual([57, 59, 61]);
  expect(found.notes[1]!.start).toBeCloseTo(0.5, 1);
  const chord = [57, 61, 64, 68].map((pitch) => sing([{ for: 1.2, pitch }]));
  expect(soundToSung([chord[0]!.map((_, i) => chord.reduce((s, c) => s + c[i]!, 0))], SR).single).toBe(false);
  expect(soundToSung([new Float32Array(SR)], SR).notes).toEqual([]);
});

test('a saved song may hold them, but only in order', () => {
  const check = (pitchEdits: unknown) => () => validateProject(JSON.parse(JSON.stringify({
    ...newProject(), assets: { a: { id: 'a', name: 'a', kind: 'audio', ext: 'wav' } }, tracks: [clip({ pitchEdits: pitchEdits as PitchEdit[] })],
  })));
  expect(check(EDITS)).not.toThrow();
  expect(check(undefined)).not.toThrow();
  for (const bad of [[EDITS[1], EDITS[0]], [{ start: 1, end: 1, shift: 0 }], [{ start: 0, end: 1, shift: 13 }], [{ start: 0, end: 1, shift: 0, drift: 2 }], {}]) expect(check(bad)).toThrow('pitchEdits');
});

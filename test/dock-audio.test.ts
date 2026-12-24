import { expect, test } from 'vitest';
import { newAudioRegion } from '../src/model/ops.ts';
import { heardAt, resetClip, setFade, setLoop, setPart, setSpeed, splitPitch } from '../src/ui/dock/audioEdits.ts';

const clip = { ...newAudioRegion('a', 4, 2, 'Take'), offset: 1 };

test('speed keeps the same sound in the clip', () => {
  const fast = setSpeed({ ...clip, fadeIn: 0.5 }, 2);
  expect(fast).toMatchObject({ start: 4, duration: 1, playbackRate: 2, offset: 1, fadeIn: 0.25 });
  expect(setSpeed(fast, 1)).toMatchObject({ duration: 2, playbackRate: 1 });
  expect(setSpeed(clip, 100).playbackRate).toBe(4);
});

test('reset undoes every sound change but keeps place and trim', () => {
  const changed = { ...setSpeed(clip, 0.5), reversed: true, offset: 7, gain: 3, pitchShift: 2.5, preservePitch: false, fadeOut: 0.2 };
  expect(resetClip(changed, 10)).toMatchObject({
    start: 4, duration: 2, offset: 1, gain: 1, pitchShift: 0, playbackRate: 1, reversed: false, preservePitch: true, fadeIn: 0, fadeOut: 0,
  });
});

test('loop on repeats up to the next clip, loop off leaves one round', () => {
  expect(setLoop(clip, true)).toMatchObject({ loopLength: 2, duration: 4 });
  expect(setLoop(clip, true, 7)).toMatchObject({ loopLength: 2, duration: 3 });
  expect(setLoop(setLoop(clip, true), false)).toEqual(clip);
});

test('start and end stay inside the recording', () => {
  expect(setPart(clip, 'start', 1.5, 5)).toMatchObject({ start: 4.5, offset: 1.5, duration: 1.5 });
  expect(setPart(clip, 'start', -3, 5)).toMatchObject({ start: 3, offset: 0, duration: 3 });
  expect(setPart(clip, 'end', 99, 5).duration).toBeCloseTo(4);
  expect(setPart(setLoop(clip, true), 'end', 2, 5)).toMatchObject({ loopLength: 1, duration: 4 });
});

test('fades never cross, playhead folds over loops, pitch splits', () => {
  expect(setFade({ ...clip, fadeOut: 1.5 }, 'in', 9).fadeIn).toBeCloseTo(0.5);
  expect(heardAt(setLoop(clip, true), 6.5)).toBeCloseTo(1.5);
  expect(heardAt(clip, 3)).toBeNull();
  expect(splitPitch(-2.3)).toEqual({ semitones: -2, cents: -30 });
});

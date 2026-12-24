/** A recording that can't be finished yet stays until it is kept or thrown away on purpose. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { AudioRegion } from '../src/model/types.ts';
import { studio, ui } from './ui-kit.ts';

const asked = vi.hoisted(() => ({ done: () => {} }));
vi.mock('../src/ui/dialogs/ask.tsx', async (original) => ({
  ...await original<object>(), askSure: (question: { done(): void }) => { asked.done = question.done; },
}));

/** A microphone that has no memory for the finished sound the first `refusals` times. The song starts at context second 12. */
const mic = { open: false, starts: 0, stops: 0, refusals: 0, waiting: false, silent: false };
let clock = 10;
const recording = () => ui.session.useTransportState.getState().recording;
const clips = () => studio().project.tracks[1]!.regions as AudioRegion[];
const discardButton = () => ui.toast.useToasts.getState().toasts.flatMap((t) => t.actions ?? []).find((a) => a.label === 'Discard the recording');

beforeEach(() => {
  const { recorder } = ui.recording;
  const { player } = ui.session;
  Object.assign(mic, { open: false, starts: 0, stops: 0, refusals: 1, waiting: false, silent: false });
  clock = 10;
  Object.defineProperty(recorder, 'isOpen', { get: () => mic.open, configurable: true });
  Object.defineProperty(recorder, 'unfinished', { get: () => mic.waiting, configurable: true });
  Object.defineProperty(player.ctx, 'currentTime', { get: () => clock, configurable: true });
  Object.defineProperty(player, 'position', { get: () => 0, configurable: true });
  Object.assign(player, { play: async () => {}, stop: () => {}, timeAt: (t: number) => t - 12 });
  Object.assign(recorder, {
    open: async () => { mic.open = true; }, close: () => { mic.open = false; }, start: () => { mic.starts++; }, discard: () => { mic.waiting = false; }, level: () => ({ peak: 0, rms: 0 }),
    stop: async () => {
      if (mic.silent) throw new Error('No sound arrived from the input.');
      mic.waiting = mic.stops++ < mic.refusals;
      if (mic.waiting) throw new Error('There isn\'t enough memory. Stop it again.');
      return { audio: new AudioBuffer({ length: 5 * 44100, numberOfChannels: 1, sampleRate: 44100 }), startedAt: 10, latency: 0 };
    },
  });
  ui.recording.useInput.setState({ armed: [], several: false, monitoring: 'off' });
  ui.song.useApp.setState({ screen: 'studio' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
async function recordThreeSeconds() {
  studio().selectTrack(studio().project.tracks[1]!.id);
  await ui.recording.toggleRecording();
  clock = 15;
  await ui.recording.toggleRecording();
}

it('finishes a pending pad from the main Record button without starting another take', async () => {
  const { useTransportState } = ui.session;
  const finish = vi.fn(async () => useTransportState.setState({ padTake: null }));
  useTransportState.setState({ padTake: finish });
  expect(await ui.song.settled()).toBe(false);
  await ui.recording.toggleRecording();
  expect(finish).toHaveBeenCalledOnce();
  expect(mic.starts).toBe(0);
  expect(ui.recording.isRecording()).toBe(false);
});

it('stops the same recording again when the recorder could not finish it', async () => {
  await recordThreeSeconds();
  expect([recording(), ui.recording.isRecording(), clips().length]).toEqual([true, true, 0]);
  expect(discardButton()).toBeDefined();
  // The song can't be left, and nothing else may record with the same recorder.
  const { id } = studio().project;
  await ui.song.closeSong();
  expect([studio().project.id, ui.song.useApp.getState().screen]).toEqual([id, 'studio']);
  expect(mic.open).toBe(false);
  await expect(ui.recording.openInput()).rejects.toThrow('waiting');
  // Much later: the clip is still as long as what was recorded.
  clock = 60;
  await ui.recording.toggleRecording();
  expect([mic.starts, mic.stops, recording(), clips().length]).toEqual([1, 2, false, 1]);
  expect(clips()[0]).toMatchObject({ start: 0, offset: 2 });
  expect(clips()[0]!.duration).toBeCloseTo(3);
  expect(discardButton()).toBeUndefined();
  await ui.recording.toggleRecording();
  expect(mic.starts).toBe(2);
  clock = 70;
  await ui.recording.toggleRecording();
});

it('keeps a finished recording that could not be stored, and does not ask the recorder twice', async () => {
  mic.refusals = 0;
  const { audio } = ui.session;
  const put = vi.spyOn(audio, 'put').mockImplementationOnce(() => { throw new Error('Out of memory'); });
  await recordThreeSeconds();
  expect([recording(), clips().length]).toEqual([true, 0]);
  ui.shortcuts.playOrStop();
  await expect.poll(recording).toBe(false);
  expect([mic.starts, mic.stops, clips().length]).toEqual([1, 1, 1]);
  put.mockRestore();
});

it('keeps it when the microphone was unplugged as well', async () => {
  studio().selectTrack(studio().project.tracks[1]!.id);
  await ui.recording.toggleRecording();
  clock = 15;
  ui.recording.recorder.onLost!();
  await expect.poll(() => mic.stops).toBe(1);
  await expect.poll(discardButton).toBeDefined();
  expect(recording()).toBe(true);
  await ui.recording.toggleRecording();
  expect([recording(), clips().length]).toEqual([false, 1]);
});

it('throws it away only after asking', async () => {
  mic.refusals = Infinity;
  await recordThreeSeconds();
  discardButton()!.run();
  expect(recording()).toBe(true);
  asked.done();
  await expect.poll(recording).toBe(false);
  expect(clips()).toEqual([]);
  mic.refusals = 0;
  await recordThreeSeconds();
  expect([mic.starts, clips().length]).toEqual([2, 1]);
});

it('has nothing to try again when no sound arrived', async () => {
  mic.silent = true;
  await recordThreeSeconds();
  expect([recording(), ui.recording.isRecording(), discardButton()]).toEqual([false, false, undefined]);
  expect(ui.toast.useToasts.getState().toasts.at(-1)!.text).toContain('No sound arrived');
  mic.silent = false;
  mic.refusals = 0;
  await recordThreeSeconds();
  expect([mic.starts, clips().length]).toEqual([2, 1]);
});

it('does not hold on to a recording that ended during the count-in', async () => {
  studio().selectTrack(studio().project.tracks[1]!.id);
  await ui.recording.toggleRecording();
  clock = 11;
  await ui.recording.toggleRecording();
  expect([recording(), clips().length]).toEqual([false, 0]);
});

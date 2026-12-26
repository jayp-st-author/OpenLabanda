import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Block, joinBlocks, Recorder } from '../src/engine/recorder.ts';
import { SR } from './engine-kit.ts';

let ctx: AudioContext;
let recorder: Recorder;
let asked: MediaStreamConstraints | undefined;
let refuse: string | null;
const track = { stop: vi.fn(), getSettings: () => ({ latency: 0.01 }), onended: null as (() => void) | null };

beforeEach(() => {
  refuse = null;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        asked = c;
        if (refuse) throw Object.assign(new Error('x'), { name: refuse });
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      },
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'm', label: '' }, { kind: 'videoinput', deviceId: 'v', label: '' }],
    },
  });
  ctx = new AudioContext({ sampleRate: SR });
  // A counter instead of a microphone: any lost or repeated sample shows.
  ctx.createMediaStreamSource = () => {
    const buffer = ctx.createBuffer(1, 5 * SR, SR);
    buffer.copyToChannel(new Float32Array(5 * SR).map((_, i) => i / 2 ** 20), 0);
    const s = new AudioBufferSourceNode(ctx, { buffer });
    s.start(0);
    return s as unknown as MediaStreamAudioSourceNode;
  };
  recorder = new Recorder(ctx);
});
afterEach(async () => {
  recorder.close();
  vi.unstubAllGlobals();
  await ctx.close();
});

test('records every sample, unprocessed, and says when and how late', async () => {
  await recorder.open({ deviceId: 'm' });
  expect(asked!.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, deviceId: { exact: 'm' } });
  recorder.start();
  // By the sound's own clock: on a busy computer it runs behind the wall clock.
  const until = ctx.currentTime + 0.4;
  await vi.waitFor(() => expect(ctx.currentTime).toBeGreaterThan(until), 10_000);
  expect(recorder.level().peak).toBeGreaterThan(0);
  recorder.calibration = 0.005;
  const take = await recorder.stop();
  expect(take.audio.duration).toBeGreaterThan(0.25);
  const d = take.audio.getChannelData(0);
  const first = Math.round(d[0]! * 2 ** 20);
  expect(d.every((v, i) => Math.round(v * 2 ** 20) === first + i)).toBe(true);
  expect(take.audio.length).toBe(d.length);
  expect(take.startedAt).toBeGreaterThan(0);
  expect(take.latency).toBeCloseTo((ctx.outputLatency || ctx.baseLatency || 0) + 0.015, 3);
  recorder.close();
  expect(track.stop).toHaveBeenCalled();
});

test('an input that is allowed too late is let go again', async () => {
  const answers: (() => void)[] = [];
  const made: { stop: ReturnType<typeof vi.fn> }[] = [];
  navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
    const t = { ...track, stop: vi.fn() };
    made.push(t);
    answers.push(() => resolve({ getAudioTracks: () => [t], getTracks: () => [t] } as unknown as MediaStream));
  });
  const [first, second] = [recorder.open(), recorder.open()];
  answers[1]!();
  answers[0]!();
  await Promise.all([first, second]);
  expect(made.map((t) => t.stop.mock.calls.length)).toEqual([1, 0]);
  expect(recorder.isOpen).toBe(true);
  // Closed while the browser is still asking.
  const third = recorder.open();
  recorder.close();
  answers[2]!();
  await third;
  expect([made.map((t) => t.stop.mock.calls.length), recorder.isOpen]).toEqual([[1, 1, 1], false]);
});

test('a take survives closing the input, and a failure to finish it', async () => {
  await recorder.open();
  recorder.start();
  await new Promise((r) => setTimeout(r, 300));
  const taking = recorder.stop();
  recorder.close();
  expect((await taking).audio.duration).toBeGreaterThan(0.1);

  await recorder.open();
  recorder.start();
  await new Promise((r) => setTimeout(r, 300));
  const full = vi.spyOn(ctx, 'createBuffer').mockImplementation(() => { throw new RangeError('out of memory'); });
  await expect(recorder.stop()).rejects.toThrow('still here');
  full.mockRestore();
  recorder.close();
  expect((await recorder.stop()).audio.duration).toBeGreaterThan(0.1);
  await expect(recorder.stop()).rejects.toThrow('Nothing is being recorded');
});

test('a take that waits is not lost to the next one, and can be given up', async () => {
  await recorder.open();
  recorder.start();
  await new Promise((r) => setTimeout(r, 200));
  expect(recorder.unfinished).toBe(false);
  const full = vi.spyOn(ctx, 'createBuffer').mockImplementation(() => { throw new RangeError('out of memory'); });
  await expect(recorder.stop()).rejects.toThrow('still here');
  full.mockRestore();
  expect(recorder.unfinished).toBe(true);
  expect(() => recorder.start()).toThrow('still waiting');
  expect([recorder.recording, recorder.unfinished]).toEqual([false, true]);
  recorder.discard();
  expect(recorder.unfinished).toBe(false);
  await expect(recorder.stop()).rejects.toThrow('Nothing is being recorded');
  // Stopped before anything came in: nothing to finish either.
  (recorder as unknown as { capture: AudioWorkletNode }).capture.port.postMessage = () => {};
  recorder.start();
  await expect(recorder.stop()).rejects.toThrow('No sound arrived');
  expect(recorder.unfinished).toBe(false);
});

test('hands out the sound while it records, all of it by the end', async () => {
  await recorder.open();
  const pieces: Block[][] = [];
  recorder.start((blocks) => pieces.push(blocks));
  await vi.waitFor(() => expect(pieces.length).toBe(1), 5000);
  // What a crash at this moment would leave.
  expect(joinBlocks(ctx, pieces.flat())!.audio.duration).toBeGreaterThan(1.9);
  await new Promise((r) => setTimeout(r, 300));
  const { audio, startedAt } = await recorder.stop();
  const copy = joinBlocks(ctx, pieces.flat())!;
  expect([pieces.length, copy.startedAt, copy.audio.length]).toEqual([2, startedAt, audio.length]);
  const [a, b] = [audio.getChannelData(0), copy.audio.getChannelData(0)];
  expect(a.every((v, i) => v === b[i])).toBe(true);
});

test('explains what went wrong', async () => {
  for (const [name, text] of [['NotAllowedError', 'allowed'], ['NotFoundError', 'No microphone'], ['OverconstrainedError', 'isn\'t connected']]) {
    refuse = name!;
    await expect(recorder.open()).rejects.toThrow(text);
  }
  await expect(recorder.stop()).rejects.toThrow('Nothing is being recorded');
  expect(await recorder.devices()).toEqual([{ id: 'm', name: 'Input 1' }]);
  vi.stubGlobal('navigator', {});
  await expect(recorder.open()).rejects.toThrow('https');
});

test('keeps the channels of an interface apart, and hands out only the ones asked for', async () => {
  ctx.createMediaStreamSource = () => {
    const buffer = ctx.createBuffer(2, 5 * SR, SR);
    buffer.copyToChannel(new Float32Array(5 * SR).fill(0.25), 0);
    buffer.copyToChannel(new Float32Array(5 * SR).map((_, i) => i / 2 ** 20 + 0.5), 1);
    const s = new AudioBufferSourceNode(ctx, { buffer });
    s.start(0);
    return s as unknown as MediaStreamAudioSourceNode;
  };
  const settings = vi.spyOn(track, 'getSettings').mockReturnValue({ latency: 0.01, channelCount: 2 } as never);
  await expect(recorder.open({ channels: [3] })).rejects.toThrow('only 2 channels');
  await recorder.open({ channels: [0, 1] });
  expect((asked!.audio as MediaTrackConstraints).channelCount).toEqual({ ideal: 2 });
  await new Promise((r) => setTimeout(r, 150));
  expect(recorder.level([0]).peak).toBeCloseTo(0.25, 3);
  expect(recorder.level([1]).peak).toBeGreaterThan(0.5);
  const pieces: Block[][] = [];
  recorder.start((blocks) => pieces.push(blocks), [1]);
  await new Promise((r) => setTimeout(r, 200));
  const { audio } = await recorder.stop();
  expect([audio.numberOfChannels, pieces.flat()[0]!.data.length]).toEqual([1, 1]);
  expect(audio.getChannelData(0).every((v) => v >= 0.5)).toBe(true);
  settings.mockRestore();
});

test('goes on until what was played at the moment of stopping has come in', async () => {
  await recorder.open();
  recorder.start();
  await new Promise((r) => setTimeout(r, 200));
  recorder.calibration = 0.15;
  const stopped = ctx.currentTime;
  const { audio, startedAt, latency } = await recorder.stop();
  expect(startedAt + audio.duration).toBeGreaterThanOrEqual(stopped + latency);
});

test('closing the input or a second start never costs what was recorded', async () => {
  await recorder.open();
  const pieces: Block[][] = [];
  recorder.start((blocks) => pieces.push(blocks));
  await new Promise((r) => setTimeout(r, 300));
  expect(() => recorder.start()).toThrow('recording already');
  recorder.close();
  expect([recorder.isOpen, recorder.recording, recorder.unfinished, pieces.length]).toEqual([false, false, true, 1]);
  expect((await recorder.stop()).audio.duration).toBeGreaterThan(0.05);
  // And nothing of the closed input gets into the next recording.
  await recorder.open();
  recorder.start();
  await new Promise((r) => setTimeout(r, 300));
  const { audio } = await recorder.stop();
  const data = new Float32Array(audio.length);
  audio.copyFromChannel(data, 0);
  expect(data.every((v, i) => !i || Math.round((v - data[i - 1]!) * 2 ** 20) === 1)).toBe(true);
});

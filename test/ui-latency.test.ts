/** The latency test and a recording after it, through a pretended speaker and microphone with a known delay between them. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { AudioRegion } from '../src/model/types.ts';
import { studio, ui } from './ui-kit.ts';

const SR = 44100;
class Real extends AudioContext { constructor() { super({ sampleRate: SR, sinkId: { type: 'none' } } as AudioContextOptions); } }
// The kit puts a context there that never runs. This one runs, without the computer's sound output.
Object.defineProperty(globalThis, 'AudioContext', { get: () => Real, set() {}, configurable: true });

/** What the equipment really takes, and what it says it takes. */
const LATE = 0.143;
const SAYS = 0.03;
/** The way from the speakers to the microphone. */
let air: GainNode;
const mic = { track: { stop() {}, getSettings: () => ({ latency: SAYS, channelCount: 1 }), onended: null as (() => void) | null } };
let inputs: typeof import('../src/ui/inputs.ts');
let testLatency: typeof import('../src/ui/latency-test.ts')['testLatency'];

beforeAll(async () => {
  inputs = await import('../src/ui/inputs.ts');
  ({ testLatency } = await import('../src/ui/latency-test.ts'));
  const { ctx } = ui.session.player;
  air = new GainNode(ctx, { gain: 0.4 });
  // Everything that goes to the speakers goes through the air as well, except what only keeps the recorder running.
  const { connect } = AudioNode.prototype;
  vi.spyOn(AudioNode.prototype, 'connect').mockImplementation(function (this: AudioNode, ...args: unknown[]) {
    const recorders = inputs.recorders() as unknown as { capture: AudioNode | null }[];
    if (args[0] === ctx.destination && !recorders.some((r) => r.capture === this)) (connect as (to: AudioNode) => void).call(this, air);
    return (connect as (...a: unknown[]) => AudioNode).apply(this, args);
  } as typeof connect);
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [mic.track], getTracks: () => [mic.track] }), enumerateDevices: async () => [] },
  });
  ctx.createMediaStreamSource = () => {
    const delay = new DelayNode(ctx, { maxDelayTime: 1, delayTime: LATE });
    (connect as (to: AudioNode) => void).call(air, delay);
    return delay as unknown as MediaStreamAudioSourceNode;
  };
});
beforeEach(() => {
  air.gain.value = 0.4;
  inputs.releaseInput();
  inputs.useInput.setState({ calibration: {}, tracks: {}, several: false });
  ui.song.useApp.setState({ screen: 'studio' });
});
afterAll(async () => { inputs.releaseInput(); await ui.session.player.ctx.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const guitar = () => studio().project.tracks[1]!;
const never = new AbortController().signal;

it('sets the correction that puts the next recording within a millisecond of its place', async () => {
  const { setMetronome } = await import('../src/ui/metronome.ts');
  setMetronome({ countIn: 0 });
  // A single tick, one second into the song, that the microphone hears.
  const tick = new AudioBuffer({ length: SR, numberOfChannels: 1, sampleRate: SR });
  tick.copyToChannel(new Float32Array(20).fill(0.9), 0);
  ui.session.audio.put('tick', tick);
  studio().edit('Test', (p) => ({
    ...p, assets: { ...p.assets, tick: { id: 'tick', name: 'tick', kind: 'audio', ext: 'wav', duration: 1 } },
    tracks: p.tracks.map((t, i) => (i ? t : { ...t, regions: [{ ...(t.regions[0] as AudioRegion), assetId: 'tick', start: 1, duration: 1, offset: 0 }] })),
  }));
  await inputs.arm(guitar());
  // Heard during the clicks, it would play them a second time. Afterwards it goes on.
  inputs.setMonitoring([guitar().id], 'direct');
  const testing = testLatency(guitar().id, never);
  await expect.poll(() => inputs.recorder.recording).toBe(true);
  expect(inputs.monitorDelay(guitar().id)).toBeNull();
  const found = await testing;
  expect(inputs.monitorDelay(guitar().id)).not.toBeNull();
  inputs.setMonitoring([guitar().id], 'off');
  expect(Math.abs(found.total - LATE)).toBeLessThan(0.001);
  expect(inputs.correctionOf('')).toBeCloseTo(found.total - found.reported, 9);
  // What a recording is moved by is the whole delay: the part that was reported already isn't counted twice.
  expect(Math.abs(inputs.recorder.latency - LATE)).toBeLessThan(0.001);

  await ui.recording.toggleRecording();
  await new Promise((r) => setTimeout(r, 1500));
  await ui.recording.toggleRecording();
  const clip = guitar().regions.at(-1) as AudioRegion;
  const sound = ui.session.audio.get(clip.assetId)!;
  const data = new Float32Array(sound.length);
  sound.copyFromChannel(data, 0);
  const at = data.findIndex((v) => Math.abs(v) > 0.1) / SR;
  expect(at).toBeGreaterThan(0);
  expect(Math.abs(clip.start + at - clip.offset - 1)).toBeLessThan(0.001);
}, 25_000);

it('changes nothing when it hears no clicks, is stopped or loses the microphone, and lets go of it', async () => {
  inputs.useInput.setState({ calibration: { '': 0.02 } });
  const { id } = guitar();
  const cancel = new AbortController();
  // As in the dialog, which opens the input and lets go of it when it closes.
  await inputs.lookAt(id);
  const stopped = testLatency(id, cancel.signal);
  await expect.poll(() => inputs.recorder.recording).toBe(true);
  await expect(testLatency(id, never)).rejects.toThrow('Stop recording first');
  await inputs.lookAt(null);
  cancel.abort();
  await expect(stopped).rejects.toThrow('abort');
  expect([inputs.recorder.isOpen, ui.recording.isRecording()]).toEqual([false, false]);

  const lost = testLatency(id, never);
  await expect.poll(() => inputs.recorder.recording).toBe(true);
  mic.track.onended!();
  await expect(lost).rejects.toThrow('was disconnected');
  expect([inputs.recorder.isOpen, ui.recording.isRecording()]).toEqual([false, false]);

  air.gain.value = 0;
  await expect(testLatency(id, never)).rejects.toThrow('didn\'t reach the microphone');
  expect(inputs.useInput.getState().calibration).toEqual({ '': 0.02 });
}, 25_000);

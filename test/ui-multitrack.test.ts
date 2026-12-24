/** Two interfaces, three tracks at once: the real recorder, player and store, with made-up devices. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Monitor } from '../src/engine/monitor.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { studio, ui } from './ui-kit.ts';

let toEffect: typeof import('../src/ui/dock/chain.ts')['toEffect'];
beforeAll(async () => { ({ toEffect } = await import('../src/ui/dock/chain.ts')); });

const SR = 44100;
class Real extends AudioContext { constructor() { super({ sampleRate: SR, sinkId: { type: 'none' } } as AudioContextOptions); } }
// The kit puts a context there that never runs. This one runs, without the computer's sound output.
Object.defineProperty(globalThis, 'AudioContext', { get: () => Real, set() {}, configurable: true });

/** Every sample says when it came in and through which channel, so a shift or a mix-up of one shows. */
const code = (frame: number, channel: number) => (frame % 2 ** 18 + channel * 2 ** 18) / 2 ** 21;
const decode = (v: number) => { const n = Math.round(v * 2 ** 21); return { channel: Math.floor(n / 2 ** 18), frame: n % 2 ** 18 }; };
/** `first` is the number of the first channel; `late` what the device says about its delay. */
const DEVICES: Record<string, { channels: number; first: number; late: number }> = {
  desk: { channels: 2, first: 0, late: 0.01 }, usb: { channels: 1, first: 2, late: 0.03 },
};
const opened: string[] = [];

beforeEach(() => {
  const { ctx } = ui.session.player;
  opened.length = 0;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async ({ audio }: { audio: { deviceId: { exact: string } } }) => {
        const id = audio.deviceId.exact;
        opened.push(id);
        const track = { stop() {}, getSettings: () => ({ latency: DEVICES[id]!.late, channelCount: DEVICES[id]!.channels }) };
        return { id, getAudioTracks: () => [track], getTracks: () => [track] };
      },
      enumerateDevices: async () => [],
    },
  });
  ctx.createMediaStreamSource = (stream: MediaStream) => {
    const { channels, first } = DEVICES[stream.id]!;
    const buffer = ctx.createBuffer(channels, 5 * SR, SR);
    const start = Math.ceil((ctx.currentTime + 0.3) * SR / 128) * 128;
    for (let c = 0; c < channels; c++) buffer.copyToChannel(new Float32Array(5 * SR).map((_, i) => code(start + i, first + c)), c);
    const s = new AudioBufferSourceNode(ctx, { buffer });
    s.start(start / SR);
    return s as unknown as MediaStreamAudioSourceNode;
  };
  ui.song.useApp.setState({ screen: 'studio' });
});
afterAll(async () => { ui.recording.releaseInput(); await ui.session.player.ctx.close(); vi.unstubAllGlobals(); });

/** The devices need a moment before they make a sound, more on a busy computer. */
const sounding = async (ids: string[]) => {
  const { inputLevel } = await import('../src/ui/inputs.ts');
  await vi.waitFor(() => { for (const id of ids) expect(inputLevel(id).peak).toBeGreaterThan(0); }, 5000);
};
const addThird = () => studio().edit('Add track', (p) => ({ ...p, tracks: [...p.tracks, { ...p.tracks[1]!, id: 'third', name: 'Bass', regions: [] }] }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('records three tracks from two devices in one step, each from its own channel, lined up to the sample', async () => {
  const inputs = await import('../src/ui/inputs.ts');
  const { setMetronome } = await import('../src/ui/metronome.ts');
  setMetronome({ countIn: 0 });
  addThird();
  // Hearing yourself through an effect must not change what is recorded.
  studio().edit('Add effect', (p) => ({ ...p, tracks: p.tracks.map((t, i) => (i === 1 ? { ...t, effects: [toEffect({ type: 'overdrive', params: {} })] } : t)) }));
  const [a, b, c] = [1, 3, 0].map((i) => studio().project.tracks[i]!);
  await inputs.setTrackInput(a!.id, { deviceId: 'desk', channels: [0] });
  await inputs.setTrackInput(b!.id, { deviceId: 'desk', channels: [1] });
  await inputs.setTrackInput(c!.id, { deviceId: 'usb', channels: [0] });
  await inputs.arm(a!);
  await inputs.arm(b!, true);
  await inputs.arm(c!, true);
  expect(inputs.useInput.getState().armed).toEqual([a!.id, b!.id, c!.id]);
  // One stream for both tracks on one device.
  expect(opened).toEqual(['desk', 'usb']);
  inputs.setMonitoring([a!.id], 'effects');
  await vi.waitFor(() => expect(inputs.monitorDelay(a!.id)).not.toBeNull(), 5000);
  const delay = inputs.monitorDelay(a!.id)!;
  expect(delay.effects).toBeGreaterThan(0);
  expect(delay.total).toBeCloseTo(inputs.sourceOf(a!.id).recorder.latency + delay.effects, 6);
  expect(delay.causes.reduce((sum, x) => sum + x.seconds, 0)).toBeCloseTo(delay.effects, 6);

  await sounding([a!.id, b!.id, c!.id]);
  const steps = studio().past.length;
  const before = studio().project;
  await ui.recording.toggleRecording();
  await wait(700);
  for (const t of [a, b, c]) expect(inputs.inputLevel(t!.id).peak).toBeGreaterThan(0);
  expect(ui.recording.liveTakes().map((t) => t.trackId)).toEqual([a!.id, b!.id, c!.id]);
  await ui.recording.toggleRecording();
  expect(studio().past.length).toBe(steps + 1);

  const heard = [a, b, c].map((t) => {
    const clip = (studio().project.tracks.find((x) => x.id === t!.id)!.regions as AudioRegion[]).find((r) => !before.assets[r.assetId])!;
    const sound = ui.session.audio.get(clip.assetId)!;
    const data = sound.getChannelData(0);
    const at = Math.round(clip.offset * SR);
    expect([clip.start, sound.numberOfChannels]).toEqual([0, 1]);
    expect(clip.duration).toBeGreaterThan(0.4);
    // It goes on until what was played at the end had come in.
    expect(sound.duration).toBeGreaterThanOrEqual(clip.offset + clip.duration);
    const first = decode(data[at]!);
    // Dry, and without a gap: every sample is the one after the last.
    expect(data.subarray(at, at + 10_000).every((v, i) => decode(v).frame === first.frame + i && decode(v).channel === first.channel)).toBe(true);
    return first;
  });
  expect(heard.map((h) => h.channel)).toEqual([0, 1, 2]);
  expect(heard[1]!.frame).toBe(heard[0]!.frame);
  // The other device is 20 ms later, and is moved by that.
  expect(Math.abs(heard[2]!.frame - heard[0]!.frame - 0.02 * SR)).toBeLessThanOrEqual(1);

  studio().undo();
  expect(studio().project).toBe(before);
}, 20_000);

it('records played notes next to a microphone, and arms one track at a time unless asked', async () => {
  const inputs = await import('../src/ui/inputs.ts');
  inputs.useInput.setState({ armed: [], several: false, monitoring: {} });
  const [, guitar, keys] = studio().project.tracks;
  await inputs.setTrackInput(guitar!.id, { deviceId: 'desk', channels: [0, 1] });
  await inputs.arm(keys!);
  await inputs.arm(guitar!);
  expect(inputs.useInput.getState().armed).toEqual([guitar!.id]);
  await inputs.setInput({ several: true });
  await inputs.arm(keys!);
  expect(inputs.useInput.getState().armed).toEqual([guitar!.id, keys!.id]);
  const steps = studio().past.length;
  await ui.recording.toggleRecording();
  await wait(300);
  ui.session.noteOn(keys!.id, 60, 0.8);
  await wait(150);
  ui.session.noteOff(keys!.id, 60);
  await wait(100);
  await ui.recording.toggleRecording();
  expect(studio().past.length).toBe(steps + 1);
  const tracks = studio().project.tracks;
  const clip = tracks[1]!.regions.at(-1) as AudioRegion;
  expect(ui.session.audio.get(clip.assetId)!.numberOfChannels).toBe(2);
  const notes = tracks[2]!.regions.at(-1)!;
  expect(notes.type === 'midi' && notes.notes.map((n) => n.pitch)).toEqual([60]);
}, 20_000);

it('loses nothing when a track is deleted and an input dialog opens while recording, and shows Stop at once', async () => {
  const inputs = await import('../src/ui/inputs.ts');
  inputs.releaseInput();
  inputs.useInput.setState({ several: false });
  addThird();
  const [other, a, , b] = studio().project.tracks;
  await inputs.setTrackInput(a!.id, { deviceId: 'desk', channels: [0] });
  await inputs.setTrackInput(b!.id, { deviceId: 'usb', channels: [0] });
  await inputs.setTrackInput(other!.id, { deviceId: 'desk', channels: [1] });
  await inputs.arm(a!);
  await inputs.arm(b!, true);
  inputs.setMonitoring([a!.id, b!.id, other!.id], 'direct');
  await sounding([a!.id, b!.id]);
  opened.length = 0;
  const { assets } = studio().project;
  await ui.recording.toggleRecording();
  await wait(500);
  studio().edit('Delete track', (p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== a!.id) }));
  await inputs.lookAt(b!.id);
  await inputs.lookAt(null);
  // Listening to a track that isn't armed ends with its dialog.
  await inputs.lookAt(other!.id);
  expect(inputs.monitorDelay(other!.id)).not.toBeNull();
  await inputs.lookAt(null);
  expect([inputs.monitorDelay(other!.id), inputs.monitorDelay(b!.id) === null]).toEqual([null, false]);
  await wait(300);
  const stopping = ui.recording.toggleRecording();
  const { playing, finishing } = ui.session.useTransportState.getState();
  expect([playing, finishing]).toEqual([false, true]);
  // Both devices go while the end is still coming in.
  for (const r of inputs.recorders()) r.onLost!();
  await stopping;
  expect(ui.session.useTransportState.getState()).toMatchObject({ recording: false, finishing: false });
  expect(opened).toEqual([]);
  const made = studio().project.tracks.flatMap((t) => (t.regions as AudioRegion[]).filter((r) => r.assetId && !assets[r.assetId]).map((r) => [t.name, r] as const));
  expect(made.map(([name]) => name).sort()).toEqual([a!.name, b!.name].sort());
  for (const [name, clip] of made) {
    const data = ui.session.audio.get(clip.assetId)!.getChannelData(0);
    const at = Math.round((clip.offset + clip.duration) * SR) - 2000;
    // The right device, and right up to the end.
    expect(decode(data[at]!).channel).toBe(name === a!.name ? 0 : 2);
    expect(clip.duration).toBeGreaterThan(0.4);
  }
}, 20_000);

it('hears each track its own way, and leaves the others alone when one is changed, disarmed or howls', async () => {
  const inputs = await import('../src/ui/inputs.ts');
  inputs.releaseInput();
  studio().edit('Add effect', (p) => ({ ...p, tracks: p.tracks.map((t, i) => (i < 2 ? { ...t, effects: [toEffect({ type: 'overdrive', params: {} })] } : t)) }));
  const [a, b] = studio().project.tracks;
  await inputs.setTrackInput(a!.id, { deviceId: 'desk', channels: [0] });
  await inputs.setTrackInput(b!.id, { deviceId: 'usb', channels: [0] });
  await inputs.arm(a!, true);
  await inputs.arm(b!, true);
  const heard = () => [a!, b!].map((t) => inputs.monitorDelay(t.id) !== null);
  expect(heard()).toEqual([false, false]);
  inputs.setMonitoring([a!.id], 'direct');
  inputs.setMonitoring([b!.id], 'effects');
  expect(inputs.monitorDelay(a!.id)!.effects).toBe(0);
  expect(inputs.monitorDelay(b!.id)!.effects).toBeGreaterThan(0);

  const closed = vi.spyOn(Monitor.prototype, 'close');
  opened.length = 0;
  inputs.setMonitoring([a!.id], 'effects');
  expect([heard(), closed.mock.calls.length]).toEqual([[true, true], 1]);
  // The first device goes, and the second stays open as it is.
  await inputs.arm(a!, true);
  expect([heard(), closed.mock.calls.length, opened]).toEqual([[false, true], 2, []]);
  expect(inputs.recorder.isOpen).toBe(true);
  // Armed again, it is silent until somebody asks to hear it.
  await inputs.arm(a!, true);
  expect([heard(), inputs.monitoringOf(a!.id), closed.mock.calls.length, opened]).toEqual([[false, true], 'off', 2, ['desk']]);

  inputs.setMonitoring([a!.id, b!.id], 'direct');
  expect(heard()).toEqual([true, true]);
  const { HearYourself } = await import('../src/ui/dialogs/InputDialog.tsx');
  const shown = renderToStaticMarkup(createElement(HearYourself, { trackId: a!.id }));
  for (const text of ['Use this for all 2 armed tracks', 'All armed tracks are set to this.', 'aria-pressed="true">Direct']) expect(shown).toContain(text);
  // The place of the message is there before the message, or screen readers miss it.
  inputs.setMonitoring([b!.id], 'effects');
  expect(renderToStaticMarkup(createElement(HearYourself, { trackId: a!.id }))).toContain('role="status"></p>');
  inputs.setMonitoring([b!.id], 'direct');
  expect(renderToStaticMarkup(createElement(HearYourself, { trackId: 'not armed' }))).not.toContain('Use this for all');
  let loud: Monitor | undefined;
  const latency = vi.spyOn(Monitor.prototype, 'latency', 'get').mockImplementation(function (this: Monitor) { loud = this; return 0; });
  inputs.monitorDelay(b!.id);
  latency.mockRestore();
  loud!.onHowl!();
  expect([heard(), inputs.monitoringOf(b!.id)]).toEqual([[true, false], 'off']);
  expect(ui.toast.useToasts.getState().toasts.at(-1)!.text).toContain(`on ${b!.name}`);
  expect(localStorage.getItem('openlab:input')).not.toContain('monitoring');
  closed.mockRestore();
}, 20_000);

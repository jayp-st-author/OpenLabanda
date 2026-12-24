/** Who may hold the microphone, and that nothing being recorded gets lost. */
import { beforeEach, expect, it } from 'vitest';
import { newProject } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { studio, ui } from './ui-kit.ts';

const track = (i: number) => studio().project.tracks[i]!;
const recording = () => ui.session.useTransportState.getState().recording;
const texts = () => ui.toast.useToasts.getState().toasts.map((t) => t.text).join(' ');

/** A microphone that is only pretended, and a player whose song starts at context second 12. */
const mic = { open: false, finish: Promise.resolve() };
let clock = 10;
function pretend(): void {
  const { recorder } = ui.recording;
  const { player } = ui.session;
  Object.assign(mic, { open: false, finish: Promise.resolve() });
  clock = 10;
  Object.defineProperty(recorder, 'isOpen', { get: () => mic.open, configurable: true });
  Object.defineProperty(player.ctx, 'currentTime', { get: () => clock, configurable: true });
  Object.defineProperty(player, 'position', { get: () => 0, configurable: true });
  Object.assign(player, { play: async () => {}, stop: () => {}, timeAt: (t: number) => t - 12 });
  Object.assign(recorder, {
    open: async () => { mic.open = true; }, close: () => { mic.open = false; }, start: () => {}, level: () => ({ peak: 0, rms: 0 }),
    stop: async () => {
      await mic.finish;
      return { audio: new AudioBuffer({ length: 5 * 44100, numberOfChannels: 1, sampleRate: 44100 }), startedAt: 10, latency: 0 };
    },
  });
}
beforeEach(() => {
  ui.recording.useInput.setState({ armed: [], several: false, monitoring: {} });
  ui.song.useApp.setState({ screen: 'studio' });
});

// Uses the real recorder, so it comes before the pretended one.
it('lets go of a microphone that is allowed after the track was disarmed', async () => {
  let allow = () => {};
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped++; } }], getAudioTracks: () => [] };
  Object.assign(navigator, { mediaDevices: { getUserMedia: () => new Promise((resolve) => { allow = () => resolve(stream); }) } });
  const arming = ui.recording.arm(track(1));
  await ui.recording.arm(track(1));
  allow();
  await arming;
  expect([stopped, ui.recording.recorder.isOpen, ui.recording.useInput.getState().armed]).toEqual([1, false, []]);
});

it('keeps the microphone after the input dialog only for an armed audio track', async () => {
  pretend();
  await ui.recording.arm(track(2));
  await ui.recording.openInput();
  ui.recording.closeUnlessArmed();
  expect(mic.open).toBe(false);
  await ui.recording.arm(track(1));
  ui.recording.closeUnlessArmed();
  expect(mic.open).toBe(true);
});

it('lets go of the microphone when the song or the armed track goes', async () => {
  pretend();
  const inputs = await import('../src/ui/inputs.ts');
  const listen = async () => {
    await ui.recording.arm(track(1));
    inputs.setMonitoring([track(1).id], 'direct');
    expect([mic.open, inputs.monitoringOf(track(1).id)]).toEqual([true, 'direct']);
  };
  const quiet = () => {
    const { armed, monitoring } = ui.recording.useInput.getState();
    expect([mic.open, armed, monitoring]).toEqual([false, [], {}]);
  };
  const { project } = studio();
  await listen();
  // The same song again, as when an older version comes back.
  await ui.song.openProject(project);
  quiet();
  await listen();
  ui.actions.deleteTrack(track(1).id);
  quiet();
  studio().undo();
  await listen();
  await ui.song.closeSong();
  quiet();
});

it('takes a fresh microphone after one was unplugged, and keeps what it recorded', async () => {
  pretend();
  const { id } = track(1);
  await ui.recording.arm(track(1));
  await ui.recording.toggleRecording();
  clock = 15;
  ui.recording.recorder.onLost!();
  await expect.poll(() => [recording(), mic.open]).toEqual([false, false]);
  const [clip] = studio().project.tracks.find((t) => t.id === id)!.regions as AudioRegion[];
  expect(clip!.duration).toBeCloseTo(3);
});

it('counts a recording as unsaved until its clip is on the track', async () => {
  pretend();
  const listeners = new Map<string, (e: Event) => void>();
  const old = globalThis.addEventListener;
  Object.assign(globalThis, {
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    addEventListener: (type: string, f: (e: Event) => void) => { listeners.set(type, f); },
  });
  const off = ui.song.watchLeaving();
  const warns = () => {
    let warned = false;
    listeners.get('beforeunload')!({ preventDefault: () => { warned = true; } } as Event);
    return warned;
  };
  try {
    expect(warns()).toBe(false);
    studio().selectTrack(track(1).id);
    await ui.recording.toggleRecording();
    expect(warns()).toBe(true);
    clock = 15;
    let done = () => {};
    mic.finish = new Promise((resolve) => { done = resolve; });
    const stopping = ui.recording.toggleRecording();
    expect(warns()).toBe(true);
    // Another song now would leave the recording without a track.
    const { id } = studio().project;
    await ui.song.openProject(newProject('Other')).catch(() => {});
    expect(studio().project.id).toBe(id);
    done();
    await stopping;
    expect([recording(), track(1).regions.length]).toEqual([false, 1]);
    await ui.song.saveNow();
    expect(warns()).toBe(false);
    // A sampler pad records through the same microphone.
    let pad = true;
    Object.defineProperty(ui.recording.recorder, 'recording', { get: () => pad, configurable: true });
    expect(warns()).toBe(true);
    await ui.song.closeSong();
    expect(studio().project.id).toBe(id);
    pad = false;
  } finally {
    off();
    Object.assign(globalThis, { addEventListener: old });
    Reflect.deleteProperty(globalThis, 'document');
  }
});

it('has no undo or redo while recording', async () => {
  pretend();
  ui.actions.changeTempo(90);
  ui.actions.changeTempo(100);
  const press = (keys: string) => ui.shortcuts.SHORTCUTS.find((s) => s.keys === keys)!.run!();
  studio().selectTrack(track(1).id);
  await ui.recording.toggleRecording();
  press('Ctrl+Z');
  expect(studio().project.bpm).toBe(100);
  expect(texts()).toContain('when the recording is over');
  clock = 15;
  await ui.recording.toggleRecording();
  press('Ctrl+Z');
  press('Ctrl+Z');
  expect(studio().project.bpm).toBe(120);
  await ui.recording.toggleRecording();
  press('Ctrl+Shift+Z');
  expect(studio().project.bpm).toBe(120);
  clock = 25;
  await ui.recording.toggleRecording();
});

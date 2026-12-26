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

it('records at once on a new track when none is chosen', async () => {
  pretend();
  studio().selectTrack(null);
  await ui.recording.toggleRecording();
  const made = studio().project.tracks.at(-1)!;
  expect([recording(), studio().project.tracks.length, ui.recording.useInput.getState().armed]).toEqual([true, 4, [made.id]]);
  clock = 15;
  await ui.recording.toggleRecording();
  expect(studio().project.tracks.at(-1)!.regions).toHaveLength(1);
});

it('records before the browser has allowed MIDI, which then joins in', async () => {
  pretend();
  const input = { id: 'keys', name: 'Keys', state: 'connected', onmidimessage: null as null | ((e: { data: number[] }) => void) };
  let allow = () => {};
  Object.assign(navigator, { requestMIDIAccess: () => new Promise((resolve) => { allow = () => resolve({ inputs: new Map([['keys', input]]) }); }) });
  Object.assign(ui.session.player, { noteOn: () => {}, noteOff: () => {} });
  try {
    studio().selectTrack(track(2).id);
    void ui.recording.toggleRecording();
    await expect.poll(recording).toBe(true);
    ui.session.noteOn(track(2).id, 60);
    await expect.poll(() => { allow(); return !!input.onmidimessage; }).toBe(true);
    input.onmidimessage!({ data: [0x90, 64, 100] });
    clock = 15;
    await ui.recording.toggleRecording();
    const clip = track(2).regions.at(-1)!;
    expect(clip.type === 'midi' && clip.notes.map((n) => n.pitch).sort()).toEqual([60, 64]);
  } finally {
    Reflect.deleteProperty(navigator, 'requestMIDIAccess');
  }
});

it('leaves the channel of the other tracks alone when one gets another', async () => {
  const { inputOf, setTrackInput } = await import('../src/ui/inputs.ts');
  const shown = inputOf(track(0).id).channels;
  await setTrackInput(track(1).id, { deviceId: '', channels: [3] });
  expect([inputOf(track(0).id).channels, inputOf(track(1).id).channels]).toEqual([shown, [3]]);
  // A new track begins with the one chosen last.
  expect(inputOf(ui.actions.createTrack('audio')).channels).toEqual([3]);
});

it('records on the chosen track when only Record had armed another, and on one armed by hand', async () => {
  pretend();
  const { NewTrackDialog } = await import('../src/ui/NewTrack.tsx');
  const { monitoringOf, setMonitoring } = await import('../src/ui/inputs.ts');
  const armed = () => ui.recording.useInput.getState().armed;
  const take = async () => { clock = 10; await ui.recording.toggleRecording(); clock = 15; await ui.recording.toggleRecording(); };
  const clips = () => studio().project.tracks.map((t) => t.regions.length);
  /** Voice or audio is the first button of the dialog. */
  const addVoice = () => (NewTrackDialog() as any).props.children.props.children[0].props.onClick();
  const [had] = [clips()];
  studio().selectTrack(track(1).id);
  await take();
  expect([armed(), mic.open]).toEqual([[track(1).id], true]);
  setMonitoring([track(1).id], 'direct');
  addVoice();
  expect([armed(), mic.open, monitoringOf(track(1).id)]).toEqual([[], false, 'off']);
  await take();
  expect(armed()).toEqual([track(3).id]);
  // Choosing another track is enough, also with several at once.
  ui.recording.useInput.setState({ several: true });
  studio().selectTrack(track(0).id);
  await take();
  expect([armed(), clips()]).toEqual([[track(0).id], [had![0]! + 1, had![1]! + 1, had![2], 1]]);
  // By hand it stays, whatever is chosen or added.
  ui.recording.useInput.setState({ several: false });
  await ui.recording.arm(track(3));
  addVoice();
  await take();
  expect([armed(), track(4).regions]).toEqual([[track(3).id], []]);
});

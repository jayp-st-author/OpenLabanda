/** Practice: which bars, how fast, how a slower stretch sounds, and that the song is left as it was. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attribute, closeAll, fire, refresh, settle, show } from './dock-kit.ts';
import { audio as sound, SR } from './engine-kit.ts';
import { mixOf, roundOf } from '../src/engine/practice.ts';
import { addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { Project } from '../src/model/types.ts';

const { audio, player, transport, useTransportState } = await import('../src/ui/session.ts');
const { aroundPlayhead, barsFrom, enterPractice, faster, loopOf, setPractice, startPractice, usePractice } = await import('../src/ui/practice/practice.ts');
const { openPractice } = await import('../src/ui/practice/PracticeDialog.tsx');
const { BottomBar } = await import('../src/ui/DockFrame.tsx');
const { DialogHost } = await import('../src/ui/dialogs/ask.tsx');

const sine = (hz: number, seconds: number) => sound(new Float32Array(seconds * SR).map((_, i) => 0.4 * Math.sin((2 * Math.PI * hz * i) / SR)));
/** Two recordings of 40 seconds, 20 bars at 120 bpm. */
function twoTracks(): Project {
  let p = newProject('Song');
  for (const [id, name] of [['a', 'Guitar'], ['b', 'Voice']] as const) {
    p = addTrack({ ...p, assets: { ...p.assets, [id]: { id, name, kind: 'audio', ext: 'wav', duration: 40 } } }, { ...newTrack('audio', name), id, regions: [newAudioRegion(id, 0, 40, name)] });
  }
  return p;
}
const sounds = new Map([['a', sine(440, 40)], ['b', sine(660, 40)]]);
const level = (d: Float32Array, hz: number) => {
  let re = 0, im = 0;
  for (let i = 0; i < d.length; i++) { re += d[i]! * Math.cos((2 * Math.PI * hz * i) / SR); im += d[i]! * Math.sin((2 * Math.PI * hz * i) / SR); }
  return (2 * Math.hypot(re, im)) / d.length;
};

describe('what is chosen', () => {
  it('gets 5 % faster each round and stops at the full speed', () => {
    const speeds = [0.25];
    while (speeds.at(-1)! < 1) speeds.push(faster(speeds.at(-1)!));
    expect(speeds).toEqual([25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100].map((x) => x / 100));
    expect(faster(1)).toBe(1);
  });
  it('takes whole bars inside the song, and at most a minute', () => {
    const p = twoTracks();
    expect(aroundPlayhead(p, 0)).toEqual({ start: 0, end: 8 });
    expect(aroundPlayhead(p, 13)).toEqual({ start: 10, end: 18 });
    expect(aroundPlayhead(p, 500)).toEqual({ start: 32, end: 40 });
    expect(barsFrom(p, 18, 8)).toEqual({ start: 36, end: 40 });
    // Bars of 8 seconds: seven of them fit.
    const slow = { ...p, bpm: 30, tracks: p.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, duration: 400 })) })) };
    expect(barsFrom(slow, 1, 40)).toEqual({ start: 8, end: 64 });
    expect(loopOf({ ...p, loop: { start: 3, end: 100, enabled: false } })).toEqual({ start: 3, end: 63 });
    expect(loopOf({ ...p, loop: { start: 3, end: 3.1, enabled: true } })).toBeNull();
  });
});

describe('how it sounds', () => {
  it('leaves out the fade-out of the song, like the loop', async () => {
    const stretch = { start: 38, end: 40 }, p = twoTracks();
    const [faded, plain] = [await mixOf({ ...p, fadeOut: 8 }, sounds, stretch, 'b'), await mixOf(p, sounds, stretch, 'b')];
    expect(faded.sound.getChannelData(0)).toEqual(plain.sound.getChannelData(0));
  });
  it.each([0.25, 0.5, 0.75, 1])('at %d of the speed it keeps its pitch and lasts as long as it should', async (speed) => {
    const p = twoTracks(), stretch = { start: 2, end: 4 };
    const { buffer, lead, seconds } = await roundOf(await mixOf(p, sounds, stretch, 'b'), stretch, speed);
    expect(seconds).toBeCloseTo(2 / speed, 4);
    const all = buffer.getChannelData(0), from = Math.round(lead * SR);
    const middle = all.subarray(from + 4410, from + 4410 + SR);
    let ups = 0;
    for (let i = 1; i < middle.length; i++) if (middle[i - 1]! <= 0 && middle[i]! > 0) ups++;
    // Below half the speed the stretching wavers, differently each time, and may cross zero a few times more.
    expect(Math.abs(ups - 440)).toBeLessThanOrEqual(speed < 0.5 ? 6 : 1);
    const loud = Math.sqrt(middle.reduce((s, v) => s + v * v, 0) / middle.length);
    expect(loud).toBeCloseTo(0.4 / Math.SQRT2, 1);
    // The muted one is gone, and the song still has it.
    expect(level(middle, 660)).toBeLessThan(0.002);
    expect(p.tracks.map((t) => t.muted)).toEqual([false, false]);
    // Heard up to both ends, so rounds follow each other without a gap. Below half the speed the stretching wavers.
    const rms = (a: number) => Math.sqrt(all.subarray(a, a + 11025).reduce((s, v) => s + v * v, 0) / 11025);
    for (const at of [from, from + Math.round(seconds * SR) - 11025 - 441]) {
      if (speed < 0.5) expect(rms(at) / loud).toBeGreaterThan(0.5);
      else expect(rms(at) / loud).toBeCloseTo(1, 1);
    }
  });
  it('hears the others when the only soloed track is the one that is muted', async () => {
    const p = twoTracks(), stretch = { start: 2, end: 4 };
    const { sound: mix } = await mixOf({ ...p, tracks: p.tracks.map((t) => ({ ...t, solo: t.id === 'b' })) }, sounds, stretch, 'b');
    expect(level(mix.getChannelData(0).subarray(SR, 2 * SR), 440)).toBeCloseTo(0.4, 1);
  });
});

describe('the panel', () => {
  /** What was handed to the speakers. The context stands still, and the tests turn its clock. */
  let clock = 0;
  let started: { source: AudioBufferSourceNode; at: number; offset: number; seconds: number }[] = [];
  const rounds = () => started.filter((s) => s.seconds > 0.5);
  beforeEach(() => {
    clock = 0;
    started = [];
    for (const [id, b] of sounds) audio.put(id, b);
    vi.spyOn(player.ctx, 'currentTime', 'get').mockImplementation(() => clock);
    vi.spyOn(player, 'unlock').mockResolvedValue();
    const { start } = AudioBufferSourceNode.prototype;
    vi.spyOn(AudioBufferSourceNode.prototype, 'start').mockImplementation(function (this: AudioBufferSourceNode, at = 0, offset = 0) {
      if (this.context === player.ctx) started.push({ source: this, at, offset, seconds: this.buffer!.duration });
      return start.call(this, at, offset);
    });
    useStudio.getState().open(twoTracks());
  });
  afterEach(() => { closeAll(); vi.restoreAllMocks(); useTransportState.setState({ playing: false, recording: false }); });
  const ended = (i: number) => (rounds()[i]!.source as unknown as { onended(): void }).onended();
  const until = (n: number) => vi.waitFor(async () => { await settle(); expect(rounds().length).toBeGreaterThanOrEqual(n); });

  it('plays round after round, each a little faster, and leaves the song as it was', async () => {
    const before = useStudio.getState(), copy = structuredClone(before.project), at = transport.position();
    const d = show(DialogHost, {});
    openPractice(); refresh();
    fire(d.get('50 %'), 'onClick');
    fire(d.get('A little faster each time round'), 'onClick');
    fire(d.all('select')[0]!, 'onChange', { target: { value: 'a', matches: () => true, blur() {} } });
    fire(d.get('Start'), 'onClick');
    await until(2);
    refresh();
    // A bar of four clicks at half the tempo, then rounds of 8 seconds at 50 and 55 %.
    expect(started.filter((s) => s.seconds < 0.5).map((s) => s.at)).toEqual([0.05, 1.05, 2.05, 3.05].map((x) => expect.closeTo(x, 3)));
    expect(rounds().map((r) => r.at)).toEqual([4.045, 20.045].map((x) => expect.closeTo(x, 3)));
    expect(d.text()).toContain('Playing at 50 %');
    clock = 20.1;
    ended(0);
    await until(3);
    refresh();
    expect(rounds()[2]!.at).toBeCloseTo(20.045 + 8 / 0.55, 3);
    expect(d.text()).toContain('Playing at 55 %');
    expect(usePractice.getState().muted).toBe('a');

    d.close();
    expect(usePractice.getState().step).toBe('idle');
    const after = useStudio.getState();
    expect(after.project).toBe(before.project);
    expect(after.project).toEqual(copy);
    expect([after.past, after.future]).toEqual([before.past, before.future]);
    expect([transport.position(), useTransportState.getState().playing]).toEqual([at, false]);
    // The next time nothing of it is left.
    enterPractice();
    expect(usePractice.getState()).toMatchObject({ speed: 0.75, muted: null, faster: false, step: 'idle' });
  });

  it('changes its speed where it is, and goes back to the chosen one', async () => {
    enterPractice();
    setPractice({ speed: 0.5, countIn: false });
    startPractice();
    await until(2);
    clock = 4.05;
    // Two seconds into the stretch at half the speed; now at full speed.
    setPractice({ speed: 1 });
    await until(4);
    expect(rounds()[2]).toMatchObject({ at: expect.closeTo(4.1, 3), offset: expect.closeTo(2.025 + 0.005, 3) });
    expect(rounds()[3]!.at).toBeCloseTo(4.1 - 2.025 + 8 - 0.005, 3);
    expect(usePractice.getState().heard).toBe(1);
  });

  it('keeps a speed that is chosen just before the last one is ready', async () => {
    enterPractice();
    setPractice({ speed: 0.5, countIn: false });
    startPractice();
    setPractice({ speed: 1 });
    // The first may be ready before the second gets its turn.
    await vi.waitFor(async () => { await settle(); expect(usePractice.getState()).toMatchObject({ step: 'playing', heard: 1, ready: null }); });
  });

  it('stops when the song plays, and doesn\'t start while it is recorded', async () => {
    enterPractice();
    startPractice();
    await until(1);
    useTransportState.setState({ playing: true });
    expect(usePractice.getState().step).toBe('idle');
    useTransportState.setState({ playing: false, recording: true });
    startPractice();
    expect(usePractice.getState()).toMatchObject({ step: 'idle', error: 'Stop recording first, then start again.' });
  });

  it('opens from the bar at the bottom, with a name and a value for everything', async () => {
    const d = show(DialogHost, {});
    fire(show(BottomBar, {}).get('Practice'), 'onClick');
    await vi.waitFor(async () => { await settle(); expect(d.find('From bar')).toBeDefined(); });
    const slider = d.all('input[type=range]')[0]!;
    expect([attribute(slider, 'aria-valuetext'), attribute(slider, 'min'), attribute(slider, 'max')]).toEqual(['75 %', 25, 100]);
    expect(d.text()).toContain('Up to 60 seconds at a time');
    expect(attribute(d.get('From bar'), 'aria-valuenow')).toBe(1);
  });
});

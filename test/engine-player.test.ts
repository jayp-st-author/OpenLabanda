import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AudioStore } from '../src/engine/audio-store.ts';
import { Player } from '../src/engine/player.ts';
import { newMastering, soundSignature } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, song, SR, standIns } from './engine-kit.ts';

const level = (v: number) => audio(new Float32Array(8 * SR).fill(v));
const sounds = new Map([['a', level(0.5)], ['mix', level(0.51)]]);
const store = Object.assign(sounds, { loadProject: async () => {} }) as unknown as AudioStore;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let player: Player;
async function open(p: Project) {
  const deps = standIns();
  player = new Player(store, { deps, context: new AudioContext({ sampleRate: SR }) });
  await player.setProject(p);
  // Meters are there once somebody looks at them, as the screen does from the start.
  for (const id of ['master', ...p.tracks.map((t) => t.id)]) player.level(id);
  return deps;
}
afterEach(() => player.dispose());

const long = song(audioTrack('t', [{ duration: 8 }]));

describe('transport', () => {
  test('plays, shows its position and level, seeks and stops', async () => {
    await open(long);
    expect([player.playing, player.position]).toEqual([false, 0]);
    await player.play(1);
    await wait(400);
    expect(player.playing).toBe(true);
    expect(player.position).toBeGreaterThan(1.1);
    expect(player.position).toBeLessThan(1.7);
    expect(player.level('t')).toEqual({ peak: 0.5, rms: expect.closeTo(0.5, 2) });
    expect(player.level('master').peak).toBe(0.5);
    player.seek(5);
    expect(player.position).toBe(5);
    await wait(300);
    expect(player.position).toBeGreaterThan(5.05);
    // Unwatched, a meter goes, and it is back with the second look, made from the same analysers.
    const made = vi.spyOn(AudioContext.prototype, 'createAnalyser');
    let now = performance.now() + 5000;
    const seen = vi.spyOn(performance, 'now').mockImplementation(() => now);
    await wait(450);
    // A busy computer may need longer. Looking counts as watching, so time moves on after each look.
    await vi.waitFor(() => { const { peak } = player.level('t'); now += 5000; expect(peak).toBe(0); }, { interval: 450, timeout: 8000 });
    seen.mockRestore();
    await vi.waitFor(() => expect(player.level('t').peak).toBe(0.5));
    expect(made).not.toHaveBeenCalled();
    player.stop();
    const at = player.position;
    await wait(150);
    expect([player.playing, player.position]).toEqual([false, at]);
    expect(player.level('t').peak).toBe(0);
  });

  test('a fader moves without starting anything over; a new clip restarts only its track', async () => {
    const p = song(...['x', 'y'].map((id) => midiTrack(id, [{ start: 0, duration: 4, pitch: id === 'x' ? 1 : 2, velocity: 0.5 }])));
    const deps = await open(p);
    await player.play(0);
    await wait(200);
    expect(deps.played.length).toBe(2);
    const quiet = { ...p, tracks: p.tracks.map((t) => ({ ...t, volume: 0.5 })) };
    await player.setProject(quiet);
    // A busy computer can take a while to get there.
    await vi.waitFor(() => expect(player.level('x').peak).toBeCloseTo(0.25, 2));
    expect([deps.played.length, deps.stops]).toEqual([2, 0]);
    const [x, y] = quiet.tracks;
    await player.setProject({ ...quiet, tracks: [x!, { ...y!, regions: y!.regions.map((r) => ({ ...r, duration: 3 })) }] });
    expect(deps.played.slice(2).map((n) => n.pitch)).toEqual([2]);
    expect(deps.stops).toBe(1);
  });

  test('painting a sampler pad does not touch what plays; another setting of it does', async () => {
    const pad = { pitch: 1, name: 'Kick', assetId: 'a', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true };
    const p = song(midiTrack('x', [{ start: 0, duration: 4, pitch: 1, velocity: 0.5 }], {}, { instrument: { id: 'sampler', params: {}, pads: [pad] } }));
    const withPad = (more: object) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, instrument: { ...t.instrument!, pads: [{ ...pad, ...more }] } })) });
    const deps = await open(p);
    await player.play(0);
    await wait(200);
    await player.setProject(withPad({ color: '#ff0000' }));
    expect([deps.played.length, deps.stops]).toEqual([1, 0]);
    await player.setProject(withPad({ color: '#ff0000', reversed: true }));
    expect(deps.played.length).toBe(2);
  });

  test('ends by itself, but not while recording', async () => {
    await open(long);
    const ended = vi.fn();
    player.onEnded = ended;
    await player.play(7.8);
    await wait(700);
    expect([ended.mock.calls.length, player.playing, player.position]).toEqual([1, false, 8]);
    player.stopAtEnd = false;
    await player.play(7.8);
    await wait(500);
    expect(player.playing).toBe(true);
  });

  test('loops keep exact time and cut notes at the loop end', async () => {
    const p = song(midiTrack('k', [{ start: 1, duration: 4, pitch: 60, velocity: 1 }]));
    const deps = await open({ ...p, loop: { start: 1, end: 1.25, enabled: true } });
    await player.play(1);
    await wait(500);
    expect(deps.played.length).toBeGreaterThan(5);
    deps.played.forEach((n, i) => {
      expect(n.at).toBeCloseTo(deps.played[0]!.at + i * 0.25, 4);
      expect(n.duration).toBeCloseTo(0.25, 6);
    });
    expect(player.position).toBeGreaterThanOrEqual(1);
    expect(player.position).toBeLessThan(1.25);
  });

  test('seeking, another loop, another tempo and stopping take back what effects were told', async () => {
    const effects = [{ id: 'g', type: 'gain', bypass: false, params: {} }];
    const p: Project = {
      ...long, tracks: long.tracks.map((t) => ({ ...t, effects })), loop: { start: 0, end: 1, enabled: true },
      buses: [{ id: 'b', name: 'B', returnLevel: 1, effects: [{ ...effects[0]!, id: 'h' }] }],
    };
    const deps = await open(p);
    await player.play(0);
    const steps: [() => unknown, number | null][] = [
      [() => player.seek(0.5), 0.5],
      [() => player.setProject({ ...p, loop: { ...p.loop, end: 0.8 } }), null],
      [() => player.setProject({ ...p, bpm: 90 }), null],
      [() => player.stop(), null],
    ];
    for (const [i, [act, from]] of steps.entries()) {
      deps.cancels.length = 0;
      const planned = deps.syncs.splice(0);
      // Laps ahead are planned already.
      expect(planned.length).toBeGreaterThan(3);
      await act();
      const last = i === steps.length - 1;
      // A new tempo builds new effects, but the old ones still count until they are gone.
      for (const id of ['g', 'h']) expect(deps.cancels.some(([who]) => who === id)).toBe(true);
      const at = Math.min(...deps.cancels.map(([, t]) => t));
      expect(at).toBeLessThan(Math.max(...planned.map(([, t]) => t)));
      if (last) expect(deps.syncs).toEqual([]);
      else expect(deps.syncs.every(([, t]) => t >= at - 1 / SR)).toBe(true);
      if (from !== null) expect(deps.syncs[0]![2]).toBeCloseTo(from, 3);
    }
  });

  test('counts in before the start, and still knows afterwards what played when', async () => {
    await open({ ...long, bpm: 240 });
    const starts = vi.spyOn(AudioBufferSourceNode.prototype, 'start');
    await player.play(2, { countIn: 1 });
    // Four beats of a quarter second, then the song.
    const clicks = starts.mock.calls.slice(0, 5).map(([at]) => at!);
    starts.mockRestore();
    const song0 = Math.max(...clicks);
    expect(player.position).toBe(2);
    await wait(100);
    expect(player.position).toBe(2);
    expect(player.timeAt(song0 - 1)).toBeCloseTo(1, 1);
    player.stop();
    expect(player.timeAt(song0)).toBeCloseTo(2, 1);
  });

  test('subdivides on the song clock, clicks only beats in the count-in, and keeps the pattern across loops', async () => {
    const p = { ...long, bpm: 120, timeSignature: [3, 4] as [number, number], loop: { start: 0, end: 1.5, enabled: true } };
    await open(p);
    let now = 10;
    Object.defineProperty(player.ctx, 'currentTime', { get: () => now, configurable: true });
    player.metronome = true;
    player.clicksLike = { sound: 'click', volume: 1, subdivisions: 3, accents: ['accent', 'normal', 'silent'] };
    const heard: { at: number; length: number }[] = [];
    const realStart = AudioBufferSourceNode.prototype.start;
    const starts = vi.spyOn(AudioBufferSourceNode.prototype, 'start').mockImplementation(function (this: AudioBufferSourceNode, at = 0) {
      if (this.buffer && this.buffer.duration < 0.1) heard.push({ at, length: this.buffer.duration });
      realStart.call(this, at);
    });
    await player.play(0, { countIn: 1 });
    now = 11.4;
    (player as unknown as { tick(): void }).tick();
    player.stop();
    starts.mockRestore();
    const first = Math.min(...heard.map((c) => c.at));
    // Three beats of count-in, then thirds of a beat. The loop starts again at 1.5 seconds.
    expect(heard.map((c) => +(c.at - first).toFixed(3))).toEqual([0, 0.5, 1, 1.5, 1.667, 1.833, 2, 2.167, 2.333, 2.667, 2.833, 3, 3.167, 3.333]);
    const click = await import('../src/engine/clicks.ts');
    const sounds = click.makeClicks(player.ctx, 'click');
    const bufferAt = (time: number) => heard.find((c) => Math.abs(c.at - first - time) < 0.001)?.length;
    expect(bufferAt(0)).toBe(sounds.accent.duration);
    expect(bufferAt(1.667)).toBe(sounds.subdivision.duration);
    // The silent third beat has no main click, but its subdivisions remain audible.
    expect(bufferAt(2.5)).toBeUndefined();
    expect(bufferAt(2.667)).toBe(sounds.subdivision.duration);
  });

  test('an edit leaves the finished mix without a gap, and undoing it returns', async () => {
    const notes = midiTrack('k', [{ start: 0, duration: 4, pitch: 1, velocity: 0.1 }], {}, { volume: 0 });
    const plain = song(audioTrack('t', [{ duration: 6 }]), notes);
    const p = { ...plain, exactMix: { assetId: 'mix', delay: 0.001, masterVolume: 1, signature: soundSignature(plain) } };
    const deps = await open(p);
    await player.play(0);
    await wait(250);
    const seen: number[] = [];
    const watch = async () => {
      for (let i = 0; i < 15; i++) {
        await wait(15);
        seen.push(player.level('master').rms);
      }
      return player.level('master').peak;
    };
    expect(await watch()).toBeCloseTo(0.51, 5);
    // The tracks run along behind it.
    expect(player.level('t').peak).toBe(0.5);
    await player.setProject({ ...p, tracks: [p.tracks[0]!, { ...notes, muted: true }] });
    expect(await watch()).toBeCloseTo(0.5, 5);
    await player.setProject(p);
    expect(await watch()).toBeCloseTo(0.51, 5);
    expect(Math.min(...seen)).toBeGreaterThan(0.499);
    expect([deps.played.length, deps.stops]).toEqual([1, 0]);
  });

  test('a song plays as soon as its mix is there, and a track as soon as its own sound is', async () => {
    const plain = song(audioTrack('t', [{ assetId: 'first', duration: 6 }]), audioTrack('u', [{ assetId: 'second', duration: 6 }]));
    const p = { ...plain, exactMix: { assetId: 'late mix', delay: 0, masterVolume: 1, signature: soundSignature(plain) } };
    const files = new Map<string, AudioBuffer>();
    let progress = (_: number, __: number) => {};
    let done = () => {};
    const slow = Object.assign(files, {
      loadProject: (_: Project, tell: typeof progress) => { progress = tell; return new Promise<void>((resolve) => { done = resolve; }); },
    }) as unknown as AudioStore;
    const put = (id: string, v: number) => { files.set(id, level(v)); progress(files.size, 3); };
    const heard = (v: number) => vi.waitFor(() => expect(player.level('master').peak).toBeCloseTo(v, 4), 3000);
    player = new Player(slow, { deps: standIns(), context: new AudioContext({ sampleRate: SR }) });
    const opening = player.setProject(p);
    await vi.waitFor(() => expect(progress).toHaveLength(0));
    await player.play(0);
    put('first', 0.25);
    await heard(0.25);
    put('late mix', 0.6);
    await heard(0.6);
    expect(player.heardMix).toBe(true);
    const muted = player.setProject({ ...p, tracks: p.tracks.map((t) => ({ ...t, volume: 0.5 })) });
    await heard(0.125);
    put('second', 0.5);
    await heard(0.375);
    done();
    await Promise.all([muted, Promise.race([opening, wait(50)])]);
  });

  test('plays the finished mix to its end', async () => {
    const plain = song(audioTrack('t', [{ duration: 1 }]));
    await open({ ...plain, exactMix: { assetId: 'mix', delay: 0, masterVolume: 1, signature: soundSignature(plain) } });
    const ended = vi.fn();
    player.onEnded = ended;
    await player.play(0.9);
    await wait(500);
    expect([ended.mock.calls.length, player.playing]).toEqual([0, true]);
    player.seek(7.8);
    await wait(700);
    expect([ended.mock.calls.length, player.position]).toEqual([1, 8]);
  });

  test('keys sound live until released', async () => {
    const deps = await open(song(midiTrack('k', [])));
    player.noteOn('k', 64, 0.8);
    await wait(150);
    expect(player.level('k').peak).toBeCloseTo(0.8, 5);
    player.noteOff('k', 64);
    await wait(150);
    expect(player.level('k').peak).toBe(0);
    expect(deps.played).toMatchObject([{ pitch: 64, duration: null }]);
  });

  test('a key planned for a moment of the song goes down together with a note of the clips there', async () => {
    const late = { id: 'l', type: 'late', bypass: false, params: { frames: 4000 } };
    const deps = await open(song(midiTrack('k', [{ start: 1, duration: 0.5, pitch: 1, velocity: 0.5 }]), audioTrack('t', [], { effects: [late] })));
    expect(player.songAt('k', player.ctx.currentTime)).toBeNull();
    await player.play(0.9);
    const { at } = deps.played.find((n) => n.pitch === 1)!;
    expect(player.songAt('k', at)).toBeCloseTo(1, 6);
    const release = player.noteAt('k', 2, 0.5, at, 0.25)!;
    expect(deps.played.at(-1)).toEqual({ pitch: 2, velocity: 0.5, at, duration: 0.25 });
    release(at + 0.1);
    expect(player.noteAt('t', 2, 0.5, at, 0.25)).toBeNull();
  });

  test('a played key is heard instead of the finished mix, until playback starts anew or three seconds after it', async () => {
    const plain = song(audioTrack('t', [{ duration: 6 }]), midiTrack('k', []));
    await open({ ...plain, exactMix: { assetId: 'mix', delay: 0, masterVolume: 1, signature: soundSignature(plain) } });
    expect(player.heardMix).toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      player.noteOn('t', 64, 0.25);
      expect(player.heardMix).toBe(true);
      player.noteOn('k', 64, 0.25);
      player.noteOn('k', 65, 0.25);
      player.noteOff('k', 64);
      vi.advanceTimersByTime(5000);
      expect(player.heardMix).toBe(false);
      player.noteOff('k', 65);
      vi.advanceTimersByTime(2900);
      expect(player.heardMix).toBe(false);
      vi.advanceTimersByTime(200);
      expect(player.heardMix).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await player.play(0);
    await vi.waitFor(() => expect(player.level('master').peak).toBeCloseTo(0.51, 5));
    player.noteOn('k', 64, 0.25);
    await vi.waitFor(() => expect(player.level('master').rms).toBeCloseTo(0.75, 3));
    player.noteOff('k', 64);
    player.seek(1);
    expect(player.heardMix).toBe(false);
    await player.play(0);
    expect(player.heardMix).toBe(true);
    // A key held while playback starts goes on sounding.
    player.noteOn('k', 64, 0.25);
    await player.play(0);
    expect(player.heardMix).toBe(false);
    player.stop();
    expect(player.heardMix).toBe(false);
  });

  test('tells when the finished mix starts or stops being heard, and only then', async () => {
    const plain = song(audioTrack('t', [{ duration: 6 }]), midiTrack('k', []));
    const unedited: Project = { ...plain, exactMix: { assetId: 'late', delay: 0, masterVolume: 1, signature: soundSignature(plain) } };
    const muted = { ...unedited, tracks: unedited.tracks.map((t) => ({ ...t, muted: true })) };
    const heard: boolean[] = [];
    player = new Player(store, { deps: standIns(), context: new AudioContext({ sampleRate: SR }) });
    player.onHeardMix = (now) => {
      expect(player.heardMix).toBe(now);
      heard.push(now);
    };
    try {
      await player.setProject(unedited);
      expect(heard).toEqual([]);
      sounds.set('late', level(0.51));
      await player.setProject({ ...unedited, name: 'Loaded' });
      expect(heard).toEqual([true]);
      await player.setProject(muted);
      await player.setProject({ ...muted, name: 'Still edited' });
      expect(heard).toEqual([true, false]);
      await player.setProject(unedited);
      expect(heard).toEqual([true, false, true]);
      player.noteOn('k', 64, 0.25);
      player.noteOn('k', 65, 0.25);
      expect(heard).toEqual([true, false, true, false]);
      player.noteOff('k', 64);
      player.noteOff('k', 65);
      await player.play(0);
      expect(heard).toEqual([true, false, true, false, true]);
      // Ready from the start, it is told as well.
      await player.dispose();
      heard.length = 0;
      player = new Player(store, { deps: standIns(), context: new AudioContext({ sampleRate: SR }) });
      player.onHeardMix = (now) => heard.push(now);
      await player.setProject(unedited);
      expect(heard).toEqual([true]);
    } finally {
      sounds.delete('late');
    }
  });

  test('a preview keeps its sound and ends with two silent blocks', async () => {
    await open(long);
    const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start');
    for (const n of [1280, 1281]) {
      player.preview(audio(new Float32Array(n).fill(1)));
      const { buffer } = start.mock.contexts.at(-1) as AudioBufferSourceNode;
      const got = new Float32Array(buffer!.length);
      buffer!.copyFromChannel(got, 0);
      expect(got).toEqual(new Float32Array(n + 256).fill(1, 0, n));
    }
    start.mockRestore();
  });

  test('starting playback stops a running preview', async () => {
    await open(long);
    const stop = vi.spyOn(AudioBufferSourceNode.prototype, 'stop');
    player.preview(audio(new Float32Array(44100).fill(1)));
    stop.mockClear();
    await player.play(0);
    expect(stop).toHaveBeenCalledTimes(1);
    stop.mockRestore();
  });

  test('the pitch wheel reaches the instrument of its track, and nothing else', async () => {
    const deps = await open(song(midiTrack('k', []), audioTrack('t', [])));
    player.bend('k', 1.5);
    player.bend('t', 1);
    player.bend('gone', 1);
    expect(deps.sets).toEqual([['bend', 1.5, undefined]]);
  });
});

/** Frames of a metronome click: 40 ms and its silent end. */
const CLICK = Math.round(0.04 * SR) + 256;

test('metronome accents the first beat of each bar and can be switched while playing', async () => {
  await open({ ...long, bpm: 120, timeSignature: [3, 4] });
  const made: [number, number][] = [];
  const original = AudioBufferSourceNode.prototype.start;
  const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start').mockImplementation(function (this: AudioBufferSourceNode, at = 0) {
    if (this.buffer!.length === CLICK) {
      const data = new Float32Array(CLICK);
      this.buffer!.copyFromChannel(data, 0);
      made.push([at, data[30]!]);
      // Two silent blocks at the end (see SILENT_END).
      expect(data.subarray(-256).every((v) => v === 0)).toBe(true);
    }
    original.call(this, at);
  });
  player.metronome = true;
  await player.play(0);
  start.mockRestore();
  expect(made.length).toBe(4);
  made.forEach(([at], i) => expect(at - made[0]![0]).toBeCloseTo(i * 0.5, 4));
  expect(made.map(([, v]) => v === made[0]![1])).toEqual([true, false, false, true]);
});

test('clicks stay on the beat when mastering delays the song', async () => {
  const p = { ...long, bpm: 120 };
  await open(p);
  player.metronome = true;
  const at: number[] = [];
  const original = AudioBufferSourceNode.prototype.start;
  const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start').mockImplementation(function (this: AudioBufferSourceNode, when = 0) {
    if (this.buffer!.length === CLICK) at.push(when);
    original.call(this, when);
  });
  await player.play(0);
  await wait(200);
  const before = at.splice(0);
  await player.setProject({ ...p, mastering: newMastering('balanced') });
  start.mockRestore();
  // Those still to come move by the delay of mastering. On a busy computer more than one beat may be over by then.
  expect((at[0]! - before[1]!) % 0.5).toBeCloseTo(2176 / SR, 4);
});

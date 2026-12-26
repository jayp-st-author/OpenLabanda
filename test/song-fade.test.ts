/** The fade-out of a whole song: in exports, while playing, and in what is stored and sent. */
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AudioStore } from '../src/engine/audio-store.ts';
import { createGraph, type Graph, type Run } from '../src/engine/graph.ts';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { Player } from '../src/engine/player.ts';
import { envelope } from '../src/engine/regions.ts';
import { exportStems } from '../src/export/stems.ts';
import { newMastering, setTempo, soundSignature } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { applyBatch } from '../src/share/batch.ts';
import { diff } from '../src/share/changes.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const ones = (seconds: number) => audio(new Float32Array(seconds * SR).fill(1));
const mix = noise(3 * SR, 2);
const sounds = new Map([['a', ones(8)], ['mix', audio(mix, mix)], ['noise', audio(noise(4 * SR))]]);
const late = [{ id: 'l', type: 'late', bypass: false, params: { frames: 256 } }];
/** Four seconds at full level through an effect that is late, at half the master volume. */
const plain: Project = { ...song(audioTrack('t', [{ duration: 4 }], { effects: late })), masterVolume: 0.5 };
const faded: Project = { ...plain, fadeOut: 2 };

const side = (b: AudioBuffer) => { const d = new Float32Array(b.length); b.copyFromChannel(d, 0); return d; };
const render = async (p: Project, options: RenderOptions = {}) => side(await renderProject(p, sounds, { deps: standIns(), ...options }));
const at = (d: Float32Array, seconds: number) => d[Math.round(seconds * SR)];
const error = (a: Float32Array, b: Float32Array) => (a.length === b.length ? a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0) : Infinity);

describe('exports', () => {
  test('fade over the last seconds, like a clip does, and end there', async () => {
    const d = await render(faded);
    expect([1, 2, 2.5, 3, 3.5].map((s) => at(d, s))).toEqual([0.5, 0.5, 0.375, 0.25, 0.125].map((v) => expect.closeTo(v, 5)));
    // No two seconds of silence for effects to ring out.
    expect(d.length).toBe(4 * SR);
    const clip = envelope({ start: 0, duration: 4, gain: 1, fadeIn: 0, fadeOut: 2 })!;
    expect(error(d, (await render(plain)).subarray(0, d.length).map((v, i) => v * clip(i / SR)))).toBeLessThan(1e-6);
  });

  test('a song shorter than its fade fades over all of it', async () => {
    const d = await render({ ...plain, fadeOut: 60 });
    expect([0, 1, 3].map((s) => at(d, s))).toEqual([0.5, 0.375, 0.125].map((v) => expect.closeTo(v, 5)));
  });

  test('part of a song has the part of the fade that falls into it', async () => {
    const [before, across] = [{ start: 0.5, end: 1.5, tail: 0 }, { start: 1.5, end: 3, tail: 0 }];
    expect(await render(faded, before)).toEqual(await render(plain, before));
    const without = await render(plain, across);
    expect(error(await render(faded, across), without.map((v, i) => v * Math.min(1, (2.5 - i / SR) / 2)))).toBeLessThan(1e-6);
  });

  test('come after the limiter, which would turn it up again', async () => {
    const loud = { ...song(audioTrack('t', [{ assetId: 'noise', duration: 4 }])), mastering: { ...newMastering('loud'), input: 4 } };
    const [without, d] = [await render(loud), await render({ ...loud, fadeOut: 2 })];
    expect(error(d, without.map((v, i) => v * Math.max(0, Math.min(1, (4 - i / SR) / 2))))).toBeLessThan(1e-6);
  });

  test('of an unchanged imported song fade the finished mix itself, and leave it alone without one', async () => {
    const p: Project = { ...plain, exactMix: { assetId: 'mix', delay: 0.01, masterVolume: 0.5, signature: soundSignature(plain) } };
    expect(await render(p)).toEqual(mix);
    const d = await render({ ...p, fadeOut: 2 });
    expect(d.subarray(0, SR)).toEqual(mix.subarray(0, SR));
    expect(error(d, mix.map((v, i) => v * Math.min(1, (3 - i / SR) / 2)))).toBeLessThan(1e-6);
    // On the timeline the mix ends a little sooner.
    expect(error(await render({ ...p, fadeOut: 2 }, { start: 1.5, end: 2 }), d.slice(Math.round(1.51 * SR), Math.round(2.01 * SR)))).toBeLessThan(1e-4);
    // The original can be exported again.
    expect(await render(p)).toEqual(mix);
  });

  test('of tracks by themselves, and of songs without one, are as they were', async () => {
    const stem = async (p: Project) => new Uint8Array(await (await exportStems(p, sounds, { deps: standIns() })).blob.arrayBuffer());
    expect(await stem(faded)).toEqual(await stem(plain));
    expect(await render({ ...plain, fadeOut: 0 })).toEqual(await render(plain));
    expect(at(await render(plain), 3.9)).toBeCloseTo(0.5, 5);
  });
});

describe('playback', () => {
  const LEAD = 0.1;
  const SECONDS = 4.5;
  /** Plays from `start`; `change` happens at 1 s. */
  async function play(p: Project, start: number, change?: (g: Graph, run: Run) => void, off = false) {
    for (;;) {
      const ctx = new OfflineAudioContext(2, SECONDS * SR, SR);
      const graph = await createGraph(ctx, p, sounds, { deps: standIns() });
      const run = graph.schedule(start, LEAD, Infinity, 9);
      graph.fadeSong(run, off);
      let paused = !change;
      if (change) ctx.suspend(1).then(async () => { paused = true; change(graph, run); await ctx.resume(); }).catch(() => {});
      const out = side(await ctx.startRendering());
      // Under Node a busy computer can miss the pause.
      if (paused) return { graph, heard: out.slice(Math.round((LEAD + graph.latency) * SR)) };
    }
  }

  test.each([0, 1.9, 2, 2.7, 3.6])('from %f s is the export from there', async (start) => {
    const { heard } = await play(faded, start);
    const whole = await render(faded);
    const from = Math.round(start * SR);
    const frames = Math.min(heard.length, whole.length - from);
    expect(error(heard.slice(0, frames), whole.slice(from, from + frames))).toBeLessThan(1e-4);
  });

  test('from behind the end, or without the fade, everything is open', async () => {
    const { graph } = await play(faded, 5);
    expect(graph).toMatchObject({ fade: { level: 1, end: Infinity } });
    expect(error((await play(faded, 1, undefined, true)).heard, (await play(plain, 1)).heard)).toBe(0);
  });

  test('follows another length of the song, another fade and none at all, in the middle of it', async () => {
    const after = async (next: Project) => {
      const { heard } = await play(faded, 2, (g, run) => { g.update(next); g.fadeSong(run); });
      const whole = await render(next);
      // Song second 3 at the change; a tenth later it has settled.
      return error(heard.slice(1.1 * SR, 1.9 * SR), whole.slice(3.1 * SR, 3.9 * SR));
    };
    const longer = { ...faded, tracks: [audioTrack('t', [{ duration: 6 }], { effects: late })] };
    for (const next of [longer, { ...faded, fadeOut: 3 }, plain]) expect(await after(next)).toBeLessThan(1e-4);
  });

  describe('in the player', () => {
    let player: Player;
    const store = Object.assign(new Map(sounds), { loadProject: async () => {} }) as unknown as AudioStore;
    const open = async (p: Project) => {
      player = new Player(store, { deps: standIns(), context: new AudioContext({ sampleRate: SR }) });
      await player.setProject(p);
      player.level('master');
    };
    afterEach(() => player.dispose());
    const master = () => player.level('master').peak;
    const state = () => (player as unknown as { graph: { fade: { level: number; end: number } } }).graph.fade;
    /** Song second at which it has faded out. */
    const silentAt = () => player.timeAt(state().end);

    test('it stays at the end of the song after a seek, an edit and another tempo', async () => {
      await open(faded);
      await player.play(0);
      expect(silentAt()).toBeCloseTo(4, 3);
      player.seek(2.5);
      expect(silentAt()).toBeCloseTo(4, 3);
      await player.setProject({ ...faded, tracks: [audioTrack('t', [{ duration: 6 }], { effects: late })] });
      expect(silentAt()).toBeCloseTo(6, 3);
      const notes: Project = { ...song(midiTrack('k', [{ start: 0, duration: 4, pitch: 60, velocity: 1 }])), fadeOut: 2 };
      await player.setProject(notes);
      expect(silentAt()).toBeCloseTo(4, 3);
      const slower = setTempo(notes, notes.bpm / 2);
      expect(slower.fadeOut).toBe(2);
      const ready = player.setProject(slower);
      player.retime(2);
      await ready;
      expect(silentAt()).toBeCloseTo(8, 3);
      expect(state()).toMatchObject({ seconds: 2 });
    });

    test('the loop and recordings play without it, and it is back after them', async () => {
      const loop = { start: 3, end: 3.8, enabled: true };
      await open({ ...faded, loop });
      await player.play(3);
      expect(state().end).toBe(Infinity);
      await vi.waitFor(() => expect(master()).toBeCloseTo(0.5, 2));
      await player.setProject(faded);
      expect(silentAt()).toBeCloseTo(4, 3);
      player.stop();
      player.stopAtEnd = false;
      await player.play(2);
      expect(state()).toMatchObject({ level: 1, end: Infinity });
    });

    test('stays closed when the song has ended, until a key is played or the song starts again', async () => {
      await open({ ...faded, tracks: [...faded.tracks, midiTrack('k', [])] });
      const ended = vi.fn();
      player.onEnded = ended;
      await player.play(3.6);
      await vi.waitFor(() => expect(ended).toHaveBeenCalled(), { timeout: 5000 });
      expect(state()).toMatchObject({ level: 0, end: Infinity });
      player.noteOn('k', 60, 1);
      expect(state().level).toBe(1);
      player.noteOff('k', 60);
      await player.play(3);
      player.stop();
      expect(state().level).toBeGreaterThan(0.3);
      expect(state().level).toBeLessThan(0.75);
      await player.play(0);
      expect(silentAt()).toBeCloseTo(4, 3);
    });
  });
});

describe('the field', () => {
  test('files keep it, a wrong one is mended or refused, and songs without it stay as they are', () => {
    const old = JSON.stringify({ ...plain, tracks: [] });
    expect(JSON.stringify(validateProject(JSON.parse(old)))).toBe(old);
    const stored = (fadeOut: unknown) => validateProject({ ...song(), fadeOut }).fadeOut;
    expect([8, 60, 1000, -1].map(stored)).toEqual([8, 60, 60, 0]);
    for (const wrong of ['8', null, NaN]) expect(() => stored(wrong)).toThrow('fadeOut');
  });

  test('reaches others who work on the song, and goes again', () => {
    const [bare, fade] = [song(), { ...song(), fadeOut: 8 }];
    const on = diff(bare, { ...bare, fadeOut: 8 });
    expect(on).toEqual([{ at: [], set: { fadeOut: 8 } }]);
    expect(applyBatch(bare, on)?.fadeOut).toBe(8);
    expect(applyBatch(bare, [{ at: [], set: { fadeOut: 1000 } }])?.fadeOut).toBe(60);
    const off = applyBatch(fade, diff(fade, bare))!;
    expect('fadeOut' in off).toBe(false);
  });

  test('leaves the finished mix of an imported song in use', () => {
    expect(soundSignature(faded)).toBe(soundSignature(plain));
  });
});

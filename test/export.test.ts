import { describe, expect, test, vi } from 'vitest';
import { encodeMp3 } from '../src/export/mp3.ts';
import { exportMidi } from '../src/export/midi.ts';
import { exportStems } from '../src/export/stems.ts';
import { encodeWav } from '../src/export/wav.ts';
import * as m4a from '../src/export/m4a.ts';
import { renderProject } from '../src/engine/offline.ts';
import { newMastering, soundSignature } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { openZip } from '../src/storage/zip.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const decode = async (b: Blob) => {
  const buffer = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await b.arrayBuffer());
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => {
    const d = new Float32Array(buffer.length);
    buffer.copyFromChannel(d, c);
    return d;
  });
};

describe('wav', () => {
  test('16-bit audio passes through bit for bit', async () => {
    // Every value there is, both ways round.
    const all = new Int16Array(65536).map((_, i) => i - 32768);
    const file = encodeWav(audio(Float32Array.from(all, (v) => v / 32768), Float32Array.from(all, (v) => -(v + 1) / 32768)), 16);
    const pcm = new Int16Array(await file.slice(44).arrayBuffer());
    expect(pcm.filter((_, i) => i % 2 === 0)).toEqual(all);
    const [l, r] = await decode(file);
    expect(await encodeWav(audio(l as Float32Array<ArrayBuffer>, r as Float32Array<ArrayBuffer>), 16).arrayBuffer()).toEqual(await file.arrayBuffer());
  });

  test('24 and 32 bits', async () => {
    const d = noise(5000);
    const [x] = await decode(encodeWav(audio(d), 24));
    expect(Math.max(...x!.map((v, i) => Math.abs(v - d[i]!)))).toBeLessThan(2 ** -23);
    expect((await decode(encodeWav(audio(d, d), 32)))[1]).toEqual(d);
  });

  test('too loud is clipped, not wrapped; dither keeps what rounding would lose', async () => {
    const pcm = async (v: number, dither = false) => new Int16Array(await encodeWav(audio(new Float32Array(20_000).fill(v)), 16, { dither }).slice(44).arrayBuffer());
    expect([(await pcm(1.5))[0], (await pcm(-1.5))[0]]).toEqual([32767, -32768]);
    const quiet = 0.3 / 32768;
    const mean = (d: Int16Array) => d.reduce((s, v) => s + v, 0) / d.length;
    expect([mean(await pcm(quiet)), mean(await pcm(quiet, true))]).toEqual([0, expect.closeTo(0.3, 1)]);
  });
});

test.each([128, 192, 256, 320] as const)('mp3 at %i kbps holds the same sound, as loud', async (kbps) => {
  const sine = new Float32Array(2 * SR).map((_, i) => 0.99 * Math.sin((2 * Math.PI * 1000 * i) / SR));
  const progress: number[] = [];
  const file = await encodeMp3(audio(sine, sine), kbps, (f) => progress.push(f));
  expect(Math.abs(file.size / 250 / kbps - 1)).toBeLessThan(0.1);
  expect(progress.at(-1)).toBe(1);
  const [l] = await decode(file);
  const mid = l!.subarray(SR / 2, SR);
  expect(Math.sqrt(mid.reduce((s, v) => s + v * v, 0) / mid.length)).toBeCloseTo(0.99 / Math.SQRT2, 2);
});

describe('stems', () => {
  const sounds = new Map([['a', audio(noise(SR, 1), noise(SR, 2))], ['b', audio(noise(SR, 3))]]);
  const p = {
    ...song(
      audioTrack('x', [{ assetId: 'a' }], { name: 'Lead/Vox?', volume: 0.5, pan: -0.3, sends: [{ busId: 'r', level: 0.4 }] }),
      audioTrack('y', [{ assetId: 'b', start: 0.5 }], { name: 'Bass', automation: { volume: [{ time: 0, value: 0 }, { time: 1.5, value: 1 }] } }),
    ),
    masterVolume: 0.7, buses: [{ id: 'r', name: 'R', returnLevel: 0.5, effects: [] }],
  };
  const stems = async (fader: 'pre' | 'post') => {
    const zip = await openZip((await exportStems(p, sounds, { deps: standIns(), bits: 32, tail: 0, fader })).blob);
    return { names: zip.names, audio: await Promise.all(zip.names.map(async (n) => decode(await zip.read(n)))) };
  };

  test('after the fader, they add up to the mix', async () => {
    const { names, audio: s } = await stems('post');
    expect(names).toEqual(['01 Lead_Vox_.wav', '02 Bass.wav']);
    expect(s.map(([l]) => l!.length)).toEqual([1.5 * SR, 1.5 * SR]);
    const mix = await renderProject(p, sounds, { deps: standIns(), includeMaster: false });
    const want = mix.getChannelData(1);
    expect(s[0]![1]!.every((v, i) => Math.abs(v + s[1]![1]![i]! - want[i]!) < 1e-6)).toBe(true);
    expect(mix.length).toBe(want.length);
  });

  test('tracks above full level make all files quieter by the same amount, so they still add up', async () => {
    const loud = new Map([['a', audio(noise(SR, 1))], ['b', audio(noise(SR, 3).map((v) => v * 1.5 / 0.5))]]);
    const q = song(audioTrack('x', [{ assetId: 'a' }], { name: 'A' }), audioTrack('y', [{ assetId: 'b' }], { name: 'B' }));
    const make = async (more: Parameters<typeof exportStems>[2]) => {
      const made = await exportStems(q, loud, { deps: standIns(), tail: 0, ...more });
      const zip = await openZip(made.blob);
      return { made, sound: await Promise.all(zip.names.map(async (n) => (await decode(await zip.read(n)))[0]!)) };
    };
    const peak = (d: Float32Array) => d.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const full = await make({ bits: 32 });
    expect(full.made.lowered).toBe(1);
    const most = Math.max(...full.sound.map(peak));
    expect(most).toBeGreaterThan(1.2);
    const told: number[] = [];
    for (const bits of [16, 24] as const) {
      const { made, sound } = await make({ bits, onProgress: (f) => told.push(f) });
      expect(made.lowered).toBeCloseTo(most, 5);
      // The first track isn't too loud by itself, and is known before the second.
      sound.forEach((d, t) => expect(d.every((v, i) => Math.abs(v * most - full.sound[t]![i]!) < most * 2 ** (2 - bits))).toBe(true));
      expect(told).toEqual([...told].sort((a, b) => a - b));
      expect(told.splice(0).at(-1)).toBe(1);
    }
    expect((await make({ format: 'mp3' })).made.lowered).toBeCloseTo(most * 10 ** (1 / 20), 5);
    const one = await exportStems(q, loud, { deps: standIns(), tail: 0, trackIds: ['y'] });
    expect(one.lowered).toBeCloseTo(most, 5);
    expect(peak((await decode(one.blob))[0]!)).toBeCloseTo(1, 5);
    expect((await exportStems(q, loud, { deps: standIns(), tail: 0, trackIds: ['x'] })).lowered).toBe(1);
  });

  test('stopping by the signal ends them at once', async () => {
    const stop = new AbortController();
    const told: number[] = [];
    const work = exportStems(p, sounds, { deps: standIns(), signal: stop.signal, onProgress: (f) => { told.push(f); stop.abort(new Error('Enough')); } });
    await expect(work).rejects.toThrow('Enough');
    // Not even the first of the two is finished.
    expect(told.length).toBe(1);
  });

  test('one chosen track comes as its own file, from the start of the song', async () => {
    const one = await exportStems(p, sounds, { deps: standIns(), bits: 32, tail: 0, fader: 'pre', trackIds: ['y'] });
    expect(one).toMatchObject({ ext: 'wav', name: 'Bass' });
    expect(one.blob.type).toBe('audio/wav');
    const [left] = await decode(one.blob);
    expect(left).toHaveLength(1.5 * SR);
    expect(left!.subarray(0, SR / 2).every((v) => v === 0)).toBe(true);
    const want = noise(SR, 3);
    expect(left!.subarray(SR / 2).every((v, i) => v === want[i])).toBe(true);
  });

  test('chosen tracks use the mix\'s M4A encoder and all have the same length', async () => {
    const lengths: number[] = [];
    const encode = vi.spyOn(m4a, 'encodeM4a').mockImplementation(async (buffer) => {
      lengths.push(buffer.length);
      return encodeWav(buffer, 32);
    });
    const made = await exportStems(p, sounds, { deps: standIns(), bits: 32, tail: 0, format: 'm4a' });
    expect(made.ext).toBe('zip');
    expect(lengths).toEqual([1.5 * SR, 1.5 * SR]);
    expect((await openZip(made.blob)).names).toEqual(['01 Lead_Vox_.m4a', '02 Bass.m4a']);
    encode.mockRestore();
  });

  test('they leave out mastering and the finished mix', async () => {
    const mastered = { ...p, mastering: newMastering('loud') };
    const imported = { ...mastered, exactMix: { assetId: 'b', delay: 0, masterVolume: 0.7, signature: soundSignature(mastered) } };
    const files = async (song: Project) => new Uint8Array(await (await exportStems(song, sounds, { deps: standIns(), bits: 32, tail: 0 })).blob.arrayBuffer());
    const [a, b] = await Promise.all([files(p), files(imported)]);
    // Two zips made at different moments may differ in their dates, so compare the sound.
    const inside = async (bytes: Uint8Array<ArrayBuffer>) => {
      const zip = await openZip(new Blob([bytes]));
      return Promise.all(zip.names.map(async (n) => new Uint8Array(await (await zip.read(n)).arrayBuffer())));
    };
    const [x, y] = await Promise.all([inside(a), inside(b)]);
    expect(x.every((f, i) => f.length === y[i]!.length && f.every((v, j) => v === y[i]![j]))).toBe(true);
  });

  test('before the fader, they are the recordings', async () => {
    const { audio: s } = await stems('pre');
    expect(s[0]![1]!.subarray(0, SR)).toEqual(noise(SR, 2));
    expect(s[1]![0]!.subarray(SR / 2)).toEqual(noise(SR, 3));
  });
});

test('midi writes loops out and leaves recordings and muted clips alone', async () => {
  const n = { start: 0, duration: 0.5, pitch: 60, velocity: 1 };
  const t = midiTrack('k', [n], { start: 1, duration: 2, loopLength: 1 });
  const muted = { ...t.regions[0]!, id: 'm', muted: true };
  const write = vi.fn((_: unknown) => new Uint8Array([1]));
  exportMidi(song(audioTrack('a', [{}]), { ...t, regions: [...t.regions, muted] }), write as never);
  expect(write.mock.calls[0]![0]).toMatchObject({ bpm: 120, tracks: [{ name: 'k', drums: false, notes: [{ start: 1 }, { start: 2 }] }] });
  expect(() => exportMidi(song(audioTrack('a', [{}])))).toThrow('no notes');
  const real = new Uint8Array(await exportMidi(song(t)).arrayBuffer());
  expect(String.fromCharCode(...real.subarray(0, 4))).toBe('MThd');
});

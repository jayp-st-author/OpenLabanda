import { describe, expect, test } from 'vitest';
import { aacTrim, AudioStore, neededAssets, packSilence } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { clipOf } from '../src/engine/regions.ts';
import { encodeWav } from '../src/export/wav.ts';
import { soundSignature } from '../src/model/ops.ts';
import type { Asset, Project } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const asset = (id: string): Asset => ({ id, name: `${id}.wav`, kind: 'audio', ext: 'wav' });
const withAssets = (p: Project, ...ids: string[]): Project => ({ ...p, assets: Object.fromEntries(ids.map((id) => [id, asset(id)])) });
const wav = (...c: Float32Array<ArrayBuffer>[]) => encodeWav(audio(...c), 32);
const samples = (b: AudioBuffer, c = 0) => {
  const d = new Float32Array(b.length);
  b.copyFromChannel(d, c);
  return d;
};

/** Sound with a second and a half of nothing at the start, and four seconds in the middle. */
const gappy = (seed: number) => noise(8 * SR, seed).map((v, i) => (i < 1.5 * SR || (i > 2 * SR && i < 6 * SR) ? 0 : v));

describe('memory', () => {
  test('a render without its silences plays back the same, sample for sample', async () => {
    const [l, r] = [gappy(1), gappy(2)];
    const store = new AudioStore(async () => wav(l, r));
    const p = withAssets(song(audioTrack('t', [], { playback: 'exact', exact: { assetId: 'x' } })), 'x');
    await store.loadProject(p);
    const clip = store.clip('x')!;
    expect(clip.segments.length).toBe(2);
    expect(clip.channels[0]!.length).toBeLessThan(2.6 * SR);
    expect(samples(store.get('x')!, 1)).toEqual(r);
    const out = await renderProject(p, store, { deps: standIns() });
    expect(out.length).toBe(8 * SR);
    expect(samples(out, 0)).toEqual(l);
    expect(samples(out, 1)).toEqual(r);
    const part = await renderProject(p, store, { deps: standIns(), start: 1.7, end: 6.5 });
    expect(samples(part)).toEqual(l.slice(Math.round(1.7 * SR), Math.round(6.5 * SR)));
  });

  test('identical sides are stored once', async () => {
    const d = noise(SR);
    const store = new AudioStore(async (id) => (id === 'twin' ? wav(d, d) : wav(d, noise(SR, 5))));
    expect((await store.load('twin')).numberOfChannels).toBe(1);
    expect((await store.load('stereo')).numberOfChannels).toBe(2);
  });

  test('short and silent files survive packing', () => {
    expect(packSilence(clipOf(audio(noise(10)))).segments).toEqual([{ at: 0, from: 0, frames: 10 }]);
    expect(packSilence(clipOf(audio(new Float32Array(3 * SR))))).toMatchObject({ segments: [], length: 3 * SR });
  });
});

describe('loading', () => {
  const both = audioTrack('t', [{ assetId: 'clip' }], { exact: { assetId: 'render' } });

  test('needs only what the playback modes use, and lets go of the rest', async () => {
    const asked: string[] = [];
    const store = new AudioStore(async (id) => { asked.push(id); return wav(noise(100)); });
    const editable = withAssets(song(both), 'clip', 'render', 'unused');
    const exact = { ...editable, tracks: [{ ...both, playback: 'exact' as const }] };
    expect([neededAssets(editable), neededAssets(exact)]).toEqual([['clip'], ['render']]);
    const progress: [number, number][] = [];
    await store.loadProject(editable, (...x) => progress.push(x));
    expect(progress).toEqual([[0, 1], [1, 1]]);
    await store.loadProject(exact);
    expect([store.has('clip'), store.has('render')]).toEqual([false, true]);
    await store.loadProject(exact);
    expect(asked).toEqual(['clip', 'render']);
  });

  test('the finished mix is always kept at hand, without its silences', async () => {
    const mix = gappy(4);
    const store = new AudioStore(async (id) => wav(id === 'mix' ? mix : noise(100)));
    const p = withAssets({ ...song(both), exactMix: { assetId: 'mix', delay: 0, masterVolume: 1, signature: 'outdated' } }, 'clip', 'mix');
    expect(neededAssets(p)).toEqual(['mix', 'clip']);
    await store.loadProject(p);
    expect(store.clip('mix')!.segments.length).toBe(2);
    const out = await renderProject({ ...p, exactMix: { ...p.exactMix!, signature: soundSignature(p) } }, store, { deps: standIns() });
    expect(samples(out)).toEqual(mix);
  });

  test('sampler pads count', () => {
    const pad = { pitch: 36, name: '', assetId: 'kick', gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true };
    expect(neededAssets(song(midiTrack('d', [], {}, { kind: 'drums', instrument: { id: 'sampler', params: {}, pads: [pad] } })))).toEqual(['kick']);
    // Also next to the original render, for keys played by hand; but an export can do without them.
    const drums = midiTrack('d', [], {}, { kind: 'drums', instrument: { id: 'sampler', params: {}, pads: [pad] }, playback: 'exact', exact: { assetId: 'render' } });
    expect(neededAssets(song(drums))).toEqual(['render', 'kick']);
    return expect(renderProject(song(drums), new Map([['render', audio(noise(100))]]), { deps: standIns() })).resolves.toBeInstanceOf(AudioBuffer);
  });

  test('a recording stays until its file is stored, and one bad file does not stop the others', async () => {
    const store = new AudioStore(async (id) => (id === 'bad' ? new Blob(['nonsense']) : id === 'good' ? wav(noise(100)) : undefined));
    store.put('take', audio(noise(50)));
    const p = withAssets(song(audioTrack('t', [{ assetId: 'bad' }, { assetId: 'good' }])), 'bad', 'good');
    await expect(store.loadProject(p)).rejects.toThrow(/bad\.wav/);
    expect([store.has('good'), store.has('take')]).toEqual([true, true]);
    // Told once: the next edit says nothing, another song or a file that turns up starts anew.
    await store.loadProject({ ...p, name: 'edited' });
    await store.loadProject({ ...p, id: 'other', tracks: [] });
    await expect(store.loadProject(p)).rejects.toThrow('"bad.wav"');
    store.put('bad', wav(noise(50)));
    await store.loadProject(p);
    expect(store.has('bad')).toBe(true);
    store.put('take', wav(noise(50)));
    await store.loadProject({ ...p, tracks: [] });
    expect(store.has('take')).toBe(false);
    expect((await store.load('take')).length).toBe(50);
    await expect(store.load('gone')).rejects.toThrow('missing');
  });
});

test('AAC padding is trimmed only where the decoder left it in', () => {
  const hex = (n: number, digits = 8) => n.toString(16).toUpperCase().padStart(digits, '0');
  const [delay, pad, real] = [2112, 700, 100_000];
  const tag = new TextEncoder().encode(`xx----iTunSMPB\0\0\0data ${hex(0)} ${hex(delay)} ${hex(pad)} ${hex(real, 16)} ${hex(0)}`);
  const total = delay + real + pad;
  expect(aacTrim(tag, total, SR)).toEqual({ from: delay, length: real });
  expect(aacTrim(tag, real, SR)).toEqual({ from: 0, length: real });
  expect(aacTrim(tag, real + pad, SR)).toEqual({ from: 0, length: real });
  // One block more at the end than the file says.
  expect(aacTrim(tag, total + 1024, SR)).toEqual({ from: delay, length: real });
  // A 48 kHz file decoded at 44.1 kHz.
  const k = SR / 48000;
  expect(aacTrim(tag, Math.round(total * k), SR)).toEqual({ from: Math.round(delay * k), length: Math.round(real * k) });
  expect(aacTrim(tag, 5000, SR)).toEqual({ from: 0, length: 5000 });
  expect(aacTrim(new Uint8Array(100), total, SR)).toEqual({ from: 0, length: total });
});

test('recordings are kept in as few bits as give back the very same samples, read either way', async () => {
  const bits = (n: number) => (d: Float32Array<ArrayBuffer>) => d.map((v) => Math.floor(v * 2 ** (n - 1)) / 2 ** (n - 1) + 0);
  const [l, r] = [gappy(1), gappy(2)];
  // Where there is sound: long silences aren't kept, only that they are silent.
  const but = (v: number) => bits(16)(l).map((x, i) => (i === 80_000 ? v : x));
  const every = Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768);
  for (const [want, ...sides] of [
    [16, bits(16)(l), bits(16)(r)], [16, bits(16)(l)], [16, every], [16, new Float32Array(100)], [24, bits(24)(l), bits(24)(r)], [24, bits(16)(l), bits(24)(r)], [24, but(2 ** -23)],
    [32, l, r], [32, but(1)], [32, but(-1.1)], [32, but(-0)], [32, but(2 ** -24)], [32, bits(16)(l), r],
  ] as [number, ...Float32Array<ArrayBuffer>[]][]) {
    const store = new AudioStore(async (id) => files.get(id));
    const buffer = audio(...sides);
    const depth = await store.bitsFor(buffer);
    expect(depth).toBe(want);
    const files = new Map([['x', encodeWav(buffer, depth)]]);
    await store.loadProject(withAssets(song(audioTrack('t', [], { playback: 'exact', exact: { assetId: 'x' } })), 'x'));
    const other = new AudioStore(async (id) => files.get(id));
    for (const got of [store.get('x')!, await other.load('x')]) {
      sides.forEach((d, c) => expect(Buffer.from(samples(got, c).buffer).equals(Buffer.from(d.buffer)), `${want}`).toBe(true));
    }
  }
});

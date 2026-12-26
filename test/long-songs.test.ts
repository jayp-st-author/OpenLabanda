/** Long songs: the page goes on answering, workers are used, and Cancel ends the work. */
import { afterEach, expect, test, vi } from 'vitest';
import { renderProject } from '../src/engine/offline.ts';
import { encodeLongWav, encodeWav } from '../src/export/wav.ts';
import { peakOf, scale } from '../src/export/level.ts';
import { readMidi } from '../src/midi/file.ts';
import { inRange, newProject, setTempo } from '../src/model/ops.ts';
import type { Bus, Effect } from '../src/model/types.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** How often the page has its turn during some work. */
async function turns(work: () => Promise<unknown>): Promise<number> {
  let [count, over] = [0, false];
  const beat = () => { count++; if (!over) setImmediate(beat); };
  setImmediate(beat);
  try { await work(); } finally { over = true; }
  return count;
}

test('a long WAV is made in pieces, with the bytes it has when made at once', async () => {
  const sound = audio(noise(1_200_001, 1), noise(1_200_001, 2));
  for (const bits of [16, 24, 32] as const) {
    const [calm, once] = await Promise.all([encodeLongWav(sound, bits), encodeWav(sound, bits)].map(async (b) => Buffer.from(await (await b).arrayBuffer())));
    expect(calm!.equals(once!)).toBe(true);
  }
  const mono = audio(noise(16_385, 3));
  expect(await (await encodeLongWav(mono, 24)).arrayBuffer()).toEqual(await encodeWav(mono, 24).arrayBuffer());
  const long = audio(noise(120 * SR, 1), noise(120 * SR, 2));
  expect(await turns(() => encodeLongWav(long, 16, { dither: true }))).toBeGreaterThan(5);
  expect(await turns(() => peakOf(long))).toBeGreaterThan(2);
  const before = await peakOf(long);
  await scale(long, 0.5);
  expect(await peakOf(long)).toBe(before / 2);
  const stop = new AbortController();
  setImmediate(() => stop.abort(new Error('Enough')));
  await expect(encodeLongWav(long, 16, { dither: true, signal: stop.signal })).rejects.toThrow('Enough');
});

const drive: Effect = { id: 'drive', type: 'overdrive', bypass: false, params: {} };
const sounds = new Map([['a', audio(noise(10 * SR, 1), noise(10 * SR, 2))]]);
/** 20 tracks with an effect and 20 with notes. */
const songOf = (seconds: number) => song(...Array.from({ length: 40 }, (_, i) => (i % 2
  ? midiTrack(`keys ${i}`, [{ pitch: 60, velocity: 0.5, start: 0, duration: 1 }], { duration: seconds })
  : audioTrack(`drums ${i}`, [{ assetId: 'a', duration: seconds, loopLength: 10 }], { effects: [drive] }))));

/** Workers for tracks that a song gets, before anything is worked out. */
async function workersFor(seconds: number, deviceMemory: number, phone = false, buses: Bus[] = []): Promise<number> {
  let [open, ended] = [0, 0];
  const stop = new AbortController();
  const enough = () => setTimeout(() => stop.abort(new Error('Enough')), 50);
  vi.stubGlobal('navigator', { hardwareConcurrency: 12, maxTouchPoints: phone ? 5 : 0, deviceMemory });
  vi.stubGlobal('Worker', class { constructor() { open++; enough(); } postMessage() {} terminate() { ended++; } });
  // The browser alone.
  const Real = OfflineAudioContext;
  vi.stubGlobal('OfflineAudioContext', class extends Real {
    constructor(channels: number, length: number, rate: number) {
      super(channels, Math.min(length, SR), rate);
      if (length > 1) enough();
    }
  });
  const p = songOf(seconds);
  const sends = buses.map((b) => ({ busId: b.id, level: 0.5 }));
  await expect(renderProject({ ...p, buses, tracks: p.tracks.map((t) => ({ ...t, sends })) }, sounds, { signal: stop.signal })).rejects.toThrow('Enough');
  vi.unstubAllGlobals();
  expect(ended).toBe(open);
  // One of them is for the last pass.
  return Math.max(0, open - 1);
}

test('long songs get workers on a computer, and phones keep their limit', async () => {
  expect(await workersFor(15 * 60, 8)).toBeGreaterThanOrEqual(4);
  expect(await workersFor(60 * 60, 8)).toBeGreaterThanOrEqual(2);
  expect(await workersFor(15 * 60, 4, true)).toBe(0);
  const buses = ['room', 'echo', 'wide'].map((id): Bus => ({ id, name: id, returnLevel: 1, effects: [] }));
  expect(await workersFor(15 * 60, 8, false, buses)).toBeGreaterThanOrEqual(4);
  // Too long for 3 GB, a small computer, and a phone.
  expect(await workersFor(60 * 60, 8, false, buses)).toBe(0);
  expect(await workersFor(15 * 60, 4, false, buses)).toBe(0);
  expect(await workersFor(15 * 60, 4, true, buses)).toBe(0);
});

test.each([[1, 'in a pause'], [3, 'in a pause'], [1, 'between two']])('after Cancel the browser works nothing more out: %i group(s), %s', async (groups, when) => {
  const contexts: OfflineAudioContext[] = [];
  const Real = OfflineAudioContext;
  vi.stubGlobal('OfflineAudioContext', class extends Real {
    constructor(channels: number, length: number, rate: number) {
      super(channels, length, rate);
      if (length > 1) contexts.push(this);
    }
  });
  const p = songOf(300);
  const stop = new AbortController();
  const cancel = () => stop.abort(new Error('Enough'));
  const onProgress = () => { if (when === 'in a pause') cancel(); else setTimeout(cancel, 5); };
  await expect(renderProject({ ...p, tracks: p.tracks.slice(0, 4) }, sounds, { groups, workers: false, signal: stop.signal, onProgress })).rejects.toThrow('Enough');
  expect(contexts).toHaveLength(groups);
  const where = () => contexts.map((c) => [c.state, c.currentTime]);
  // One that was in a pause just then still goes on to the next.
  const rests = async () => {
    const was = where();
    await new Promise((done) => { setTimeout(done, 300); });
    return JSON.stringify(where()) === JSON.stringify(was) && contexts.every((c) => c.state === 'suspended');
  };
  await expect.poll(rests, { timeout: 20_000 }).toBe(true);
  const then = where();
  await new Promise((done) => { setTimeout(done, 1000); });
  expect(where()).toEqual(then);
  for (const c of contexts) expect(c.currentTime).toBeLessThan(30);
});

/** One track, from bytes. */
const midi = (bytes: ArrayLike<number>) => {
  const file = new Uint8Array(22 + bytes.length);
  file.set([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 100, 0x4d, 0x54, 0x72, 0x6b]);
  new DataView(file.buffer).setUint32(18, bytes.length);
  file.set(bytes, 22);
  return readMidi(file);
};

test('an absurd tempo becomes one a song can have, and notes keep their seconds', () => {
  const { bpm, tracks: [track] } = midi([0, 0xff, 0x51, 3, 0, 0, 1, 100, 0x90, 60, 100, 100, 60, 0, 0, 0xff, 0x2f, 0]);
  expect(bpm).toBe(1000);
  expect(track!.notes[0]).toMatchObject({ start: 1e-6, duration: 1e-6 });
  expect(() => validateProject(setTempo(newProject(), bpm!))).not.toThrow();
  expect([6e7, 0.001, 137.5].map(inRange)).toEqual([1000, 1, 137.5]);
});

test('200,000 notes of one pitch held at once are read without delay', () => {
  const count = 200_000;
  const bytes = new Uint8Array(count * 8 + 4);
  for (let i = 0; i < count; i++) {
    bytes.set([1, 0x90, 60, 100], i * 4);
    bytes.set([1, 0x80, 60, 0], (count + i) * 4);
  }
  bytes.set([0, 0xff, 0x2f, 0], count * 8);
  const from = performance.now();
  const { notes } = midi(bytes).tracks[0]!;
  expect(performance.now() - from).toBeLessThan(8000);
  expect(notes).toHaveLength(count);
  // The oldest ends first, so all are equally long.
  for (const i of [0, 1, count - 1]) expect(notes[i]!.duration).toBeCloseTo(count * 0.005, 6);
});

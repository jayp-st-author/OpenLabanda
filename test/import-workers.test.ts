/** What workers do for an import comes to the same, sample for sample, as the page doing it. */
import { afterEach, expect, test, vi } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { checksum, readWav } from '../src/engine/files.ts';
import { renderProject } from '../src/engine/offline.ts';
import { findPcm, readPcm } from '../src/engine/pcm.ts';
import { encodeWav } from '../src/export/wav.ts';
import { dryMix, withoutOff } from '../src/import/dry.ts';
import { endResting, openLanes, withSums } from '../src/import/lanes.ts';
import { crc32 } from '../src/storage/zip.ts';
import type { Project } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR } from './engine-kit.ts';
import { NodeWorker, started } from './workers.ts';

const useWorkers = (Kind: unknown = NodeWorker) => { vi.stubGlobal('Worker', Kind); vi.stubGlobal('navigator', { hardwareConcurrency: 4, maxTouchPoints: 0 }); };
afterEach(() => { endResting(); for (const w of started.splice(0)) w.terminate(); vi.unstubAllGlobals(); vi.useRealTimers(); });
class Broken extends NodeWorker { constructor() { super(new URL('./nothing-here.ts', import.meta.url)); } }

/** Longer than two parts. */
const SECONDS = 13;
const sound = (seed: number, from = 0, to = SECONDS, sides = 2) => audio(...Array.from({ length: sides }, (_, c) => (
  noise(SECONDS * SR, seed + 9 * c).map((v, i) => (i < from * SR || i >= to * SR ? 0 : v * 0.3))
)));

test('recorded tracks added up in parts are the render, sample for sample', async () => {
  const files = new Map([
    ['long', sound(1)], ['gaps', audio(...[3, 4].map((seed) => noise(SECONDS * SR, seed).map((v, i) => (Math.floor(i / SR) % 5 < 3 ? v * 0.3 : 0))))],
    // Its sound ends right behind the first part.
    ['short', sound(5, 2, (1 << 18) / SR + 0.001)], ['mono', sound(7, 0, SECONDS, 1)], ['clips', sound(8)],
  ].map(([id, x]) => [id as string, encodeWav(x as AudioBuffer, 16)]));
  const exact = (id: string, more = {}) => audioTrack(id, [], { playback: 'exact', exact: { assetId: id }, ...more });
  const project: Project = song(
    exact('long', { pan: -0.4, volume: 0.7 }), exact('gaps', { volume: 0.83 }), exact('short', { pan: 0.9 }),
    exact('mono', { automation: { volume: [{ time: 1, value: 0.2 }, { time: 9, value: 1 }], pan: [{ time: 2, value: -1 }, { time: 10, value: 0.8 }] } }),
    audioTrack('clips', [{ id: 'one', assetId: 'clips', duration: 3.3, fadeOut: 0.5 }, { id: 'two', assetId: 'clips', start: 5.21, offset: 1.7, duration: 6, gain: 0.6 }, { id: 'over', assetId: 'clips', start: 2.4, offset: 4, duration: 4.1 }],
      { volume: 0.61, sends: [{ busId: 'silent', level: 0.5 }] }),
    exact('long', { id: 'muted', muted: true }), exact('gaps', { id: 'not soloed' }),
  );
  for (const t of project.tracks) t.solo = t.id !== 'not soloed';
  project.masterVolume = 0.8;
  // One that is heard has its song rendered on the page.
  project.buses = [{ id: 'silent', name: 'Silent', effects: [], returnLevel: 0 }];
  const store = new AudioStore(async (id) => files.get(id));
  await store.loadProject(project);
  const length = SECONDS * SR - 777;
  const good = await renderProject(project, store, { includeMaster: false, start: 0, end: length / SR, tail: 0 });
  useWorkers();
  // A worker that gives up leaves its parts to the page.
  const complain = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const Kind of [NodeWorker, Broken]) {
    useWorkers(Kind);
    const mine = await withSums(SR, ({ add }) => dryMix(project, store, { length, sampleRate: SR, add }));
    expect(started).toHaveLength(3);
    started.length = 0;
    endResting();
    expect(mine.length).toBe(length);
    for (const c of [0, 1]) expect(Buffer.from(mine.getChannelData(c).buffer).equals(Buffer.from(good.getChannelData(c).buffer))).toBe(true);
  }
  expect(complain).toHaveBeenCalled();
  complain.mockRestore();
  // Tracks whose effects are all off are added up as well. Only the order may differ, and with it the last digits.
  useWorkers();
  const effects = [{ id: 'drive', type: 'overdrive', params: {}, bypass: true }];
  const off = { ...project, tracks: project.tracks.map((t) => (t.id === 'clips' ? { ...t, effects } : t)) };
  const [theirs, mine] = [await renderProject(off, store, { includeMaster: false, start: 0, end: length / SR, tail: 0, workers: false }), await withSums(SR, ({ add }) => dryMix(off, store, { length, sampleRate: SR, add }))];
  expect(started).toHaveLength(3);
  const [a, b] = [theirs.getChannelData(0), mine.getChannelData(0)];
  expect(a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0)).toBeLessThan(1e-6);
}, 60_000);

test('many tracks go to the workers in shorter parts, so the copies stay under a limit', async () => {
  let [held, most] = [0, 0];
  class Counted extends NodeWorker {
    private readonly given: number[] = [];
    override postMessage(message: unknown, transfer: ArrayBuffer[] = []): void {
      if (typeof (message as unknown[])[0] === 'string') {
        this.given.push(transfer.reduce((sum, b) => sum + b.byteLength, 0));
        held += this.given.at(-1)!;
        most = Math.max(most, held);
        const answer = this.onmessage!;
        this.onmessage = (event) => { this.onmessage = answer; held -= this.given.shift()!; answer(event); };
      }
      super.postMessage(message, transfer);
    }
  }
  const project = song(...Array.from({ length: 40 }, (_, i) => audioTrack(`t${i}`, [{ assetId: 'one', duration: SECONDS }], { volume: 0.02 * (i + 1) })));
  const file = encodeWav(sound(1), 16);
  const store = new AudioStore(async () => file);
  await store.loadProject(project);
  const good = await renderProject(project, store, { includeMaster: false, start: 0, end: SECONDS, tail: 0 });
  useWorkers(Counted);
  for (const [maxTouchPoints, workers, limit] of [[0, 8, 128], [5, 4, 48]] as const) {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, maxTouchPoints });
    most = 0;
    const mine = await withSums(SR, ({ add }) => dryMix(project, store, { length: SECONDS * SR, sampleRate: SR, add }));
    expect(started).toHaveLength(workers);
    expect(held).toBe(0);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(limit * 2 ** 20);
    for (const c of [0, 1]) expect(Buffer.from(mine.getChannelData(c).buffer).equals(Buffer.from(good.getChannelData(c).buffer))).toBe(true);
    endResting();
    started.length = 0;
  }
}, 60_000);

test('resting workers that nobody takes still go', async () => {
  vi.useFakeTimers();
  const all: Still[] = [];
  class Still { ended = false; constructor() { all.push(this); } postMessage() {} terminate() { this.ended = true; } }
  useWorkers(Still);
  // Two at the same time leave twice as many as the next one needs.
  await Promise.all([withSums(SR, async () => {}), withSums(SR, async () => {})]);
  expect(all).toHaveLength(6);
  const control = new AbortController();
  openLanes([SR, 1, null], control);
  expect(all).toHaveLength(6);
  vi.advanceTimersByTime(10_000);
  expect(all.filter((w) => w.ended)).toHaveLength(3);
  control.abort();
  expect(all.every((w) => w.ended)).toBe(true);
});

test('only effects that change nothing are left out', () => {
  const effect = (bypass: boolean) => ({ id: 'drive', type: 'overdrive', params: {}, bypass });
  const left = (more: object) => withoutOff(audioTrack('a', [], more)).effects.length;
  expect(left({ effects: [effect(true), effect(true)] })).toBe(0);
  expect(left({ effects: [effect(true), effect(false)] })).toBe(2);
  expect(left({ effects: [effect(true)], fxMix: 0.7 })).toBe(1);
  expect(left({ effects: [effect(true)], automation: { fxMix: [{ time: 0, value: 1 }] } })).toBe(1);
});

test('files are read and checked in a worker as on the page', async () => {
  const file = encodeWav(sound(1, 3, 9), 16);
  const pcm = (await findPcm(file, SR))!;
  const [clip, sum] = [await readPcm(file, pcm, SR), crc32(0, new Uint8Array(await file.arrayBuffer()))];
  expect(clip.segments).toHaveLength(1);
  for (const Kind of [NodeWorker, Broken]) {
    useWorkers(Kind);
    expect(await Promise.all([readWav(file, pcm, SR), checksum(file)])).toEqual([clip, sum]);
    expect(started.length).toBeGreaterThan(0);
    // They go when nothing has come for a while.
    await vi.waitFor(() => expect(started.every((w) => w.ended)).toBe(true));
    started.length = 0;
  }
});

/** Measuring the rest in parts, on several threads or on one, comes to the same as the simple way. */
import { Worker as Thread } from 'node:worker_threads';
import { afterEach, expect, test, vi } from 'vitest';
import { finishImport } from '../src/import/finish.ts';
import { endResting } from '../src/import/lanes.ts';
import { measureRest } from '../src/import/rest.ts';
import type { ImportResult } from '../src/import/types.ts';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { readShares } from '../src/engine/rest.ts';
import { encodeWav } from '../src/export/wav.ts';
import { newMastering } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR } from './engine-kit.ts';
import { measureRest as simply } from './rest-simple.ts';

/** Long enough for three parts, the last of them short. */
const SECONDS = 13;
const LATE = 300;
const bursts = (seed: number, period: number, from = 0, to = SECONDS, sides = 2) => audio(...Array.from({ length: sides }, (_, c) => (
  noise(SECONDS * SR, seed + 9 * c).map((v, i) => (i < from * SR || i >= to * SR ? 0 : v * 0.3 * Math.max(0.05, Math.sin((i / SR) * period)) ** 2))
)));

/** Effects, a send, automation, mono sound, long silences and clips cut in the middle, with a finished mix that comes late and has a track of its own. */
async function imported(mastered: boolean) {
  const sounds: Record<string, AudioBuffer> = {
    exact: bursts(1, 5, 2, 11), clips: bursts(2, 9), mono: bursts(3, 7, 0, SECONDS, 1), short: bursts(4, 3, 7, 8.5), wet: bursts(5, 6, 1, 5), sent: bursts(6, 4, 0, 9),
  };
  const whole = (assetId: string) => [{ id: assetId, assetId, duration: SECONDS }];
  const effect = (id: string, type: string) => ({ id, type, params: {}, bypass: false });
  const tracks = [
    audioTrack('exact', [], { playback: 'exact', exact: { assetId: 'exact' }, pan: -0.4 }),
    audioTrack('clips', [{ id: 'one', assetId: 'clips', duration: 3.3, fadeOut: 0.5 }, { id: 'two', assetId: 'clips', start: 5.21, offset: 1.7, duration: 6, gain: 0.6 }], { volume: 0.8 }),
    audioTrack('mono', whole('mono'), { automation: { volume: [{ time: 1, value: 0.2 }, { time: 9, value: 1 }], pan: [{ time: 2, value: -1 }, { time: 10, value: 0.8 }] } }),
    audioTrack('short', whole('short'), { pan: 0.7 }),
    audioTrack('wet', whole('wet'), { effects: [effect('drive', 'overdrive')], volume: 0.7 }),
    audioTrack('sent', whole('sent'), { sends: [{ busId: 'room', level: 0.4 }], volume: 0.5 }),
    audioTrack('muted', whole('clips'), { muted: true }),
  ];
  const base: Project = { ...song(...tracks), masterVolume: 0.8, buses: [{ id: 'room', name: 'Room', returnLevel: 0.8, effects: [effect('hall', 'reverb')] }] };
  const mixdown = async (p: Project, from: Record<string, AudioBuffer>) => {
    const store = new AudioStore();
    for (const [id, x] of Object.entries(from)) store.put(id, x);
    const x = await renderProject(p, store, { tail: 0 });
    return audio(...[0, 1].map((c) => { const late = new Float32Array(x.length + LATE); late.set(x.getChannelData(c), LATE); return late; }));
  };
  const mix = await mixdown({ ...base, mastering: mastered ? newMastering('punchy', 0.6) : null }, { ...sounds, short: bursts(50, 3, 7, 8.5) });
  const assets = new Map([...Object.entries(sounds), ['mix', mix] as const].map(([id, x]) => [id, encodeWav(x, 32)]));
  const before: ImportResult = {
    assets, project: {
      ...base, assets: Object.fromEntries([...assets.keys()].map((id) => [id, { id, name: id, kind: 'audio', ext: 'wav' }])),
      mastering: mastered ? { ...newMastering('balanced', 0.5), learned: { name: 'Theirs', intensity: 0.5, ceiling: 1, table: [] } } : null,
      origin: { app: 'bandlab', revisionId: 'r', importedAt: '', mixdownAssetId: 'mix', notes: [] },
    },
  };
  const project = await finishImport(before);
  const store = new AudioStore(async (id) => assets.get(id));
  await store.loadProject(project);
  return { before, project, store, mix: await store.load('mix') };
}

/** The browser's workers, on Node's threads. */
let threads: Thread[] = [];
class Threads {
  onmessage?: (e: { data: unknown }) => void;
  onerror?: () => void;
  private readonly thread: Thread;
  constructor(url: URL) {
    const code = `
      const { parentPort, workerData } = require('node:worker_threads');
      globalThis.self = globalThis;
      globalThis.postMessage = (data) => parentPort.postMessage(data);
      const ready = import(workerData);
      parentPort.on('message', async (data) => { await ready; globalThis.onmessage({ data }); });`;
    threads.push(this.thread = new Thread(code, { eval: true, workerData: url.href }));
    this.thread.on('message', (data) => this.onmessage?.({ data }));
    this.thread.on('error', () => this.onerror?.());
  }
  postMessage(data: unknown, transfer: ArrayBuffer[] = []) { this.thread.postMessage(data, transfer); }
  terminate() { void this.thread.terminate(); }
}
const useThreads = () => { vi.stubGlobal('Worker', Threads); vi.stubGlobal('navigator', { hardwareConcurrency: 3 }); };
afterEach(() => { endResting(); vi.unstubAllGlobals(); threads = []; });

test.each([['mastered', true], ['not mastered', false]])('a song that is %s', async (_, mastered) => {
  const { project, store, mix } = await imported(mastered);
  expect([Math.round(project.exactMix!.delay * SR), project.mastering?.preset]).toEqual([LATE, mastered ? 'learned' : undefined]);
  const right = (await simply(project, store, mix))!;
  // The first time with the import's own render, the second time with a new one.
  for (const start of [() => {}, useThreads]) {
    start();
    const told: number[] = [];
    const { rest, file } = (await measureRest(project, store, mix, { onProgress: (f) => told.push(f) }))!;
    expect(rest).toEqual(right.rest);
    const [ours, theirs] = await Promise.all([file.arrayBuffer(), right.file.arrayBuffer()]);
    expect(ours.byteLength).toBe(theirs.byteLength);
    const [mine, good] = [readShares(ours)!, readShares(theirs)!];
    expect([mine.tracks, mine.block, mine.data.length]).toEqual([6, 2048, good.data.length]);
    expect(mine.data.reduce((most, v, i) => Math.max(most, Math.abs(v - good.data[i]!)), 0)).toBeLessThanOrEqual(1);
    // Everything but the shares: the sound, sample for sample, and what comes before it.
    const sound = (bytes: ArrayBuffer) => Buffer.from(bytes).subarray(-4 * (mix.length - LATE));
    expect(sound(ours).equals(sound(theirs))).toBe(true);
    expect(Buffer.from(ours).subarray(0, 60).equals(Buffer.from(theirs).subarray(0, 60))).toBe(true);
    expect(told.every((f, i) => f >= (told[i - 1] ?? 0)) && told.at(-1)! <= 1).toBe(true);
  }
  expect(threads).toHaveLength(2);
}, 60_000);

test('the import learns the same in threads, on the page, and when the threads fail', async () => {
  const { before, project } = await imported(true);
  expect(project.mastering!.learned!.table).toHaveLength(320);
  const { delay } = project.exactMix!;
  useThreads();
  const same = async () => { const p = await finishImport(before); expect([p.mastering!.learned, p.exactMix!.delay]).toEqual([project.mastering!.learned, delay]); };
  await same();
  expect(threads).toHaveLength(2);
  // The same two go on with what comes next.
  await same();
  expect(threads).toHaveLength(2);
  endResting();
  const complain = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('Worker', class extends Threads { constructor() { super(new URL('./nothing-here.ts', import.meta.url)); } });
  await same();
  expect(complain).toHaveBeenCalled();
  complain.mockRestore();
}, 60_000);

test('stops at once, also in its threads, and says when one of them fails', async () => {
  const { project, store, mix } = await imported(false);
  useThreads();
  const control = new AbortController();
  await expect(measureRest(project, store, mix, { signal: control.signal, onProgress: () => control.abort(new Error('Enough.')) })).rejects.toThrow('Enough.');
  endResting();
  vi.stubGlobal('Worker', class extends Threads { constructor() { super(new URL('./nothing-here.ts', import.meta.url)); } });
  await expect(measureRest(project, store, mix)).rejects.toThrow('in the background failed');
}, 60_000);

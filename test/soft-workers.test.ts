/** Renders in workers have to give what one pass of the browser gives. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { describeTrack } from '../src/engine/rest.ts';
import { type Effect, lane, type Project, type Track } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { apart, likeChromium } from './soft-kit.ts';
import { NodeWorker, started } from './workers.ts';

const SECONDS = 6;
const tone = (hz: number, seed: number) => noise(SECONDS * SR, seed).map((v, i) => (0.25 * Math.sin((2 * Math.PI * hz * i) / SR) + 0.05 * v) * (i % SR < 0.7 * SR ? 1 : 0));
const sounds = new Map([['a', audio(tone(220, 1), tone(221, 2))], ['b', audio(tone(330, 3))]]);
let ids = 0;
const fx = (type: string, params: Effect['params'] = {}): Effect => ({ id: `e${ids++}`, type, bypass: false, params });
const clip = (id: string, extra: Partial<Track>, region = {}) => audioTrack(id, [{ assetId: 'a', duration: SECONDS - 0.5, ...region }], extra);
const drive = fx('overdrive');
const made: Project = {
  ...song(
    clip('driven', { effects: [drive, fx('tremolo')], volume: 0.6, sends: [{ busId: 'room', level: 0.5 }], automation: { [lane.effect(drive.id, 'amount')]: [{ time: 0.5, value: 1 }, { time: 5.5, value: 8 }] } }),
    clip('tuned', {
      effects: [fx('leveler'), fx('studio-reverb')], pan: -0.4, sends: [{ busId: 'room', level: 0.3 }, { busId: 'echo', level: 1 }],
      autoPitch: { tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.7, mix: 1, bypass: false },
      automation: { volume: [{ time: 0, value: 0.2 }, { time: 5.5, value: 1 }], [lane.send('echo')]: [{ time: 0.5, value: 0 }, { time: 5.5, value: 0.8 }] },
    }, { assetId: 'b' }),
    clip('half wet', { effects: [fx('harmonizer')], automation: { fxMix: [{ time: 0, value: 0 }, { time: 2, value: 1 }], pan: [{ time: 0, value: -1 }, { time: 5.5, value: 1 }] } }, { start: 0.77, duration: 5, fadeIn: 1, fadeOut: 0.5 }),
    clip('faster', { effects: [fx('graphic-eq-7')] }, { duration: 4, playbackRate: 1.3, pitchShift: -2 }),
    midiTrack('keys', [{ pitch: 60, velocity: 0.8, start: 0.3, duration: 0.5 }, { pitch: 67, velocity: 0.6, start: 4.5, duration: 1.5 }], { duration: 7 }, { volume: 0.5, sends: [{ busId: 'echo', level: 0.4 }] }),
    clip('plain', { volume: 0.3, pan: 0.2, sends: [{ busId: 'room', level: 0.2 }] }),
    clip('muted', { muted: true, effects: [fx('overdrive')], sends: [{ busId: 'unused', level: 1 }] }),
  ),
  buses: [
    { id: 'unused', name: 'Unused', returnLevel: 1, effects: [fx('overdrive')] },
    { id: 'room', name: 'Room', returnLevel: 0.6, effects: [fx('quick-room')] },
    { id: 'echo', name: 'Echo', returnLevel: 0.5, effects: [fx('ping-pong-delay')] },
  ],
  mastering: { preset: 'balanced', intensity: 0.5, input: 1, low: 0, mid: 0, high: 0, bypass: false },
  masterVolume: 0.8,
};
const mixers = () => started.filter((w) => w.url.includes('/soft/'));
const render = async (p: Project, options: RenderOptions) => {
  const out = await renderProject(p, sounds, { tail: 0.5, ...options });
  return [0, 1].map((c) => out.getChannelData(c).slice());
};

let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  started.length = 0;
  vi.stubGlobal('Worker', NodeWorker);
  // Two workers for tracks, so that they take one after another.
  vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(3);
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function same(p: Project, options: RenderOptions = {}): Promise<void> {
  const ours = await render(p, { ...options, workers: true });
  expect(warned).not.toHaveBeenCalled();
  expect(mixers().length).toBeGreaterThan(1);
  expect(mixers().every((w) => w.ended)).toBe(true);
  const { level, off } = apart(ours, await likeChromium(() => render(p, { ...options, groups: 1 })));
  expect(level).toBeGreaterThan(-40);
  expect(off).toBeLessThan(-90);
}

test('effects on top of an original render, and what the rest of the finished mix makes of them', async () => {
  const added = (id: string, effects: Effect[], extra: Partial<Track> = {}) => clip(id, { effects, playback: 'exact', exact: { assetId: 'b', fx: [] }, ...extra });
  const inRender = fx('overdrive');
  const p: Project = {
    ...song(added('softer', [fx('gain', { gain: -40 })]), added('both', [inRender, fx('studio-reverb')], { exact: { assetId: 'a', fx: [inRender.id] }, volume: 0.5 }), clip('driven', { effects: [fx('overdrive')] })),
    assets: Object.fromEntries(['a', 'b'].map((id) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav' }])),
  };
  await same(p);
  const alone = { ...p, tracks: [p.tracks[1]!] };
  const [wet, dry] = [await render(alone, { workers: true }), await render({ ...alone, tracks: [{ ...alone.tracks[0]!, effects: [inRender] }] }, { groups: 1 })];
  expect(apart(wet, dry).off).toBeGreaterThan(-30);

  // The part of the rest that belongs to a track goes with it when an effect turns it down.
  const one = { ...p, tracks: [added('one', [])], mastering: null };
  const shares = { tracks: 1, block: 2048, data: new Uint8Array(Math.ceil((SECONDS * SR) / 2048) * 16 * 2).fill(255) };
  const rest = { assetId: 'rest', gain: 1, mastered: false, tracks: one.tracks.map((t) => describeTrack(t, one, SR)) };
  const store = { get: (id: string) => (id === 'rest' ? sounds.get('a') : sounds.get(id)), shares: (id: string) => (id === 'rest' ? shares : undefined) };
  const loudness = async (gain: number, options: RenderOptions) => {
    const track = added('one', [fx('gain', { gain })]);
    const out = await renderProject({ ...one, tracks: [track], exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1, rest } }, store, { end: 3, tail: 0, ...options });
    return 10 * Math.log10(out.getChannelData(0).slice().reduce((sum, v) => sum + v * v, 0) / out.length);
  };
  for (const options of [{ workers: true }, { groups: 1 }]) {
    const full = await loudness(0, options);
    expect(await loudness(-20, options) - full).toBeCloseTo(-20, 0);
  }
  expect(warned).not.toHaveBeenCalled();
}, 60_000);

test('buses, sends, automation, fades, speed, pitch, notes, tails and mastering, with progress that only rises', async () => {
  const told: number[] = [];
  await same(made, { onProgress: (f) => told.push(f) });
  const first = told.slice(0, told.indexOf(1) + 1);
  expect(first.length).toBeGreaterThan(8);
  expect(first).toEqual([...new Set(first)].toSorted((a, b) => a - b));
}, 60_000);

test('solo, from the middle of the song', () => same({ ...made, tracks: made.tracks.map((t) => ({ ...t, solo: ['driven', 'plain', 'muted'].includes(t.id) })) }, { start: 0.6345, end: 6.2 }));

test('one track without the master', () => same(made, { onlyTracks: ['tuned'], includeMaster: false }));

test('a bus that is turned down is left out, and the rest still knows the tracks that send to it', async () => {
  const off = { id: 'off', name: 'Off', returnLevel: 0, effects: [fx('studio-reverb'), fx('harmonizer')] };
  const p: Project = {
    ...song(clip('driven', { effects: [drive], volume: 0.5, sends: [{ busId: 'off', level: 1 }] }), clip('plain', { sends: [{ busId: 'off', level: 0.5 }] }, { assetId: 'b' })),
    buses: [off], mastering: null,
  };
  const BLOCK = 2048;
  const shares = { tracks: 2, block: BLOCK, data: new Uint8Array(Math.ceil((SECONDS * SR) / BLOCK) * 16 * 2 * 2).fill(127) };
  const rest = { assetId: 'rest', gain: 1, mastered: false, tracks: p.tracks.map((t) => describeTrack(t, p, SR)) };
  const withRest: Project = { ...p, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1, rest } };
  const store = { get: (id: string) => (id === 'rest' ? sounds.get('a') : sounds.get(id)), shares: (id: string) => (id === 'rest' ? shares : undefined) };
  const play = async (x: Project, options: RenderOptions) => {
    const out = await renderProject(x, store, { end: 3, tail: 0, ...options });
    return [0, 1].map((c) => out.getChannelData(c).slice());
  };
  const [ours, theirs] = [await play(withRest, { workers: true }), await play(withRest, { groups: 1 })];
  expect(warned).not.toHaveBeenCalled();
  expect(mixers().length).toBeGreaterThan(1);
  expect(apart(ours, theirs).off).toBeLessThan(-90);
  expect(apart(theirs, await play(p, { groups: 1 })).off).toBeGreaterThan(-30);
  const without = { ...p, buses: [], tracks: p.tracks.map((t) => ({ ...t, sends: [] })) };
  expect(apart(await play(p, { groups: 1 }), await play(without, { groups: 1 })).off).toBeLessThan(-150);
});

test('stopping ends all workers at once', async () => {
  const stop = new AbortController();
  await expect(render(made, { workers: true, signal: stop.signal, onProgress: () => stop.abort(new Error('Enough')) })).rejects.toThrow('Enough');
  expect(mixers().length).toBeGreaterThan(1);
  expect(mixers().every((w) => w.ended)).toBe(true);
  expect(warned).not.toHaveBeenCalled();
});

/** Counts what the browser renders itself. Contexts of one frame only look something up. */
function watchBrowser(onLookUp = () => {}): () => number {
  let renders = 0;
  vi.stubGlobal('OfflineAudioContext', class extends OfflineAudioContext {
    constructor(channels: number, length: number, rate: number) {
      super(channels, length, rate);
      if (length > 1) renders++; else onLookUp();
    }
  });
  return () => renders;
}
const later = () => new Promise((done) => { setTimeout(done, 500); });

test.each(['the signal alone', 'progress that throws from then on'])('stopping while the plain tracks are prepared opens no worker: %s', async (how) => {
  const stop = new AbortController();
  const told: number[] = [];
  const looked = vi.fn(() => stop.abort(new Error('Enough')));
  const renders = watchBrowser(looked);
  const onProgress = (f: number) => {
    told.push(f);
    if (how !== 'the signal alone') stop.signal.throwIfAborted();
  };
  await expect(render(made, { workers: true, signal: stop.signal, onProgress })).rejects.toThrow('Enough');
  await later();
  expect(looked).toHaveBeenCalledOnce();
  expect([mixers().length, told.length, renders()]).toEqual([0, 0, 0]);
  expect(warned).not.toHaveBeenCalled();
});

test('an error from onProgress stops the workers, and the browser does not start over', async () => {
  const renders = watchBrowser();
  const onProgress = vi.fn(() => { throw new Error('Enough'); });
  await expect(render(made, { workers: true, onProgress })).rejects.toThrow('Enough');
  await later();
  expect(onProgress).toHaveBeenCalledOnce();
  expect(mixers().length).toBeGreaterThan(1);
  expect(mixers().every((w) => w.ended)).toBe(true);
  expect(renders()).toBe(0);
  expect(warned).not.toHaveBeenCalled();
});

const short = { ...made, tracks: made.tracks.slice(0, 1) };

test('without enough memory for a worker, the browser renders alone from the start', async () => {
  const alone = await render(short, { groups: 1, end: 1 });
  vi.stubGlobal('navigator', { hardwareConcurrency: 3, maxTouchPoints: 0, deviceMemory: 0.25 });
  expect(apart(await render(short, { workers: true, end: 1 }), alone).off).toBeLessThan(-150);
  expect(mixers()).toEqual([]);
  expect(warned).not.toHaveBeenCalled();
});

test('renders wait for each other, and one that waits can be stopped', async () => {
  const alive: number[] = [];
  vi.stubGlobal('Worker', class extends NodeWorker {
    constructor(url: URL) {
      super(url);
      alive.push(mixers().filter((w) => !w.ended).length);
    }
  });
  const stop = new AbortController();
  const over: string[] = [];
  const run = (name: string, signal?: AbortSignal) => render(short, { workers: true, end: 1, signal }).finally(() => over.push(name));
  const all = Promise.allSettled([run('first'), run('stopped', stop.signal), run('last')]);
  setTimeout(() => stop.abort(new Error('Enough')), 20);
  const [first, stopped, last] = await all;
  expect(over).toEqual(['stopped', 'first', 'last']);
  expect(stopped).toMatchObject({ status: 'rejected', reason: { message: 'Enough' } });
  expect(last).toEqual(first);
  // One for the track and one for the last pass, twice.
  expect(alive).toEqual([1, 2, 1, 2]);
  expect(warned).not.toHaveBeenCalled();
});

test.each(['says nothing', 'sends what cannot be read'])('when a worker %s, the browser renders alone', async (what) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    vi.stubGlobal('Worker', class extends NodeWorker {
      override postMessage(): void {
        if (what === 'says nothing') vi.advanceTimersByTime(60_000);
        else this.onmessageerror?.();
      }
    });
    const out = await render(short, { workers: true, end: 1 });
    expect(warned).toHaveBeenCalledOnce();
    expect(mixers().every((w) => w.ended)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(apart(out, await render(short, { groups: 1, end: 1 })).off).toBeLessThan(-150);
  } finally { vi.useRealTimers(); }
});

test('when a worker fails, the browser renders alone', async () => {
  vi.stubGlobal('Worker', class extends NodeWorker {
    constructor(url: URL) { super(new URL('./missing.ts', url)); }
  });
  const told: number[] = [];
  const out = await render(short, { workers: true, end: 1, onProgress: (f) => told.push(f) });
  expect(warned).toHaveBeenCalledOnce();
  expect(told.at(-1)).toBe(1);
  expect(apart(out, await render(short, { groups: 1, end: 1 })).off).toBeLessThan(-150);
});

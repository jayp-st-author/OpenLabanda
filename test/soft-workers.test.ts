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

test('when a worker fails, the browser renders alone', async () => {
  const short = { ...made, tracks: made.tracks.slice(0, 1) };
  vi.stubGlobal('Worker', class extends NodeWorker {
    constructor(url: URL) { super(new URL('./missing.ts', url)); }
  });
  const told: number[] = [];
  const out = await render(short, { workers: true, end: 1, onProgress: (f) => told.push(f) });
  expect(warned).toHaveBeenCalledOnce();
  expect(told.at(-1)).toBe(1);
  expect(apart(out, await render(short, { groups: 1, end: 1 })).off).toBeLessThan(-150);
});

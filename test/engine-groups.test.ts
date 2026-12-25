/** Long exports render heavy tracks in groups side by side. That has to give what one pass over the whole song gives. */
import { describe, expect, test, vi } from 'vitest';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { type Effect, lane, type Project, type Track } from '../src/model/types.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const SECONDS = 3;
const tone = (hz: number, seed: number) => {
  const hiss = noise(SECONDS * SR, seed);
  return hiss.map((v, i) => (0.25 * Math.sin((2 * Math.PI * hz * i) / SR) + 0.05 * v) * (i % SR < 0.7 * SR ? 1 : 0));
};
const sounds = new Map([['a', audio(tone(220, 1), tone(221, 2))], ['b', audio(tone(330, 3))]]);

let ids = 0;
const fx = (type: string, params: Effect['params'] = {}): Effect => ({ id: `e${ids++}`, type, bypass: false, params });
const clip = (id: string, extra: Partial<Track>, region = {}) => audioTrack(id, [{ assetId: 'a', duration: SECONDS - 0.5, ...region }], extra);

const drive = fx('overdrive');
const made: Project = {
  ...song(
    clip('driven', { effects: [drive, fx('tremolo')], volume: 0.6, sends: [{ busId: 'room', level: 0.5 }], automation: { [lane.effect(drive.id, 'amount')]: [{ time: 0.5, value: 1 }, { time: 2, value: 8 }] } }),
    clip('tuned', {
      effects: [fx('compressor'), fx('studio-reverb')], pan: -0.4, sends: [{ busId: 'room', level: 0.3 }, { busId: 'echo', level: 1 }],
      autoPitch: { tonic: 0, scale: [0, 2, 4, 5, 7, 9, 11], strength: 0.7, mix: 1, bypass: false },
      automation: { volume: [{ time: 0, value: 0.2 }, { time: 2, value: 1 }], [lane.send('echo')]: [{ time: 0.5, value: 0 }, { time: 1.5, value: 0.8 }] },
    }, { assetId: 'b' }),
    clip('half wet', { effects: [fx('leveler')], automation: { fxMix: [{ time: 0, value: 0 }, { time: 2, value: 1 }], pan: [{ time: 0, value: -1 }, { time: 2, value: 1 }] } }, { start: 0.77, duration: 2 }),
    midiTrack('keys', [{ pitch: 60, velocity: 0.8, start: 0.3, duration: 0.5 }, { pitch: 67, velocity: 0.6, start: 1, duration: 1.5 }], { duration: 3 }, { volume: 0.5, sends: [{ busId: 'echo', level: 0.4 }] }),
    clip('plain', { volume: 0.3, sends: [{ busId: 'room', level: 0.2 }] }),
    clip('muted', { muted: true, effects: [fx('overdrive')] }),
  ),
  buses: [
    { id: 'room', name: 'Room', returnLevel: 0.6, effects: [fx('quick-room')] },
    { id: 'echo', name: 'Echo', returnLevel: 0.5, effects: [fx('compressor'), fx('ping-pong-delay')] },
  ],
  masterVolume: 0.8,
};
const copy = (b: AudioBuffer) => [0, 1].map((c) => {
  const data = new Float32Array(b.length);
  b.copyFromChannel(data, c);
  return data;
});
const render = async (p: Project, groups: number, options: RenderOptions = {}) => copy(await renderProject(p, sounds, { tail: 0.5, ...options, groups }));

/** What differs between groups and one pass, in dB below the song. */
async function difference(p: Project, options: RenderOptions = {}): Promise<number> {
  const contexts = vi.spyOn(globalThis, 'OfflineAudioContext');
  const parts = await render(p, 3, options);
  // Two or three groups and the last pass. Fewer would be one pass compared with itself.
  expect(contexts.mock.calls.length).toBeGreaterThanOrEqual(3);
  contexts.mockRestore();
  const whole = await render(p, 1, options);
  let [off, all] = [0, 0];
  whole.forEach((side, c) => {
    expect(parts[c]!.length).toBe(side.length);
    side.forEach((v, i) => {
      off += (parts[c]![i]! - v) ** 2;
      all += v * v;
    });
  });
  expect(all / whole[0]!.length).toBeGreaterThan(1e-4);
  return 10 * Math.log10(off / all + 1e-30);
}

describe('groups sound like one pass', () => {
  test('buses, sends, automation, delaying effects, tails, a muted track and mastering', async () => {
    const mastering: Project['mastering'] = { preset: 'balanced', intensity: 0.5, input: 1, low: 0, mid: 0, high: 0, bypass: false };
    expect(await difference({ ...made, mastering })).toBeLessThan(-110);
  });

  test('solo, from the middle of the song', async () => {
    const soloed = { ...made, tracks: made.tracks.map((t) => ({ ...t, solo: t.id === 'driven' || t.id === 'tuned' || t.id === 'muted' })) };
    expect(await difference(soloed, { start: 0.6345, end: 2 })).toBeLessThan(-110);
  });

  test('only some tracks, without the master', async () => {
    expect(await difference(made, { onlyTracks: ['driven', 'keys', 'plain'], includeMaster: false })).toBeLessThan(-110);
  });
});

const long = { ...made, tracks: made.tracks.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, duration: 16, loopLength: 3 })) })) };

test('progress moves steadily from 0 to 1 and never goes back', async () => {
  const told: number[] = [];
  await render(long, 3, { onProgress: (f) => told.push(f) });
  expect(told.length).toBeGreaterThan(4);
  expect(told).toEqual([...new Set(told)].toSorted((a, b) => a - b));
  expect(told.at(-1)).toBe(1);
  told.slice(1).forEach((f, i) => expect(f - told[i]!).toBeLessThan(0.35));
});

test('stopping in the middle ends at once, and nothing goes on', async () => {
  const stop = new AbortController();
  const told: number[] = [];
  const work = renderProject(long, sounds, { groups: 3, signal: stop.signal, onProgress: (f) => { told.push(f); stop.abort(new Error('Enough')); } });
  await expect(work).rejects.toThrow('Enough');
  const { length } = told;
  await new Promise((done) => { setTimeout(done, 300); });
  expect(told.length).toBe(length);
  expect(told.at(-1)).toBeLessThan(0.8);
  await expect(renderProject(long, sounds, { groups: 3, signal: stop.signal })).rejects.toThrow('Enough');
});

describe.each([1, 3])('stopping a render in %i group(s) takes everything apart', (groups) => {
  test.each(['while it is built', 'while it plays'])('%s', async (when) => {
    const deps = standIns();
    const { buildChain } = deps;
    const stop = new AbortController();
    const enough = () => stop.abort(new Error('Enough'));
    let [made, open] = [0, 0];
    deps.buildChain = (...args) => {
      made++;
      open++;
      if (when === 'while it is built') enough();
      return { ...buildChain(...args), dispose() { open--; } };
    };
    const work = renderProject(long, sounds, { groups, deps, signal: stop.signal, onProgress: enough });
    await expect(work).rejects.toThrow('Enough');
    await new Promise((done) => { setTimeout(done, 300); });
    expect(made).toBeGreaterThan(0);
    expect(open).toBe(0);
  });
});

test.each([1, 3])('an error from onProgress stops a render in %i group(s) and is its error', async (groups) => {
  const onProgress = vi.fn(() => { throw new Error('Broken'); });
  await expect(renderProject(long, sounds, { groups, onProgress })).rejects.toThrow('Broken');
  await new Promise((done) => { setTimeout(done, 300); });
  expect(onProgress).toHaveBeenCalledOnce();
});

test('light songs and single tracks stay with one pass', async () => {
  const contexts = vi.spyOn(globalThis, 'OfflineAudioContext');
  await renderProject(song(made.tracks[0]!), sounds, { groups: 8 });
  await renderProject(made, sounds, { end: 1 });
  expect(contexts.mock.calls.length).toBe(2);
  contexts.mockRestore();
});

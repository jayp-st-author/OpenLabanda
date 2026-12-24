/** Exports of songs with a finished mix or mastering. */
import { describe, expect, test } from 'vitest';
import { renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { newMastering, soundSignature } from '../src/model/ops.ts';
import type { ExactMix, Project } from '../src/model/types.ts';
import { audio, audioTrack, noise, song, SR, standIns } from './engine-kit.ts';

const DELAY = 44;
const [left, right] = [noise(2 * SR, 1), noise(2 * SR, 2)];
const clip = noise(SR, 3);
const sounds = new Map([['mix', audio(left, right)], ['clip', audio(clip)]]);

async function render(p: Project, options: RenderOptions = {}, from = sounds): Promise<[Float32Array, Float32Array]> {
  const out = await renderProject(p, from, { deps: standIns(), ...options });
  return [0, 1].map((c) => {
    const data = new Float32Array(out.length);
    out.copyFromChannel(data, c);
    return data;
  }) as [Float32Array, Float32Array];
}
function imported(p: Project, mix: Partial<ExactMix> = {}): Project {
  return { ...p, exactMix: { assetId: 'mix', delay: DELAY / SR, masterVolume: p.masterVolume, signature: soundSignature(p), ...mix } };
}
const scaled = (d: Float32Array, gain: number, length = d.length) => new Float32Array(length).map((_, i) => (d[i] ?? 0) * gain);
/** Largest difference; infinite when the lengths differ. */
const error = (a: Float32Array, b: Float32Array) => (a.length === b.length ? a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0) : Infinity);

describe('finished mix', () => {
  const effects = [{ id: 'g', type: 'gain', bypass: false, params: { gain: 0.5 } }];
  const tracks = [audioTrack('t', [{ assetId: 'clip' }]), audioTrack('u', [{ assetId: 'clip' }], { effects })];
  const p = imported({ ...song(...tracks), masterVolume: 0.7, mastering: newMastering('loud') });

  test('an unchanged song exports as the file itself, sample for sample', async () => {
    const [l, r] = await render(p);
    expect(l).toEqual(left);
    expect(r).toEqual(right);
    expect((await render(p, { start: 0 }))[0]).toEqual(left.subarray(DELAY));
    const [part] = await render(p, { start: 0.5, end: 1.25 });
    expect(part).toEqual(left.subarray(SR / 2 + DELAY, 1.25 * SR + DELAY));
    // The sounds of the tracks aren't needed for it.
    const [alone] = await render(p, {}, new Map([['mix', sounds.get('mix')!]]));
    expect(alone).toEqual(left);
  });

  test('a longer track never pads the finished mix unless the export asks for a longer range', async () => {
    const longer = imported(song(audioTrack('t', [{ assetId: 'clip', start: 2 }])), { delay: 0 });
    expect((await render(longer))[0]).toEqual(left);
    expect((await render(longer, { end: 3 }))[0]).toEqual(scaled(left, 1, 3 * SR));
  });

  test('a whole mix with packed silence is copied independently, including both sides of a mono file', async () => {
    const data = Float32Array.of(0.2, 0.3, 0.4);
    const source = {
      get: () => undefined,
      clip: () => ({ channels: [data], sampleRate: SR, length: 8, segments: [{ at: 1, from: 0, frames: 2 }, { at: 6, from: 2, frames: 1 }] }),
    };
    const progress: number[] = [];
    const out = await renderProject(p, source, { onProgress: (value) => progress.push(value) });
    expect(progress.at(-1)).toBe(1);
    for (const c of [0, 1]) expect(out.getChannelData(c)).toEqual(Float32Array.of(0, 0.2, 0.3, 0, 0, 0, 0.4, 0));
    out.getChannelData(0).fill(0);
    expect(data).toEqual(Float32Array.of(0.2, 0.3, 0.4));
    await expect(renderProject(p, source, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('the master volume only scales it', async () => {
    const [l] = await render({ ...p, masterVolume: 0.35 });
    expect(error(l, scaled(left, 0.5))).toBeLessThan(1e-7);
  });

  test('the tracks play after an edit, and whenever the mix can\'t stand in for them', async () => {
    const dry = { ...p, mastering: null };
    const q = imported(dry);
    const muted = { ...q, tracks: [tracks[0]!, { ...tracks[1]!, muted: true }] };
    expect(error((await render(muted, { end: 1, tail: 0 }))[0], scaled(clip, 0.7))).toBeLessThan(1e-6);
    const both = scaled(clip, 1.05);
    const cases: [Project, RenderOptions, typeof sounds][] = [
      [imported(dry, { masterVolume: 0 }), {}, sounds],
      [q, {}, new Map([['clip', sounds.get('clip')!]])],
    ];
    for (const [song, options, from] of cases) expect(error((await render(song, { end: 1, tail: 0, ...options }, from))[0], both)).toBeLessThan(1e-6);
    // Nor when asking for the tracks themselves: no mastering, no master volume.
    expect(error((await render(p, { end: 1, tail: 0, includeMaster: false }))[0], scaled(clip, 1.5))).toBeLessThan(1e-6);
    expect(error((await render(q, { end: 1, tail: 0, onlyTracks: ['u'] }))[0], scaled(clip, 0.35))).toBeLessThan(1e-6);
  });
});

describe('mastering', () => {
  const p = { ...song(audioTrack('t', [{ assetId: 'clip' }])), masterVolume: 0.5 };

  test('its delay is cut off, also when nothing else delays the song', async () => {
    const [l] = await render({ ...p, mastering: { ...newMastering('loud'), bypass: true } });
    expect(l).toEqual(scaled(clip, 0.5));
  });

  test('it comes before the master volume', async () => {
    const mastering = { ...newMastering('loud', 1), input: 16 };
    const [l] = await render({ ...p, mastering });
    const peak = l.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.4);
    expect(peak).toBeLessThanOrEqual(0.4901);
  });
});

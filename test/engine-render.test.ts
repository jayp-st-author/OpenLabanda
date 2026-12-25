import { describe, expect, test, vi } from 'vitest';
import type { AudioRegion, Project, Track } from '../src/model/types.ts';
import { lane } from '../src/model/types.ts';
import { automationAt, sliceRegion, soundSignature, straightPoints } from '../src/model/ops.ts';
import { projectEnd, renderProject, type RenderOptions } from '../src/engine/offline.ts';
import { buildChain } from '../src/effects/chain.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const left = noise(2 * SR, 1);
const right = noise(2 * SR, 2);
const ones = new Float32Array(20 * SR).fill(1);
const sounds = new Map([['a', audio(left, right)], ['mono', audio(left)], ['one', audio(ones)]]);

/** Under Node, `getChannelData` shows memory that goes away with its buffer. */
function copyOf(b: AudioBuffer) {
  return [0, 1].map((c) => {
    const data = new Float32Array(b.length);
    b.copyFromChannel(data, c);
    return data;
  }) as [Float32Array, Float32Array];
}

async function render(p: Project, options: RenderOptions = {}) {
  const out = await renderProject(p, sounds, { deps: standIns(), ...options });
  return copyOf(out);
}

/** Largest difference from what `want` says each sample should be. */
function error(got: Float32Array, want: (i: number) => number, from = 0, to = got.length): number {
  let worst = 0;
  for (let i = from; i < to; i++) worst = Math.max(worst, Math.abs(got[i]! - Math.fround(want(i))));
  return worst;
}
const at = (data: Float32Array, i: number) => data[i] ?? 0;
const one = (extra: Partial<Track> = {}) => audioTrack('t', [{ assetId: 'one', duration: 2 }], extra);

describe('unchanged audio', () => {
  // Chromium repeats the block before the end of a buffer. Node doesn't, so this looks at the buffers.
  test('every piece of sound ends with two silent blocks of its own', async () => {
    const ends: { over: number; loudest: number; before: number }[] = [];
    const original = AudioBufferSourceNode.prototype.start;
    const start = vi.spyOn(AudioBufferSourceNode.prototype, 'start').mockImplementation(function (this: AudioBufferSourceNode, ...args) {
      const b = this.buffer!;
      const end = { over: b.length % 128, loudest: 0, before: 0 };
      for (let c = 0; c < b.numberOfChannels; c++) {
        const last = new Float32Array(257);
        b.copyFromChannel(last, c, b.length - 257);
        end.before = last[0]!;
        for (const v of last.subarray(1)) end.loudest = Math.max(end.loudest, Math.abs(v));
      }
      ends.push(end);
      original.apply(this, args);
    });
    const exact = audioTrack('e', [], { playback: 'exact', exact: { assetId: 'one' } });
    await render(song(exact, audioTrack('t', [{ assetId: 'one', duration: 20 }])), { allAtOnce: true });
    const tracks = ends.splice(0);
    const p = song(audioTrack('t', []));
    const untouched = { ...p, exactMix: { assetId: 'one', delay: 0, masterVolume: 1, signature: soundSignature(p) } };
    // A range of the finished mix is played like everything else. The whole of it is copied, without any pieces.
    await render(untouched, { start: 0, end: 20 });
    const range = ends.splice(0);
    const [whole] = await render(untouched);
    start.mockRestore();
    expect(ends).toEqual([]);
    expect(whole).toEqual(ones);
    expect(tracks.length).toBeGreaterThanOrEqual(2);
    expect(range.length).toBeGreaterThanOrEqual(4);
    ends.push(...tracks, ...range);
    for (const end of ends) expect(end).toMatchObject({ over: 0, loudest: 0 });
    // The silence is extra: pieces that go on in the next one have sound right up to it.
    expect(ends.filter((end) => end.before === 1).length).toBeGreaterThanOrEqual(3);
  });

  test('a clip comes out bit for bit, wherever it starts', async () => {
    for (const start of [0, 0.7, 1.23456, 2.0001]) {
      const [l, r] = await render(song(audioTrack('t', [{ start, duration: 2 }])));
      const s = Math.round(start * SR);
      expect(error(l, (i) => at(left, i - s))).toBe(0);
      expect(error(r, (i) => at(right, i - s))).toBe(0);
    }
  });

  test('an exact track comes out bit for bit, also from the middle and next to a delayed one', async () => {
    const t = audioTrack('t', [], { playback: 'exact', exact: { assetId: 'a' } });
    const s = Math.round(0.777 * SR);
    const [l] = await render(song(t), { start: 0.777, end: 2 });
    expect(error(l, (i) => at(left, i + s))).toBe(0);
    const late = audioTrack('late', [], { effects: [{ id: 'e', type: 'late', bypass: false, params: { frames: 1000 } }] });
    const [, r] = await render(song(t, late), { end: 2 });
    expect(error(r, (i) => at(right, i))).toBe(0);
  });

  test('a mono file sounds the same on both sides at full level', async () => {
    const [l, r] = await render(song(audioTrack('t', [{ assetId: 'mono', duration: 2 }])));
    expect(error(l, (i) => left[i]!)).toBe(0);
    expect(error(r, (i) => left[i]!)).toBe(0);
  });

  test('splitting a clip anywhere leaves every sample alone', async () => {
    for (const change of [{}, { playbackRate: 1.31, preservePitch: false }]) {
      const whole = audioTrack('t', [{ start: 0.1234567, duration: 1.4, offset: 0.05, ...change }]);
      const r = whole.regions[0]!;
      const pieces = [[0, 0.41], [0.41, 0.98765], [0.98765, 9]].flatMap(([a, b]) => sliceRegion(r, a!, b!));
      const [x] = await render(song(whole));
      const [y] = await render(song({ ...whole, regions: pieces }));
      expect(error(x, (i) => y[i]!)).toBeLessThan(change.playbackRate ? 1e-6 : 1e-12);
    }
  });
});

describe('clip maths', () => {
  const clip = (extra: Partial<AudioRegion>) => render(song(audioTrack('t', [{ assetId: 'mono', ...extra }])));

  test('offset, also a negative one', async () => {
    const [a] = await clip({ offset: 0.5, duration: 1 });
    expect(error(a, (i) => left[i + SR / 2]!)).toBe(0);
    const [b] = await clip({ offset: -0.25, duration: 1 });
    expect(error(b, (i) => at(left, i - SR / 4))).toBe(0);
  });

  test('loops restart from the offset', async () => {
    const [x] = await clip({ start: 0.1, offset: 0.2, loopLength: 0.3, duration: 1 });
    const [s, o, n] = [4410, 8820, 13230];
    expect(error(x, (i) => (i < s ? 0 : left[o + ((i - s) % n)]!))).toBe(0);
  });

  test('straight fades and gain', async () => {
    const [x] = await render(song(audioTrack('t', [{ assetId: 'one', duration: 2, gain: 0.5, fadeIn: 0.5, fadeOut: 1 }])));
    expect(error(x, (i) => 0.5 * Math.min(1, i / SR / 0.5, 2 - i / SR))).toBeLessThan(1e-6);
  });

  test('speed that moves the pitch, combined with looping', async () => {
    const [x] = await clip({ playbackRate: 2, preservePitch: false, loopLength: 0.25, duration: 1 });
    expect(error(x, (i) => left[2 * (i % 11025)]!)).toBeLessThan(1e-6);
    // Between samples: a slow sine stays a sine.
    const sine = audio(new Float32Array(2 * SR).map((_, i) => Math.sin(i / 40)));
    const p = song(audioTrack('t', [{ assetId: 's', playbackRate: 0.73, preservePitch: false }]));
    const out = await renderProject(p, new Map([['s', sine]]), { deps: standIns() });
    expect(error(copyOf(out)[0], (i) => Math.sin((i * 0.73) / 40), 10)).toBeLessThan(1e-5);
  });

  test('reversed audio plays from its end', async () => {
    const [x] = await clip({ reversed: true, duration: 1, offset: 0.1 });
    expect(error(x, (i) => left[2 * SR - 1 - 4410 - i]!)).toBe(0);
  });

  test('muted clips are silent and stretched ones use their own copy', async () => {
    const [x] = await render(song(audioTrack('t', [{ muted: true, duration: 2 }, { playbackRate: 1.5, preservePitch: true }])), { end: 2 });
    expect([x[100], x[SR - 100], x[SR + 100]]).toEqual([1.5, 1.5, 0]);
  });
});

describe('mixer', () => {
  test('volume, pan and master', async () => {
    const [l, r] = await render({ ...song(one({ volume: 0.5, pan: 1 })), masterVolume: 0.5 });
    expect([l[SR], r[SR]]).toEqual([expect.closeTo(0, 5), expect.closeTo(0.25 * Math.SQRT2, 5)]);
    const [x] = await render({ ...song(one()), masterVolume: 0.5 }, { includeMaster: false });
    expect(x[SR]).toBe(1);
  });

  test('pan turns each side up or down and never mixes them', async () => {
    for (const pan of [0.4, -0.55]) {
      const [l, r] = await render(song(audioTrack('t', [{ duration: 2 }], { pan })));
      const angle = ((pan + 1) * Math.PI) / 4;
      const [x, y] = [Math.cos(angle) * Math.SQRT2, Math.sin(angle) * Math.SQRT2];
      expect(error(l, (i) => left[i]! * x)).toBeLessThan(1e-6);
      expect(error(r, (i) => right[i]! * y)).toBeLessThan(1e-6);
    }
    const [l, r] = await render(song(audioTrack('t', [{ assetId: 'mono', duration: 2 }], { pan: 0.4 })));
    expect(r[SR]! / l[SR]!).toBeCloseTo(Math.tan(0.35 * Math.PI), 4);
  });

  test('mute, solo and both', async () => {
    const level = async (a: Partial<Track>, b: Partial<Track>) => (
      (await render(song({ ...one(a), id: 'a' }, { ...one({ volume: 0.25, ...b }), id: 'b' })))[0][SR]
    );
    expect(await level({}, {})).toBe(1.25);
    expect(await level({ muted: true }, {})).toBe(0.25);
    expect(await level({}, { solo: true })).toBe(0.25);
    expect(await level({ solo: true, muted: true }, {})).toBe(0);
  });

  test('sends follow the fader and buses line up with the direct sound', async () => {
    const bus = { id: 'b', name: 'Echo', returnLevel: 0.5, effects: [{ id: 'l', type: 'late', bypass: false, params: { frames: 300 } }] };
    const p = { ...song(one({ volume: 0, sends: [{ busId: 'b', level: 0.5 }] })), buses: [bus] };
    expect((await render(p))[0][SR]).toBe(0);
    // Direct sound and return start on the same sample.
    const [x] = await render({ ...p, tracks: [{ ...p.tracks[0]!, volume: 1 }] });
    expect([x[2], x[SR]]).toEqual([expect.closeTo(1.25, 4), expect.closeTo(1.25, 4)]);
    // A track that is muted or not soloed is silent everywhere.
    expect((await render({ ...p, tracks: [{ ...p.tracks[0]!, muted: true }] }))[0][SR]).toBe(0);
    expect((await render({ ...p, tracks: [...p.tracks, audioTrack('s', [], { solo: true })] }))[0][SR]).toBe(0);
  });

  test('tracks with delaying effects stay in time with the others', async () => {
    const effects = [{ id: 'l', type: 'late', bypass: false, params: { frames: 700 } }];
    const p = song(audioTrack('dry', [{ assetId: 'mono', duration: 2 }]), audioTrack('wet', [{ assetId: 'mono', duration: 2 }], { effects }));
    const [x] = await render(p);
    expect(error(x, (i) => 2 * at(left, i))).toBeLessThan(1e-4);
  });

  test('missing audio is an error with the name of the track, unless it is muted', async () => {
    const t = audioTrack('Vocals', [{ assetId: 'nope' }]);
    await expect(render(song(t))).rejects.toThrow('"Vocals"');
    await expect(render(song({ ...t, muted: true }))).resolves.toBeTruthy();
  });
});

describe('automation', () => {
  const points = [{ time: 0.5, value: 0.2 }, { time: 1.5, value: 1 }, { time: 1.5, value: 0.4 }, { time: 1.8, value: 0.4 }];

  test.each([0, 0.9])('volume follows the points, starting at %s s', async (start) => {
    const [x] = await render(song(one({ volume: 0.9, automation: { volume: points } })), { start, end: 2 });
    for (const t of [0, 0.3, 0.6, 1, 1.4999, 1.51, 1.9]) {
      if (t >= start) expect(x[Math.round((t - start) * SR)]).toBeCloseTo(automationAt(straightPoints('volume', points), t)!, 4);
    }
  });

  test('sends, pan and wet/dry follow theirs, across the pieces a long song is rendered in', async () => {
    const ramp = [{ time: 0, value: 0 }, { time: 16, value: 1 }];
    const bus = { id: 'b', name: 'B', returnLevel: 1, effects: [] };
    const long = { assetId: 'one', duration: 16 };
    const send = { ...song(audioTrack('t', [long], { volume: 0.5, sends: [{ busId: 'b', level: 1 }], automation: { [lane.send('b')]: ramp } })), buses: [bus] };
    const wet = song(audioTrack('t', [long], { effects: [{ id: 'g', type: 'gain', bypass: false, params: { gain: 0 } }], automation: { fxMix: ramp } }));
    const pan = song(audioTrack('t', [long], { automation: { pan: ramp } }));
    const [[s], [w], [p]] = await Promise.all([render(send), render(wet), render(pan)]);
    for (const t of [1, 4.99, 5.01, 9.5, 12, 15.9]) {
      const i = Math.round(t * SR);
      // After the fader, and as evenly on its own fader as a volume.
      expect(s[i]).toBeCloseTo(0.5 + 0.5 * (t / 16) ** 2, 4);
      expect(w[i]).toBeCloseTo(1 - t / 16, 4);
      expect(p[i]).toBeCloseTo(Math.SQRT2 * Math.cos((t / 16 + 1) * (Math.PI / 4)), 3);
    }
  });

  test('effect settings step at least every 10 ms', async () => {
    const key = lane.effect('g', 'gain');
    const effects = [{ id: 'g', type: 'gain', bypass: false, params: { gain: 0.5 } }];
    const [x] = await render(song(one({ effects, automation: { [key]: [{ time: 0, value: 0 }, { time: 2, value: 1 }] } })), { start: 0.5, end: 2 });
    expect(error(x, (i) => (i / SR + 0.5) / 2, 1, SR)).toBeLessThan(0.0052);
  });

  test('two settings of one effect move together', async () => {
    const effects = [{ id: 'q', type: 'three-band-eq', bypass: false, params: {} }];
    const automation = {
      [lane.effect('q', 'lowGain')]: [{ time: 0, value: 0 }, { time: 0.5, value: 0 }, { time: 0.5, value: 18 }],
      [lane.effect('q', 'lowFreq')]: [{ time: 0, value: 200 }, { time: 2, value: 400 }],
    };
    const [x] = await render(song(one({ effects, automation })), { end: 2, deps: { ...standIns(), buildChain } });
    expect(error(x, () => 1, Math.round(0.05 * SR), Math.round(0.49 * SR))).toBeLessThan(0.01);
    expect(x[Math.round(1.5 * SR)]).toBeCloseTo(10 ** (18 / 20), 1);
  });
});

test('beat-synced effects on tracks and buses move the same wherever playback starts', async () => {
  const pan = { id: 'p', type: 'auto-pan', bypass: false, params: { rateUnitSelection: 'rateBeats', rateBeats: 'halfNoteDotted', spread: 1 } };
  const vibrato = { id: 'v', type: 'vibrato', bypass: false, params: {} };
  const p = {
    ...song(one({ effects: [vibrato, pan] }), { ...one({ volume: 0, sends: [{ busId: 'b', level: 0.5 }] }), id: 'u' }),
    buses: [{ id: 'b', name: 'B', returnLevel: 1, effects: [pan] }],
  };
  const deps = { ...standIns(), buildChain };
  const [[whole], [part]] = await Promise.all([render(p, { end: 2, deps }), render(p, { start: 0.7, end: 2, deps })]);
  const skip = Math.round(0.7 * SR);
  const settled = Math.round(0.2 * SR);
  const same = whole.subarray(skip);
  expect(Math.max(...[0.3, 0.6, 0.9, 1.2].map((t) => Math.abs(same[Math.round(t * SR)]! - same[settled]!)))).toBeGreaterThan(0.2);
  expect(error(part, (i) => same[i]!, settled, Math.round(1.25 * SR))).toBeLessThan(0.002);
});

describe('notes', () => {
  const n = (start: number, duration: number, pitch = 60, velocity = 0.5) => ({ start, duration, pitch, velocity });

  /** A render from the middle begins a little earlier, on the grid of blocks that the song has from its start. */
  const leadOf = (start: number) => (Math.round(start * SR) % 1024) / SR;

  test('repeat, get cut at the end, and are picked up in the middle', async () => {
    const t = midiTrack('k', [n(0, 0.5), n(0.75, 1)], { start: 1, duration: 2.5, loopLength: 1 });
    const deps = standIns();
    await renderProject(song(t), sounds, { deps, tail: 0 });
    expect(deps.played.map((p) => [p.at, p.duration])).toEqual([[1, 0.5], [1.75, 0.25], [2, 0.5], [2.75, 0.25], [3, 0.5]]);
    const middle = standIns();
    await renderProject(song(t), sounds, { deps: middle, start: 1.2, end: 2.1 });
    const close = (v: number) => expect.closeTo(v, 4);
    const lead = leadOf(1.2);
    expect(middle.played.map((p) => [p.at, p.duration])).toEqual([[close(lead), close(0.3)], [close(lead + 0.55), 0.25], [close(lead + 0.8), close(0.1)]]);
  });

  test('drum hits are never started late, and clip gain shapes the playing', async () => {
    const deps = standIns();
    const t = midiTrack('d', [n(0, 0.5), n(1, 0.5)], { gain: 0.5 }, { kind: 'drums' });
    await renderProject(song(t), sounds, { deps, start: 0.2, end: 2 });
    expect(deps.played).toEqual([{ pitch: 60, velocity: 0.25, at: expect.closeTo(leadOf(0.2) + 0.8, 4), duration: 0.5 }]);
  });

  test('every note of a long song plays once', async () => {
    const deps = standIns();
    const notes = Array.from({ length: 1000 }, (_, i) => n(i * 0.02, 0.02, 60 + (i % 12)));
    await renderProject(song(midiTrack('k', notes, { duration: 20 })), sounds, { deps });
    expect(deps.played.length).toBe(1000);
  });
});

test('rendering in pieces and all at once gives the same samples', async () => {
  const p = song(audioTrack('t', [{ start: 0.3, duration: 13, loopLength: 1.7, fadeOut: 3 }], { automation: { volume: [{ time: 1, value: 1 }, { time: 12, value: 0.1 }] } }));
  const [[a], [b]] = await Promise.all([render(p), render(p, { allAtOnce: true })]);
  expect(error(a, (i) => b[i]!)).toBe(0);
});

test('the song ends with its last clip or original render', () => {
  const p = song(audioTrack('a', [{ start: 3, duration: 2 }, { start: 9, muted: true }]), audioTrack('b', [], { playback: 'exact', exact: { assetId: 'r' } }));
  expect(projectEnd(p)).toBe(5);
  expect(projectEnd({ ...p, assets: { r: { id: 'r', name: 'r', kind: 'audio', ext: 'wav', duration: 7 } } })).toBe(7);
});

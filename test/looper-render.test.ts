/** What the Looper plays, and the clips it makes of it, both rendered for real: they are the same sound at the same samples. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeDb, openFake } from './fake-db.ts';
import { db, jump, peak, RATE, render, rms, type Sound } from './instruments-render.ts';
import { heardBetween } from '../src/engine/looper.ts';
import { renderProject } from '../src/engine/offline.ts';
import { prepareWorklets } from '../src/engine/worklet.ts';
import { encodeWav } from '../src/export/wav.ts';
import { defaultInstrumentParams, instrumentById } from '../src/instruments/registry.ts';
import { newProject, newTrack } from '../src/model/ops.ts';
import type { Project, Region } from '../src/model/types.ts';
import { packs } from '../src/sounds/catalogue.ts';
import type { Loop, Recording } from '../src/sounds/types.ts';

vi.stubGlobal('indexedDB', openFake(new FakeDb()));
const { audio, player } = await import('../src/ui/session.ts');
const { voiceFor } = await import('../src/ui/looper/voices.ts');
const { roundsOf, volumeOf } = await import('../src/ui/sounds/put.ts');

const real = player.ctx;
const SETTING: Project = { ...newProject('Song'), bpm: 140, key: 'Em' };
const BAR = 240 / 140;
/** The looper's clock begins here. Instruments move their slow parts every 128 samples, so between two of those the last bits would differ. */
const START = 18 * 128 / RATE;
const sound = (b: AudioBuffer): Sound => [b.getChannelData(0).slice(), b.getChannelData(1).slice()];
const wave = () => {
  const b = new AudioBuffer({ length: RATE * 2, numberOfChannels: 1, sampleRate: RATE });
  b.copyToChannel(Float32Array.from({ length: b.length }, (_, i) => 0.4 * Math.sin(i * 0.05) * (1 - i / b.length)), 0);
  return new File([encodeWav(b, 32)], 'own.wav', { type: 'audio/wav' });
};
const own: Recording = { type: 'audio', id: 'own', name: 'Own', pack: 'Your sounds', kind: null, genres: [], moods: [], bpm: null, key: null, follows: false, seconds: 2, ext: 'wav', file: async () => wave() };

/** Two takes on a pad, planned in pieces and taken back as presses do, and the clips made of them. */
async function both(of: Loop | Recording, recordFrom = 0): Promise<{ looper: Sound; song: Sound }> {
  const stretches = [{ pad: 'a', from: 0, to: 5 * BAR }, { pad: 'a', from: 6 * BAR, to: 7 * BAR }], end = 7.5 * BAR;
  const ctx = new OfflineAudioContext(2, Math.ceil((START + end) * RATE), RATE);
  await prepareWorklets(ctx);
  Object.defineProperty(player, 'ctx', { value: ctx, configurable: true, writable: true });
  const v = voiceFor(of, SETTING, ctx.destination);
  await v.loaded;
  const clock = { at: START, time: 0 };
  let done = 0;
  for (const s of stretches) {
    // As far ahead as in the app, where nobody has pressed Stop yet.
    for (done = s.from; done < s.to + 2; done += 0.31) v.fill({ ...v.round, start: s.from, duration: Infinity }, done, done + 0.31, clock);
    v.cut(START + s.to);
  }
  const looper = sound(await ctx.startRendering()).map((c) => c.subarray(Math.round(START * RATE))) as Sound;

  const regions: Region[] = heardBetween(stretches, recordFrom, end, () => v.round.loopLength).flatMap((p) => roundsOf(v.round, p));
  const def = of.type === 'loop' ? instrumentById(of.on)! : null;
  const track = { ...newTrack(!def ? 'audio' : def.pads ? 'drums' : 'instrument', of.name), instrument: def && { id: def.id, params: defaultInstrumentParams(def) }, volume: volumeOf(of), regions };
  const song = sound(await renderProject({ ...SETTING, tracks: [track] }, audio, { start: 0, end, tail: 0, includeMaster: false }));
  return { looper, song };
}
const apart = (a: Sound, b: Sound, from = 0) => {
  const n = Math.min(a[0].length, b[0].length);
  return [0, 1].map((c) => a[c]!.slice(from, n).map((x, i) => x - b[c]![from + i]!)) as Sound;
};

beforeAll(async () => { audio.put('own', await own.file()); });
afterEach(() => { Object.defineProperty(player, 'ctx', { value: real, configurable: true, writable: true }); });

describe('the song sounds the same as what was heard', () => {
  it.each((packs[0]!.sounds.slice(0, 8) as Loop[]).map((l) => [l.name, l] as const))('%s', async (_, loop) => {
    const { looper, song } = await both(loop);
    expect(db(rms(looper))).toBeGreaterThan(-60);
    expect(db(peak(apart(looper, song))) - db(peak(looper))).toBeLessThan(-120);
  });
  it('a recording', async () => {
    const { looper, song } = await both(own);
    expect(peak(looper)).toBeGreaterThan(0.3);
    expect(db(peak(apart(looper, song)))).toBeLessThan(-80);
    // It ends without a click.
    expect(jump(looper)).toBeLessThan(0.03);
  });
  it('a recording that is written down from the middle of its round', async () => {
    const { looper, song } = await both(own, 0.5 * BAR);
    expect(db(peak(apart(looper, song, Math.ceil(0.5 * BAR * RATE) + 1)))).toBeLessThan(-60);
  });
});

it('a cut lets a held note go like its own end, takes back what comes after it, and leaves room for more', async () => {
  const def = instrumentById('grand-piano')!;
  const cut = await render(def, 3, (n) => { n.play(60, 0.8, 0.1, 2.5); n.play(64, 0.8, 1.2, 0.5); n.cut!(1); n.play(67, 0.8, 2, 0.5); });
  const plain = await render(def, 3, (n) => { n.play(60, 0.8, 0.1, 0.9); n.play(67, 0.8, 2, 0.5); });
  expect(peak(plain)).toBeGreaterThan(0.05);
  expect(peak(apart(cut, plain))).toBeLessThan(1e-4);
});

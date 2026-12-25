/** What a frozen track sounds like, against the live one. Everything else about freezing is in freeze.test.ts. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderProject } from '../src/engine/offline.ts';
import * as ops from '../src/model/ops.ts';
import { lane, type Project } from '../src/model/types.ts';
import { exportStems } from '../src/export/stems.ts';
import { openZip } from '../src/storage/zip.ts';
import { usedAssets } from '../src/storage/validate.ts';
import { studio, ui } from './ui-kit.ts';

let freeze: typeof import('../src/ui/freeze.ts');
beforeAll(async () => { freeze = await import('../src/ui/freeze.ts'); });

const song = () => studio().project;
const named = (name: string, p = song()) => p.tracks.find((t) => t.name === name)!;
const labels = () => studio().past.map((s) => s.label);
const effect = (type: string) => ({ id: type, type, bypass: false, params: {} });

/** What is left of `a` against `b`, in dB. Whatever one has after the end of the other counts as well. */
function left(a: AudioBuffer, b: AudioBuffer): number {
  let [rest, all] = [0, 0];
  for (const c of [0, 1]) {
    const [x, y] = [a.getChannelData(c), b.getChannelData(c)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) { rest += ((x[i] ?? 0) - (y[i] ?? 0)) ** 2; all += (y[i] ?? 0) ** 2; }
  }
  expect(all).toBeGreaterThan(1);
  return 10 * Math.log10(rest / all + 1e-20);
}
const play = async (p: Project, options = {}) => { await ui.session.audio.loadProject(p); return renderProject(p, ui.session.audio, { start: 0, end: 6, tail: 0, ...options }); };

/** Keys with an effect, moving faders, a send to a reverb, and the two audio tracks next to them. */
beforeEach(() => {
  const p = song();
  studio().open({
    ...p, key: 'C', buses: [{ id: 'b', name: 'Room', returnLevel: 0.8, effects: [effect('studio-reverb')] }],
    tracks: p.tracks.map((t) => (t.name !== 'Keys' ? t : {
      ...t, pan: 0.3, sends: [{ busId: 'b', level: 0.5 }], effects: [effect('overdrive'), effect('studio-reverb')],
      automation: {
        [lane.volume]: [{ time: 0, value: 0.2 }, { time: 1.5, value: 1.4 }], [lane.send('b')]: [{ time: 0, value: 1 }, { time: 1, value: 0.2 }],
        [lane.fxMix]: [{ time: 0, value: 1 }, { time: 1, value: 0.5 }],
      },
    })),
  });
});

describe('a frozen track', () => {
  it('sounds the same, by itself and in the song, and costs no effects', async () => {
    const before = song();
    const { id } = named('Keys');
    const alone = { onlyTracks: [id], includeMaster: false };
    const [track, whole] = [await play(before, alone), await play(before)];
    await freeze.freezeTrack(id);
    expect(labels()).toEqual(['Freeze track']);
    expect(named('Keys')).toMatchObject({ playback: 'exact', exact: { before: null } });
    const db = [left(await play(song(), alone), track), left(await play(song()), whole)];
    console.info(`Frozen against live: ${db.map((x) => x.toFixed(1)).join(' dB alone, ')} dB in the song`);
    expect(Math.max(...db)).toBeLessThan(-80);
    // Rings on after its last clip until it is silent, and no further.
    const { duration } = song().assets[named('Keys').exact!.assetId]!;
    expect(duration).toBeGreaterThan(2.2);
    expect(duration).toBeLessThan(30);
    // Its fader still works.
    ui.actions.toggleMute(id);
    expect(named('Keys').playback).toBe('exact');
    expect((await play(song(), alone)).getChannelData(0).every((v) => v === 0)).toBe(true);
  });
  it('rings on for as long as it is heard, which takes a second render when that is long', async () => {
    const { id } = named('Keys');
    const echo = { ...effect('echo'), params: { feedback: 0.8 } };
    studio().edit('x', (p) => ops.updateTrack(p, id, { effects: [echo], automation: {} }));
    const live = await play(song(), { end: 20, onlyTracks: [id], includeMaster: false });
    await freeze.freezeTrack(id);
    const { duration } = song().assets[named('Keys').exact!.assetId]!;
    expect(duration).toBeGreaterThan(10);
    expect(duration).toBeLessThan(62);
    expect(left(await play(song(), { end: 20, onlyTracks: [id], includeMaster: false }), live)).toBeLessThan(-80);
  });
  it('is the same in stems before the fader', async () => {
    const stem = async () => {
      const zip = await openZip((await exportStems(song(), ui.session.audio, { bits: 32, fader: 'pre', tail: 0 })).blob);
      return new OfflineAudioContext(1, 1, 44100).decodeAudioData(await (await zip.read('02 Keys.wav')).arrayBuffer());
    };
    await ui.session.audio.loadProject(song());
    const live = await stem();
    await freeze.freezeTrack(named('Keys').id);
    const frozen = await stem();
    const cut = new AudioBuffer({ length: live.length, numberOfChannels: 2, sampleRate: 44100 });
    for (const c of [0, 1]) cut.copyToChannel(frozen.getChannelData(c).subarray(0, live.length), c);
    expect(left(cut, live)).toBeLessThan(-80);
  });
  it('is as it was after unfreezing, without the frozen sound, and undo and redo take one step each', async () => {
    const before = song();
    const { id } = named('Keys');
    await freeze.freezeTrack(id);
    const frozen = song();
    freeze.unfreezeTrack(id);
    expect(song()).toEqual(before);
    expect(JSON.stringify(named('Keys'))).toBe(JSON.stringify(named('Keys', before)));
    expect(labels()).toEqual(['Freeze track', 'Unfreeze track']);
    const states = [frozen, before];
    for (const p of states) { studio().undo(); expect(song()).toBe(p); }
    studio().redo();
    expect(song()).toBe(frozen);
    // The sound is still there for it.
    expect((await play(song())).length).toBeGreaterThan(0);
  });
  it('gets back the original app\'s render it had', async () => {
    const { id } = named('Vocals');
    studio().edit('x', (p) => ops.updateTrack({ ...p, assets: { ...p.assets, own: { ...p.assets.tone!, id: 'own' } } }, id, { exact: { assetId: 'own' } }));
    const before = named('Vocals');
    await freeze.freezeTrack(id);
    expect(named('Vocals').exact!.before).toBe('own');
    expect(usedAssets(song())).toContain('own');
    freeze.unfreezeTrack(id);
    expect(named('Vocals')).toEqual(before);
  });
});

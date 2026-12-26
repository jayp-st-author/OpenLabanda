/** Bringing our own sound of an imported track to the loudness and tone of the original render. */
import { beforeEach, expect, test, vi } from 'vitest';
import { AudioStore, neededAssets } from '../src/engine/audio-store.ts';
import { createGraph } from '../src/engine/graph.ts';
import { piecesOf } from '../src/engine/kept.ts';
import { CENTRES, closeness, createMatch, isFarOff, matches, matchOf } from '../src/engine/match.ts';
import { renderProject } from '../src/engine/offline.ts';
import { MIXER } from '../src/engine/rest.ts';
import { gainsBetween, listen, matchTrack } from '../src/import/match.ts';
import { measureRest } from '../src/import/rest.ts';
import * as ops from '../src/model/ops.ts';
import type { Effect, Project, Track } from '../src/model/types.ts';
import { makeSong } from './fixtures/make-song.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';
import { studio, ui } from './ui-kit.ts';

const flat = CENTRES.map(() => 0);
const through = async (sound: AudioBuffer, gains: number[]) => {
  const ctx = new OfflineAudioContext(2, sound.length, SR);
  const node = createMatch(ctx, gains);
  const source = new AudioBufferSourceNode(ctx, { buffer: sound });
  source.connect(node.input);
  node.output.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  return audio(out.getChannelData(0).slice(), out.getChannelData(1).slice());
};
const rms = (x: Float32Array) => 20 * Math.log10(Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length));

test('finds how much louder and brighter another sound is', async () => {
  const sound = audio(noise(SR * 6, 1).map((v) => v * 0.1), noise(SR * 6, 2).map((v) => v * 0.1));
  const wanted = [-9, 6, 0, -3, 0, 4, 0, 0, -6, -8];
  const theirs = await through(sound, wanted);
  const gains = gainsBetween(await listen(sound), await listen(theirs), SR);
  const after = await through(sound, gains);
  // Bands side by side overlap, so what counts is that the same comes out.
  for (const c of [0, 1]) {
    const [x, y] = [after.getChannelData(c), theirs.getChannelData(c)];
    expect(rms(x.map((v, i) => v - y[i]!)) - rms(y)).toBeLessThan(-25);
  }
  // Nothing to compare: one of them is silent.
  expect(gainsBetween(await listen(sound), await listen(audio(new Float32Array(SR * 6))), SR)).toEqual([]);
});

const effect = (id: string, type = 'gain'): Effect => ({ id, type, bypass: false, params: { gain: 1 } });
const asExact = (t: Track): Track => ({ ...t, playback: 'exact', exact: { assetId: 'render', fx: t.effects.map((e) => e.id) } });
const louder = [6, ...flat];
const know = (gains: number[], instrument: string | null = null) => matches.set('render', { instrument, gains });
beforeEach(() => matches.clear());

test('holds as long as what was compared is still there', () => {
  know(louder);
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 1 }], { effects: [effect('one'), effect('two')] }));
  const [one, two] = t.effects as [Effect, Effect];
  const with_ = (effects: Effect[]) => matchOf({ ...t, playback: 'editable', effects });
  expect([with_([one, two]), with_([{ ...one, params: { gain: 2 } }, two, effect('new')])]).toEqual([louder, louder]);
  expect([with_([one]), with_([two, one]), with_([one, { ...two, bypass: true }])]).toEqual([null, null, null]);
  // Copies and frozen tracks have the same render.
  expect(matchOf(ops.duplicateTrack(song(t), 't').tracks[1]!)).toEqual(louder);
  const frozen: Track = { ...t, exact: { ...t.exact!, assetId: 'frozen', before: 'render', of: 'x' } };
  expect([ops.renderOf(frozen), matchOf(frozen), ops.thawed(frozen).exact]).toEqual(['render', louder, t.exact]);
  // The render cut into clips is BandLab's sound already, whatever is put on it.
  const cut = ops.addEffect(ops.renderToClips(song(t), 't'), 't', effect('new')).tracks[0]!;
  expect([ops.renderOf(cut), matchOf(cut)]).toEqual(['render', null]);
  know([]);
  expect(matchOf(t)).toBeNull();
  // Another instrument is another sound. Its effects matter less.
  know(louder, 'bass');
  const notes = asExact({ ...midiTrack('t', []), instrument: { id: 'bass', params: {} }, effects: [one] });
  expect([matchOf({ ...notes, effects: [] }), matchOf({ ...notes, instrument: { id: 'piano', params: {} } }), matchOf(t)]).toEqual([louder, null, null]);
});

test('says which tracks are far off, as long as that still is their sound', () => {
  const left = { loud: 5, tone: 4 };
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 1 }], { effects: [effect('one')] }));
  matches.set('render', { instrument: null, gains: louder, left });
  expect([isFarOff(t), isFarOff({ ...t, effects: [] }), isFarOff(audioTrack('t', []))]).toEqual([true, false, false]);
  matches.set('render', { instrument: null, gains: louder, left: { loud: 1, tone: 1 } });
  expect(isFarOff(t)).toBe(false);
  // Only stretched, it gets no gains. Clips cut out of the render are BandLab's sound.
  matches.set('render', { instrument: null, gains: [], left });
  const plain = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 1 }]));
  const stretched = { ...plain, regions: plain.regions.map((r) => ({ ...r, playbackRate: 1.5 })) } as Track;
  expect([isFarOff(stretched), matchOf(stretched), isFarOff(plain)]).toEqual([true, null, false]);
});

test('is heard wherever our own sound plays, and never on the render', async () => {
  const sound = noise(SR * 10, 5).map((v) => v * 0.1);
  const sounds = new Map([['a', audio(sound)], ['render', audio(sound.map((v) => v / 2))]]);
  const play = async (t: Track, from = 0, to = 1) => rms((await renderProject(song(t), sounds, { deps: standIns(), start: from, end: to, tail: 0 })).getChannelData(0).slice());
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 2 }, { id: 'b', start: 7, duration: 2, offset: 7 }], { effects: [effect('one')] }));
  const ours = await play({ ...t, playback: 'editable' });
  know(louder);
  expect([await play({ ...t, playback: 'editable' }) - ours, await play(t) - ours]).toEqual([expect.closeTo(6, 1), expect.closeTo(-6, 1)]);
  // The first clip changed, so it is ours and half as loud. The second one still is the render.
  const made = { ...t, exact: { ...t.exact!, made: { bpm: 120, regions: t.regions } }, regions: [{ ...t.regions[0]!, gain: 0.5 }, t.regions[1]!] } as Track;
  expect(piecesOf(made).map((p) => p.shift)).toEqual([null, 0]);
  expect([await play(made) - ours, await play(made, 7.2, 8.2) - ours]).toEqual([expect.closeTo(0, 1), expect.closeTo(-6, 1)]);

  // Arriving while the song is open, it is heard from then on. So are keys played by hand.
  matches.clear();
  const notes = asExact({ ...midiTrack('t', []), instrument: { id: 'dc', params: {} } });
  const open = song({ ...notes, playback: 'editable' });
  const graph = await createGraph(new OfflineAudioContext(2, SR, SR), open, sounds, { deps: standIns() });
  const before = graph.strips.get('t');
  know(louder, 'dc');
  graph.update({ ...open });
  expect(graph.strips.get('t') === before).toBe(false);
  const ctx = new OfflineAudioContext(2, SR / 10, SR);
  const keys = await createGraph(ctx, song(notes), sounds, { deps: standIns() });
  keys.strips.get('t')!.keyDown(60, 0.1);
  expect((await ctx.startRendering()).getChannelData(0).at(-1)).toBeCloseTo(0.2, 2);
});

test('compares our own sound of a track with its render', async () => {
  know([-24, ...flat]);
  const sound = noise(SR * 3, 7).map((v) => v * 0.1);
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 2.5 }], { effects: [effect('one', 'equalizer')], volume: 0.2 }));
  const { gains: [level = 0] } = await matchTrack(song({ ...t, muted: true }), t, new Map([['a', audio(sound)], ['render', audio(sound.map((v) => v * 2))]]));
  expect(level).toBeCloseTo(6, 0);
});

test('measures what the gains leave of the difference', async () => {
  const quiet = noise(SR * 4, 7).map((v) => v * 0.05);
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 4 }], { effects: [effect('one', 'equalizer')] }));
  const left = async (ours: Float32Array<ArrayBuffer>, theirs: Float32Array<ArrayBuffer>) => (
    (await matchTrack(song(t), t, new Map([['a', audio(ours)], ['render', audio(theirs)]]))).left
  );
  expect(await left(quiet, quiet)).toEqual({ loud: expect.closeTo(0, 1), tone: expect.closeTo(0, 1) });
  // 6 dB softer all along is made up for.
  expect(await left(quiet, quiet.map((v) => v * 2))).toEqual({ loud: expect.closeTo(0, 1), tone: expect.closeTo(0, 1) });
  // One tone against noise: no equaliser makes one of the other.
  const tone = quiet.map((_, i) => 0.1 * Math.sin((i / SR) * 2 * Math.PI * 440));
  expect(closeness((await left(tone, quiet))!)).toBe('far');
  // Half of the time 12 dB louder: the gains can only meet one half, so the loudness is off by 6 dB on average.
  const uneven = (await left(quiet, quiet.map((v, i) => (i < SR * 2 ? v : v * 4))))!;
  expect([uneven.loud, uneven.tone]).toEqual([expect.closeTo(6, 0), expect.closeTo(6, 0)]);
  // Ours is silent, or there is nothing to compare it with.
  expect([await left(quiet.map(() => 0), quiet), await left(quiet, quiet.map(() => 0))]).toEqual([{ loud: 30, tone: 30 }, null]);
  expect([[1, 1.9], [1, 2], [3, 4], [3, 4.1]].map(([loud, tone]) => closeness({ loud: loud!, tone: tone! }))).toEqual(['close', 'different', 'different', 'far']);
});

test('a track that is too loud for its file is compared with how the finished mix has it', async () => {
  const [loud, voice] = [noise(SR * 4, 7).map((v, i) => v * 4 * Math.sin((i / SR) * 5) ** 2), noise(SR * 4, 8).map((v) => v * 0.05)];
  const store = new AudioStore();
  const mix = audio(loud.map((v, i) => v * 0.2 + voice[i]!));
  for (const [id, x] of [['a', loud.map((v) => v / 2)], ['render', loud.map((v) => ops.clamp(v, -1, 1))], ['voice', voice]] as const) store.put(id, audio(x));
  const whole = (assetId: string) => [{ assetId, start: 0, duration: 4 }];
  const t = asExact(audioTrack('t', whole('a'), { volume: 0.2, effects: [effect('one', 'equalizer')] }));
  const base: Project = { ...song(t, audioTrack('voice', whole('voice'))), exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1 } };
  const { rest, file } = (await measureRest(base, store, mix))!;
  store.put(rest.assetId, file);
  await store.load(rest.assetId);
  const known = async (exactMix: Project['exactMix']) => (await matchTrack({ ...base, exactMix }, t, store)).gains[0]!;
  expect(await known({ ...base.exactMix!, rest })).toBeCloseTo(6, 0);
  expect(await known(base.exactMix)).toBeLessThan(4);
});

test('an imported song measures every track with a sound of ours, once, and is still the same song', async () => {
  const { useRestFailed, watchRest } = await import('../src/ui/rest-watch.ts');
  const { measuredOf, watchMatches } = await import('../src/ui/match-watch.ts');
  const { zip } = await makeSong({ seconds: 4 });
  await ui.files.takeFiles([new File([zip], 'song.zip')], () => {}, () => {});
  const due = studio().project.tracks.filter((t) => t.exact && t.regions.some((r) => !r.muted) && (t.kind !== 'audio' || t.effects.some((e) => !e.bypass) || !ops.isRecorded(t))).map((t) => t.exact!.assetId);
  expect(due.length).toBeGreaterThan(3);
  const stopRest = watchRest();
  await expect.poll(() => !!studio().project.exactMix!.rest || studio().project.id in useRestFailed.getState(), { timeout: 60_000 }).toBe(true);
  stopRest();
  const { project } = studio();
  expect(measuredOf(project)).toMatchObject({ all: due.length, waiting: due.length, known: [], unknown: [] });
  let stop = watchMatches();
  await expect.poll(() => due.filter((id) => !matches.has(id)), { timeout: 60_000 }).toEqual([]);
  stop();
  expect(measuredOf(project)).toMatchObject({ all: due.length, waiting: 0 });
  expect([...matches.values()].every((m) => m.left !== undefined)).toBe(true);
  // The tracks play BandLab's renders, so the clips they were compared with aren't needed any more.
  const needed = neededAssets(project);
  await expect.poll(() => Object.keys(project.assets).filter((id) => ui.session.audio.has(id) && !needed.includes(id))).toEqual([]);
  expect([studio().project === project, studio().past.length, matches.size, [...matches.values()].some((m) => m.gains.length)]).toEqual([true, 0, due.length, true]);
  // This computer remembers them, but only for the version of ours they were measured with.
  const kept = new Map(matches);
  matches.clear();
  stop = watchMatches();
  stop();
  expect(matches).toEqual(kept);
  const saved = localStorage.getItem('openlab:matches')!;
  // Remembered before there was `left`, one still counts for the sound, but is measured again.
  matches.set(due[0]!, { ...matches.get(due[0]!)!, left: undefined });
  expect(measuredOf(project).waiting).toBe(1);
  stop = watchMatches();
  await expect.poll(() => measuredOf(project).waiting, { timeout: 60_000 }).toBe(0);
  stop();
  expect(matches.get(due[0]!)).toEqual(kept.get(due[0]!));
  matches.clear();
  for (const damaged of [saved.replace(`"mixer":${MIXER}`, '"mixer":0'), '{"mixer":', 'null']) {
    localStorage.setItem('openlab:matches', damaged);
    stop = watchMatches();
    stop();
    expect(matches.size).toBe(0);
  }
}, 120_000);

test('goes on measuring when working out the rest has failed', async () => {
  const { useRestFailed } = await import('../src/ui/rest-watch.ts');
  const { measuredOf, watchMatches } = await import('../src/ui/match-watch.ts');
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 1 }], { effects: [effect('one', 'equalizer')] }));
  for (const id of ['a', 'render']) ui.session.audio.put(id, audio(noise(SR, 7).map((v) => v * 0.1)));
  const untouched = song(t);
  studio().open({ ...untouched, exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1, untouched } });
  ui.song.useApp.setState({ screen: 'studio' });
  ui.session.useTransportState.setState({ loading: false });
  const { project } = studio();
  const stop = watchMatches();
  try {
    // Until then it waits for the rest.
    await new Promise((done) => { setTimeout(done, 200); });
    expect(measuredOf(project)).toMatchObject({ all: 1, waiting: 1 });
    useRestFailed.setState({ [project.id]: true });
    await expect.poll(() => measuredOf(project), { timeout: 30_000 }).toMatchObject({ waiting: 0, known: [{ name: t.name }], unknown: [] });
  } finally {
    stop();
    useRestFailed.setState({}, true);
  }
}, 60_000);

test('exporting the open song waits for what is still being measured, and can be cancelled meanwhile', async () => {
  const { useRestFailed } = await import('../src/ui/rest-watch.ts');
  const { watchMatches } = await import('../src/ui/match-watch.ts');
  const { exportSong, wasCancelled } = ui.exporting;
  const t = asExact(audioTrack('t', [{ id: 'a', start: 0, duration: 1 }], { effects: [effect('one', 'equalizer')] }));
  ui.session.audio.put('a', audio(noise(SR, 7).map((v) => v * 0.1)));
  ui.session.audio.put('render', audio(noise(SR, 7).map((v) => v * 0.2)));
  const untouched = song(t);
  const open = () => {
    matches.clear();
    localStorage.removeItem('openlab:matches');
    studio().open({ ...untouched, tracks: [{ ...t, playback: 'editable' }], exactMix: { assetId: 'mix', delay: 0, signature: '', masterVolume: 1, untouched } });
    useRestFailed.setState({ [studio().project.id]: true });
  };
  const run = async (more: object, signal = new AbortController().signal, tell = (_: string) => {}) => {
    const { blob } = await exportSong(studio().project, { kind: 'wav', bits: 32, kbps: 320, range: 'song', normalise: false, fader: 'post', ...more }, signal, (_, waiting) => { if (waiting) tell(waiting); });
    return Buffer.from(await blob.arrayBuffer());
  };
  ui.song.useApp.setState({ screen: 'studio' });
  let stop = () => {};
  try {
    for (const more of [{}, { kind: 'stems', trackIds: ['t'] }]) {
      open();
      const said: string[] = [];
      const first = await run(more, undefined, (s) => said.push(s));
      expect(said.at(-1)).toBe('Matching the tracks to their original sound first: 1 of 1.');
      expect(matches.get('render')!.gains[0]).toBeCloseTo(6, 0);
      // Now it is known, so there is nothing to wait for and the file is the same.
      said.length = 0;
      expect((await run(more, undefined, (s) => said.push(s))).equals(first)).toBe(true);
      expect(said).toEqual([]);
    }
    // What the background has begun isn't measured a second time.
    open();
    const known = vi.spyOn(matches, 'set');
    ui.session.useTransportState.setState({ loading: false });
    stop = watchMatches();
    expect(matches.size).toBe(0);
    await run({});
    expect(known).toHaveBeenCalledTimes(1);
    known.mockRestore();
    stop();

    open();
    const control = new AbortController();
    const cancelled = run({}, control.signal, () => control.abort());
    expect(wasCancelled(await cancelled.catch((e: unknown) => e))).toBe(true);
    await new Promise((done) => { setTimeout(done, 300); });
    expect(matches.size).toBe(0);
  } finally {
    stop();
    useRestFailed.setState({}, true);
  }
}, 60_000);

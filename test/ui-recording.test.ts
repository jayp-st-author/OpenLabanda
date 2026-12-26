/** Recording with a made-up microphone and a player clock that jumps like the real one. */
import { describe, expect, it, vi } from 'vitest';
import { renderProject } from '../src/engine/offline.ts';
import { findTrack, mapRegions, updateTrack } from '../src/model/ops.ts';
import type { LostTake } from '../src/storage/db.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { takesOf } from '../src/ui/edits.ts';
import { disk, studio, ui } from './ui-kit.ts';

interface Options {
  loop?: { start: number; end: number };
  /** Where playback began anew: seconds after the song started, and the song position it went on from. */
  jumps?: [after: number, from: number][];
  /** Song position at which recording begins. */
  from?: number;
  /** Comes in all the time, besides the clicks. */
  level?: number;
  /** Something done while it records. */
  during?(): void;
}

/** A microphone that hears clicks. The song starts at context second 12, after two seconds of count-in; sound arrives 0.1 s late. */
async function record(clicks: number[], seconds: number, { loop, jumps = [], from = 0, level = 0, during }: Options = {}): Promise<AudioRegion[]> {
  const { recorder, toggleRecording } = ui.recording;
  const { player } = ui.session;
  let clock = 10;
  const put = (target: object, name: string, get: () => unknown) => Object.defineProperty(target, name, { get, configurable: true });
  put(player.ctx, 'currentTime', () => clock);
  put(player, 'position', () => from);
  put(recorder, 'isOpen', () => true);
  const laps = [[0, from], ...jumps].map(([after, to]) => ({ at: 12 + after!, from: to! }));
  const timeAt = (t: number) => { const lap = laps.findLast((l) => l.at <= t) ?? laps[0]!; return lap.from + t - lap.at; };
  Object.assign(player, { play: async () => { clock = 10.01; }, stop: () => {}, timeAt });
  Object.assign(recorder, {
    open: async () => {}, start: () => {}, close: () => {}, level: () => ({ peak: 0, rms: 0 }),
    stop: async () => {
      const audio = new AudioBuffer({ length: (seconds + 2.2) * 44100, numberOfChannels: 1, sampleRate: 44100 });
      audio.getChannelData(0).fill(level);
      for (const at of clicks) audio.getChannelData(0)[Math.round((2 + at + 0.1) * 44100)] = 1;
      return { audio, startedAt: 10, latency: 0.1 };
    },
  });
  if (loop) studio().edit('loop', (p) => ({ ...p, loop: { ...loop, enabled: true } }));
  const track = studio().project.tracks[1]!;
  studio().selectTrack(track.id);
  await toggleRecording();
  expect(ui.session.useTransportState.getState().recording).toBe(true);
  during?.();
  clock = 12 + seconds;
  await toggleRecording();
  return findTrack(studio().project, track.id)!.regions as AudioRegion[];
}
const clicksIn = (id: string) => [...ui.session.audio.get(id)!.getChannelData(0)].flatMap((v, i) => (v > 0.5 ? [i / 44100] : []));
/** Where a take has clicks, in the time that all takes share. */
const clicksOf = (id: string) => clicksIn(id).map((c) => +(c + studio().project.assets[id]!.takeAt!).toFixed(3));
/** Where on the timeline a clip plays clicks. */
const heard = (r: AudioRegion) => clicksIn(r.assetId).map((t) => r.start + t - r.offset).filter((t) => t >= r.start && t < r.start + r.duration).map((t) => +t.toFixed(3));

/** Where on the timeline it is, up to the middle of its joins. */
const spanOf = (r: AudioRegion) => [r.start + r.fadeIn / 2, r.start + r.duration - r.fadeOut / 2].map((t) => +t.toFixed(3));

it('puts what was played where it was played', async () => {
  const [r] = await record([0.5], 3);
  expect(r).toMatchObject({ start: 0 });
  expect(r!.duration).toBeCloseTo(3);
  expect(heard(r!)).toEqual([0.5]);
});
it('stops any running preview when recording starts', async () => {
  const preview = vi.spyOn(ui.session.player, 'preview');
  try {
    await record([0.5], 1);
    expect(preview).toHaveBeenCalledWith(null);
  } finally {
    preview.mockRestore();
  }
});
it('cuts a recording over the loop into takes that line up', async () => {
  const [r] = await record([0.5, 2 + 1.5], 4, { loop: { start: 0, end: 2 }, jumps: [[2, 0]] });
  expect(r).toMatchObject({ start: 0, duration: 2 });
  expect(heard(r!)).toEqual([1.5]);
  const takes = takesOf(studio().project, r!);
  expect(takes.map((t) => t.number)).toEqual([1, 2]);
  expect(takes.map((t) => clicksOf(t.assetId))).toEqual([[0.5], [1.5]]);
});
it('stays in place when playback stalled and went on from where the sound ran out', async () => {
  // Sound ran out at 3 s; at 5 s it went on from there. The click at 6 s was played to song second 4.
  const regions = await record([0.5, 6], 8, { jumps: [[5, 3]] });
  expect(regions.map((r) => [r.start, r.duration])).toEqual([[0, 3], [3, 3]]);
  expect(regions.map(heard)).toEqual([[0.5], [4]]);
});
it('follows a loop that is moved while recording, and keeps the way there', async () => {
  const regions = await record([0.5, 3.5], 6, {
    loop: { start: 0, end: 2 }, jumps: [[3, 1], [5, 1]],
    during: () => studio().edit('Move loop', (p) => ({ ...p, loop: { start: 1, end: 3, enabled: true } })),
  });
  // The last round was stopped halfway, so the one before it goes on from there.
  expect(regions.map(spanOf)).toEqual([[0, 1], [1, 2], [2, 3]]);
  expect(heard(regions[0]!)).toEqual([0.5]);
  expect(takesOf(studio().project, regions[1]!).map((t) => clicksOf(t.assetId))).toEqual([[], [0.5], []]);
});
it('leaves the last whole take under a round that was stopped early', async () => {
  const steps = studio().past.length;
  const regions = await record([0.5, 1.5, 2.2], 3, { loop: { start: 0, end: 2 }, jumps: [[2, 0]] });
  regions.sort((a, b) => a.start - b.start);
  expect(regions.map(spanOf)).toEqual([[0, 1], [1, 2]]);
  expect(regions.map(heard)).toEqual([[0.2], [1.5]]);
  expect(takesOf(studio().project, regions[0]!).map((t) => clicksOf(t.assetId))).toEqual([[0.5, 1.5], [0.2]]);
  expect(studio().selection.regionIds).toEqual(new Set(regions.map((r) => r.id)));
  // Setting the loop was a step of its own.
  expect(studio().past.length).toBe(steps + 2);
});
it('keeps the last whole take when the next round was stopped before its middle, and that round as a take', async () => {
  const regions = await record([0.5, 2.2], 2.7, { loop: { start: 0, end: 2 }, jumps: [[2, 0]] });
  expect(regions.map((r) => [spanOf(r), heard(r)])).toEqual([[[0, 2], [0.5]]]);
  expect(takesOf(studio().project, regions[0]!).map((t) => clicksOf(t.assetId))).toEqual([[0.5], [0.2]]);
});
it('makes no clip of silence when no round was whole', async () => {
  const regions = await record([0.5, 2.2], 3, { from: 2, loop: { start: 0, end: 4 }, jumps: [[2, 0]] });
  regions.sort((a, b) => a.start - b.start);
  expect(regions.map((r) => [spanOf(r), heard(r)])).toEqual([[[0, 1], [0.2]], [[2, 4], [2.5]]]);
});
describe('over an earlier recording', () => {
  it('keeps what a round had over the empty bars after it', async () => {
    const [first] = await record([0.5], 2);
    const regions = await record([0.5, 2.2], 3, { from: 4, loop: { start: 0, end: 6 }, jumps: [[2, 0]] });
    regions.sort((a, b) => a.start - b.start);
    expect(regions.map(spanOf)).toEqual([[0, 1], [1, 2], [4, 6]]);
    expect(regions.map(heard)).toEqual([[0.2], [], [4.5]]);
    expect(regions[1]!.assetId).toBe(first!.assetId);
  });
  it('becomes a new take of it, heard where it was recorded', async () => {
    const [first] = await record([0.5], 3);
    const steps = studio().past.length;
    // A second one, shorter than the first.
    const regions = [...await record([1], 2)].sort((a, b) => a.start - b.start);
    expect(studio().past.length).toBe(steps + 1);
    const takes = takesOf(studio().project, regions[0]!);
    expect(takes.map((t) => t.number)).toEqual([1, 2]);
    expect(takes[0]!.assetId).toBe(first!.assetId);
    expect(regions.map((r) => r.assetId)).toEqual([takes[1]!.assetId, first!.assetId]);
    expect(regions[1]!.start + regions[1]!.fadeIn / 2).toBeCloseTo(2);
    expect(heard(regions[0]!)).toEqual([1]);
    studio().undo();
    expect((studio().project.tracks[1]!.regions as AudioRegion[]).map(heard)).toEqual([[0.5]]);
  });
  it('makes a take of every round of the loop', async () => {
    await record([0.5], 4);
    const regions = await record([0.5, 2 + 1.5], 4, { loop: { start: 0, end: 2 }, jumps: [[2, 0]] });
    const over = regions.find((r) => r.start === 0)!;
    expect(takesOf(studio().project, over).map((t) => t.number)).toEqual([1, 2, 3]);
    expect(heard(over)).toEqual([1.5]);
  });
  it('silences a loop where it goes over it, and the loop goes on in its rhythm after it', async () => {
    const [first] = await record([], 2, { level: 0.3 });
    // A sound that is different at every moment, so that a shift would show.
    const sound = ui.session.audio.get(first!.assetId)!.getChannelData(0);
    sound.forEach((_, i) => { sound[i] = 0.3 * Math.sin(i * i / 5e6); });
    studio().edit('Loop', (p) => mapRegions(p, new Set([first!.id]), (r) => ({ ...r, start: 1, duration: 8, loopLength: 1.5, loopPhase: 0.7 })));
    // Copied, because the samples go away with their buffer here.
    const render = async (regions = studio().project.tracks[1]!.regions) => (await renderProject(
      { ...studio().project, tracks: [{ ...studio().project.tracks[1]!, regions }] }, ui.session.audio, { start: 0, end: 10, tail: 0, includeMaster: false },
    )).getChannelData(0).slice();
    const before = await render();
    const steps = studio().past.length;
    const regions = await record([1], 2.5, { from: 4, level: 0.2 });
    expect(regions.map((r) => [r.start, +(r.start + r.duration).toFixed(6)]).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 4], [4, 6.5], [6.5, 9]]);
    const [out, alone] = [await render(), await render(regions.filter((r) => r.assetId !== first!.assetId))];
    const most = (a: Float32Array, b: Float32Array, from: number, to: number) => {
      let d = 0;
      for (let i = Math.ceil(from * 44100); i < to * 44100; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!));
      return d;
    };
    // The loop fades for 5 ms where it stops and goes on.
    expect([most(out, before, 0, 3.994), most(out, alone, 4.001, 6.499), most(out, before, 6.506, 10)]).toEqual([0, 0, 0]);
    expect(most(before, new Float32Array(before.length), 1, 4)).toBeGreaterThan(0.2);
    expect(studio().past.length).toBe(steps + 1);
    studio().undo();
    expect(most(await render(), before, 0, 10)).toBe(0);
  });
  // Two whole rounds, and one that was stopped halfway.
  it.each([[4, [3, 5]], [3, [3, 4, 5]]])('meets it without a click after %s seconds over the loop from 3 to 5', async (seconds, joins) => {
    const [first] = await record([], 8, { level: 0.8 });
    const regions = [...await record([], seconds, { level: 0.8, from: 3, loop: { start: 3, end: 5 }, jumps: [[2, 3]] })].sort((a, b) => a.start - b.start);
    expect(regions.map((r) => r.assetId === first!.assetId)).toEqual([true, ...joins.slice(1).map(() => false), true]);
    expect(regions.every((r) => r.offset >= 0)).toBe(true);
    expect(regions.slice(1).map((r) => +(r.start + r.fadeIn / 2).toFixed(3))).toEqual(joins);
    const { project } = studio();
    const out = await renderProject({ ...project, tracks: [project.tracks[1]!] }, ui.session.audio, { start: 2, end: 6, tail: 0, includeMaster: false });
    const [quietest, loudest] = [...out.getChannelData(0)].reduce(([lo, hi], v) => [Math.min(lo!, v), Math.max(hi!, v)], [1, 0]);
    expect([quietest, loudest]).toEqual([expect.closeTo(0.8, 3), expect.closeTo(0.8, 3)]);
  });
});
describe('after a crash', () => {
  const RATE = 44100;
  const id = crypto.randomUUID();
  /** Storage that holds one cut-off recording: 0.1 s late, begun 2 s before the song. Clicks are seconds after the song began. */
  function crashed(clicks: number[], seconds: number, more: Partial<LostTake> = {}) {
    const { db, player } = ui.session;
    const sound = new Float32Array(Math.round((2 + seconds + 0.1) * RATE));
    for (const at of clicks) sound[Math.round((2 + at + 0.1) * RATE)] = 1;
    const size = 50_000;
    const pieces = Array.from({ length: Math.ceil(sound.length / size) }, (_, i) => [{ frame: 10 * RATE + i * size, data: [sound.slice(i * size, (i + 1) * size)] }]);
    const track = studio().project.tracks[1]!;
    const take: LostTake = { id, projectId: studio().project.id, trackId: track.id, trackName: 'Guitar', startedAt: Date.now(), latency: 0.1, from: 0, began: 12, loop: null, ...more };
    const dropped: string[] = [];
    Object.defineProperty(player.ctx, 'sampleRate', { value: RATE, configurable: true });
    Object.assign(db, { lostTakes: async (id: string) => (id === take.projectId ? [take] : []), takePieces: async () => pieces, dropTake: async (id: string) => { dropped.push(id); } });
    return { track, dropped };
  }
  const regions = (id: string) => findTrack(studio().project, id)!.regions as AudioRegion[];

  it('offers the recording and puts it where it was played', async () => {
    const { track, dropped } = crashed([0.5], 3, { from: 4 });
    const project = studio().project;
    disk.songs.set(project.id, project);
    await ui.song.openSaved(project.id);
    const [lost] = ui.song.useApp.getState().interrupted;
    expect(lost!.text).toMatch(/^A recording from .+ wasn't finished\.$/);
    await lost!.keep();
    const [r] = regions(track.id);
    expect([r!.start, r!.duration, heard(r!)]).toEqual([4, expect.closeTo(3, 3), [4.5]]);
    // The stored copy stays until the song has been saved with it.
    expect(dropped).toEqual([]);
    await lost!.discard();
    expect(dropped).toEqual([id]);
  });
  it('cuts one over the loop into takes', async () => {
    const { track } = crashed([0.5, 2 + 1.5], 4, { loop: { start: 0, end: 2 } });
    await (await ui.recording.lostRecordings())[0]!.keep();
    const [r] = regions(track.id);
    expect(takesOf(studio().project, r!).map((t) => clicksOf(t.assetId))).toEqual([[0.5], [1.5]]);
  });
  it('makes a new track when the old one is gone, and fills the pad it was for', async () => {
    crashed([0.5], 3, { trackId: 'gone' });
    await (await ui.recording.lostRecordings())[0]!.keep();
    expect(studio().project.tracks.at(-1)).toMatchObject({ name: 'Guitar', kind: 'audio', regions: [{ duration: expect.closeTo(3, 3) }] });
    const pads = studio().project.tracks[2]!;
    studio().edit('Sampler', (p) => updateTrack(p, pads.id, { instrument: { id: 'sampler', params: {}, pads: [] } }));
    crashed([0.5], 3, { trackId: pads.id, pad: 40, began: undefined });
    await (await ui.recording.lostRecordings())[0]!.keep();
    expect(findTrack(studio().project, pads.id)!.instrument!.pads).toMatchObject([{ pitch: 40, assetId: id }]);
  });
  it('keeps the whole pad recording when its sampler is gone', async () => {
    crashed([0.5], 3, { trackId: 'gone', pad: 36, began: undefined });
    await (await ui.recording.lostRecordings())[0]!.keep();
    const track = studio().project.tracks.at(-1)!;
    expect(track).toMatchObject({ kind: 'audio', regions: [{ assetId: id, start: 0, offset: 0 }] });
    expect(track.regions[0]!.duration).toBeCloseTo(5.1);
    studio().undo();
    expect(findTrack(studio().project, track.id)).toBeUndefined();
  });
});
it('keeps the tempo, the place and the song until the recording is over', async () => {
  const { project } = studio();
  const sought: number[] = [];
  Object.assign(ui.session.player, { seek: (t: number) => sought.push(t) });
  ui.song.useApp.setState({ screen: 'studio' });
  let opened: Promise<unknown> = Promise.resolve();
  const [r] = await record([0.5], 3, {
    during: () => {
      ui.session.transport.seek(9);
      ui.actions.changeTempo(90);
      opened = ui.song.openProject({ ...project, id: 'other' }).then(() => 'opened', () => 'refused');
    },
  });
  expect(await opened).toBe('refused');
  expect([sought, studio().project.bpm, studio().project.id]).toEqual([[], 120, project.id]);
  expect(heard(r!)).toEqual([0.5]);
  ui.actions.changeTempo(90);
  expect(studio().project.bpm).toBe(90);
});

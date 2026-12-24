/** Recording with a made-up microphone and a player clock that jumps like the real one. */
import { expect, it } from 'vitest';
import { findTrack } from '../src/model/ops.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { takesOf } from '../src/ui/edits.ts';
import { studio, ui } from './ui-kit.ts';

interface Options {
  loop?: { start: number; end: number };
  /** Where playback began anew: seconds after the song started, and the song position it went on from. */
  jumps?: [after: number, from: number][];
  /** Something done while it records. */
  during?(): void;
}

/** A microphone that hears clicks. The song starts at context second 12, after two seconds of count-in; sound arrives 0.1 s late. */
async function record(clicks: number[], seconds: number, { loop, jumps = [], during }: Options = {}): Promise<AudioRegion[]> {
  const { recorder, toggleRecording } = ui.recording;
  const { player } = ui.session;
  let clock = 10;
  const put = (target: object, name: string, get: () => unknown) => Object.defineProperty(target, name, { get, configurable: true });
  put(player.ctx, 'currentTime', () => clock);
  put(player, 'position', () => 0);
  put(recorder, 'isOpen', () => true);
  const laps = [[0, 0], ...jumps].map(([after, from]) => ({ at: 12 + after!, from: from! }));
  const timeAt = (t: number) => { const lap = laps.findLast((l) => l.at <= t) ?? laps[0]!; return lap.from + t - lap.at; };
  Object.assign(player, { play: async () => { clock = 10.01; }, stop: () => {}, timeAt });
  Object.assign(recorder, {
    open: async () => {}, start: () => {}, close: () => {}, level: () => ({ peak: 0, rms: 0 }),
    stop: async () => {
      const audio = new AudioBuffer({ length: (seconds + 2.2) * 44100, numberOfChannels: 1, sampleRate: 44100 });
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
/** Where on the timeline a clip plays clicks. */
const heard = (r: AudioRegion) => clicksIn(r.assetId).map((t) => r.start + t - r.offset).filter((t) => t >= r.start && t < r.start + r.duration).map((t) => +t.toFixed(3));

it('puts what was played where it was played', async () => {
  const [r] = await record([0.5], 3);
  expect(r).toMatchObject({ start: 0 });
  expect(r!.duration).toBeCloseTo(3);
  expect(heard(r!)).toEqual([0.5]);
});
it('cuts a recording over the loop into takes that line up', async () => {
  const [r] = await record([0.5, 2 + 1.5], 4, { loop: { start: 0, end: 2 }, jumps: [[2, 0]] });
  expect(r).toMatchObject({ start: 0, duration: 2, offset: 0 });
  const takes = takesOf(studio().project, r!);
  expect(takes.map((t) => t.number)).toEqual([1, 2]);
  expect(takes.map((t) => clicksIn(t.assetId).map((c) => +c.toFixed(3)))).toEqual([[0.5], [1.5]]);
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
  expect(regions.map((r) => [r.start, r.duration])).toEqual([[0, 1], [1, 2]]);
  expect(heard(regions[0]!)).toEqual([0.5]);
  expect(takesOf(studio().project, regions[1]!).map((t) => clicksIn(t.assetId).map((c) => +c.toFixed(3)))).toEqual([[], [0.5], []]);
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

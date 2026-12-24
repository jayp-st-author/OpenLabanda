import { afterEach, expect, test, vi } from 'vitest';
import { closeAll, fire, refresh, show } from './dock-kit.ts';
import { newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import { audio, useView } from '../src/ui/session.ts';
import { ClipAnalysis } from '../src/ui/dock/ClipAnalysis.tsx';
import { tunerReading } from '../src/ui/dock/Tuner.tsx';

const rate = 22050;
const studio = () => useStudio.getState();
const signal = (hz: number, seconds = 0.1) => new Float32Array(Math.round(seconds * rate)).map((_, i) => 0.5 * Math.sin(2 * Math.PI * hz * i / rate));

function setup(data: Float32Array, overrides = {}) {
  const sound = new AudioBuffer({ length: data.length, numberOfChannels: 1, sampleRate: rate });
  sound.getChannelData(0).set(data);
  const track = newTrack('audio', 'Input');
  const clip = { ...newAudioRegion(track.id, 1.5, sound.duration, 'Voice'), ...overrides };
  audio.put(track.id, sound);
  track.regions = [clip];
  const other = newTrack('audio', 'Other');
  other.regions = [newAudioRegion(track.id, 4, 2, 'Other')];
  studio().open({ ...newProject(), bpm: 90, tracks: [track, other] });
  studio().selectRegions([clip.id], track.id);
  const panel = show(ClipAnalysis, { clip, track });
  const click = (name: string) => fire(panel.get(name), 'onClick');
  const wait = (text: RegExp) => vi.waitFor(() => { refresh(); expect(panel.text()).toMatch(text); });
  return { panel, click, wait, clip };
}
afterEach(closeAll);

test('one edit places only the heard notes below the source, in seconds, and selects them', async () => {
  const data = new Float32Array(rate * 4);
  data.set(signal(220, 0.8), rate);
  data.set(signal(440, 0.8), 2 * rate);
  data.set(signal(110, 0.8), 3 * rate);
  const { click } = setup(data, { offset: 1, duration: 1, playbackRate: 2, pitchShift: 12, reversed: true });
  click('Turn into notes');
  await vi.waitFor(() => expect(studio().project.tracks).toHaveLength(3));
  const added = studio().project.tracks[1]!;
  expect(added).toMatchObject({ name: 'Voice', kind: 'instrument', instrument: { id: expect.any(String) } });
  const region = added.regions[0]!;
  expect(region).toMatchObject({ name: 'Voice', type: 'midi', start: 1.5, duration: 1 });
  if (region.type !== 'midi') throw new Error();
  expect(region.notes.map((n) => n.pitch)).toEqual([81, 69]);
  expect(region.notes[1]!.start).toBeCloseTo(0.6, 1);
  expect(region.notes[1]!.duration).toBeCloseTo(0.4, 1);
  expect(studio().selection).toEqual({ trackId: added.id, regionIds: new Set([region.id]) });
  studio().undo();
  expect(studio().project.tracks.map((t) => t.name)).toEqual(['Input', 'Other']);
});

test('silence gives an explanation and leaves the song alone', async () => {
  const { click, wait } = setup(new Float32Array(rate));
  click('Turn into notes');
  await wait(/no notes/i);
  expect(studio().past).toHaveLength(0);
});

test('short notes can be filtered, including when a clip repeats', async () => {
  const data = new Float32Array(rate);
  data.set(signal(220, 0.14));
  const { click, wait } = setup(data, { duration: 2, loopLength: 1 });
  click('Skip short notes');
  click('Turn into notes');
  await wait(/no notes/i);
  click('Done');
  click('Skip short notes');
  click('Turn into notes');
  await vi.waitFor(() => expect(studio().project.tracks).toHaveLength(3));
  expect(studio().project.tracks[1]!.regions[0]).toMatchObject({
    notes: [{ start: expect.closeTo(0, 1) }, { start: expect.closeTo(1, 1) }],
  });
});

test('cancel while preparing and changing clips both discard the request', async () => {
  const { panel, click, clip } = setup(signal(440, 1));
  click('Turn into notes');
  expect(panel.all('progress')).toHaveLength(1);
  click('Cancel');
  click('Turn into notes');
  panel.set({ clip: { ...clip, offset: 1 } });
  await new Promise((done) => setTimeout(done, 50));
  expect(studio().past).toHaveLength(0);
});

const pulses = new Float32Array(8 * rate).map((_, i) => i % (rate / 2) < 300 ? Math.sin(i * 0.13) : 0);
test('fit changes only the clip, relative to the speed already heard', async () => {
  const { click, wait } = setup(pulses, { playbackRate: 0.5, preservePitch: false, duration: 16 });
  click('Find tempo');
  await wait(/bpm/i);
  click("Fit this clip to the song's tempo");
  const r = studio().project.tracks[0]!.regions[0]!;
  expect(r).toMatchObject({ preservePitch: true, pitchShift: -12, playbackRate: expect.closeTo(0.75, 2), duration: expect.closeTo(8 / 0.75, 1) });
  expect(studio().project.bpm).toBe(90);
});

test.each([true, false])('tempo uses the top bar stretch setting %s', async (stretchWithTempo) => {
  useView.setState({ stretchWithTempo });
  const { click, wait } = setup(pulses);
  click('Find tempo');
  await wait(/120.*bpm/i);
  click('Use for the song');
  expect(studio().project.bpm).toBeCloseTo(120, 0);
  expect(studio().project.tracks[1]!.regions[0]).toMatchObject({ start: expect.closeTo(3, 2), duration: expect.closeTo(stretchWithTempo ? 1.5 : 2, 2) });
  expect(studio().mergeKey).toBeNull();
});

test('a single isolated frequency gives a tentative key, applied only on request', async () => {
  const { click, wait } = setup(signal(233.08, 2));
  click('Find key');
  await wait(/uncertain/i);
  expect(studio().project.key).toBeNull();
  click('Use for the song');
  expect(studio().project.key).toBeTruthy();
});

test('tuner follows bass and guitar and ignores a brief dropout or octave jump', () => {
  const read = tunerReading(rate);
  const bass = signal(30.868);
  read(bass);
  expect(read(bass)).toMatchObject({ name: 'B0', cents: 0 });
  expect(read(signal(0))?.name).toBe('B0');
  expect(read(signal(61.736))?.name).toBe('B0');
  const guitar = signal(82.407 * 2 ** (-12 / 1200));
  read(guitar);
  expect(read(guitar)).toMatchObject({ name: 'E2', cents: -12 });
  for (let i = 0; i < 6; i++) read(signal(0));
  expect(read(signal(0))).toBeNull();
});

/** Swiping over the takes that are unfolded under a track. */
import { beforeEach, expect, test, vi } from 'vitest';
import { closeAll, fire, settle, show } from './dock-kit.ts';
import type { AudioRegion } from '../src/model/types.ts';
import { addRegion, addTrack, newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';

const { TakeHeads, TakeLanes } = await import('../src/ui/timeline/TakeLanes.tsx');
const { stayWithTrack, useRows, viewRows } = await import('../src/ui/timeline/Timeline.tsx');
const { takeMenu } = await import('../src/ui/timeline/menus.ts');
const { audio, instead, player, syncWhole, useView } = await import('../src/ui/session.ts');
const { toggleTakes, useTakes } = await import('../src/ui/takes-view.ts');

const REC = '00000000-0000-4000-8000-000000000001';
const [ONE, TWO] = [`take-${REC}-1`, `take-${REC}-2`];
const studio = () => useStudio.getState();
const clips = () => studio().project.tracks[0]!.regions as AudioRegion[];
const parts = () => clips().map((r) => [r.assetId === ONE ? 1 : 2, +(r.start + r.fadeIn / 2).toFixed(2)]);

beforeEach(() => {
  closeAll();
  for (const id of [ONE, TWO]) audio.put(id, new AudioBuffer({ length: 4 * 44100, numberOfChannels: 1, sampleRate: 44100 }));
  let p = addTrack(newProject(), { ...newTrack('audio', 'Vox'), id: 'vox' });
  p = { ...p, assets: Object.fromEntries([ONE, TWO].map((id) => [id, { id, name: id, kind: 'audio' as const, ext: 'wav', duration: 4 }])) };
  studio().open(addRegion(p, 'vox', newAudioRegion(TWO, 0, 4, 'Vox')));
  useView.setState({ pps: 100, scrollX: 0, scrollY: 0, size: 'wide' });
});
const lanes = () => {
  expect(toggleTakes('vox', clips()[0]!.id)).toBe(true);
  return show(() => TakeLanes({ rows: useRows(), redraw() {} }), {}).all('div').find((el) => el.fiber.props.onPointerDown)!;
};
const swipe = (el: ReturnType<typeof lanes>, y: number, from: number, to: number, more = {}) => {
  const at = (x: number) => ({ clientX: x, clientY: y, isPrimary: true, pointerType: 'touch', ...more });
  fire(el, 'onPointerDown', at(from));
  fire(el, 'onPointerMove', at((from + to) / 2));
  fire(el, 'onPointerMove', at(to));
  fire(el, 'onPointerUp', at(to));
};

test('a swipe uses that part of a take, a click all of it, each as one step', () => {
  const el = lanes();
  const steps = studio().past.length;
  swipe(el, 10, 100, 250);
  expect(parts()).toEqual([[2, 0], [1, 1], [2, 2.5]]);
  expect(studio().past.length).toBe(steps + 1);
  // The join moves with the finger that starts on it.
  swipe(el, 10, 251, 300);
  expect(parts()).toEqual([[2, 0], [1, 1], [2, 3]]);
  fire(el, 'onPointerDown', { clientX: 50, clientY: 10, isPrimary: true });
  fire(el, 'onPointerUp');
  expect(parts()).toEqual([[1, 0]]);
  studio().undo();
  studio().undo();
  studio().undo();
  expect(parts()).toEqual([[2, 0]]);
});

test('a swipe goes from grid line to grid line, unless Ctrl is held or it is shorter than that', () => {
  const el = lanes();
  swipe(el, 10, 103, 247);
  expect(parts()).toEqual([[2, 0], [1, 1], [2, 2.5]]);
  studio().undo();
  swipe(el, 10, 103, 247, { ctrlKey: true });
  expect(parts()).toEqual([[2, 0], [1, 1.03], [2, 2.47]]);
  studio().undo();
  swipe(el, 10, 101, 105);
  expect(parts()).toEqual([[2, 0], [1, 1.01], [2, 1.05]]);
});

test('a finger that turns out to scroll changes nothing', () => {
  const el = lanes();
  const before = studio().project;
  fire(el, 'onPointerDown', { clientX: 100, clientY: 10, isPrimary: true, pointerType: 'touch' });
  fire(el, 'onPointerMove', { clientX: 105, clientY: 30, isPrimary: true, pointerType: 'touch' });
  fire(el, 'onPointerCancel');
  expect(studio().project).toBe(before);
});

test('the buttons beside a take choose it, let it be heard alone, and delete it until undo', async () => {
  lanes();
  const heads = show(() => TakeHeads({ row: useRows().find((r) => r.type === 'track')! as never }), {});
  fire(heads.get('Hear only take 1'), 'onClick');
  // Only what is played changes, not the song.
  expect((instead.play(studio().project).tracks[0]!.regions as AudioRegion[]).map((r) => r.assetId)).toEqual([ONE]);
  expect(parts()).toEqual([[2, 0]]);
  fire(heads.get('Take 1'), 'onClick');
  expect(parts()).toEqual([[1, 0]]);
  fire(heads.get('Delete take 1'), 'onClick');
  await settle();
  expect([parts(), Object.keys(studio().project.assets)]).toEqual([[[2, 0]], [TWO]]);
  expect(instead.play(studio().project)).toBe(studio().project);
  studio().undo();
  expect(Object.keys(studio().project.assets).sort()).toEqual([ONE, TWO]);
  studio().open(newProject());
  expect(useTakes.getState()).toEqual({ open: {}, only: null });
});

test('a render gets every sound of the song, also while one take is heard alone', async () => {
  lanes();
  const heads = show(() => TakeHeads({ row: useRows().find((r) => r.type === 'track')! as never }), {});
  fire(heads.get('Hear only take 1'), 'onClick');
  // One that is stored is let go of when it isn't played.
  const clip = audio.clip.bind(audio);
  const [has, load] = [vi.spyOn(audio, 'clip').mockImplementation((id) => (id === TWO ? undefined : clip(id))), vi.spyOn(audio, 'load').mockResolvedValue({} as AudioBuffer)];
  await syncWhole();
  expect(load.mock.calls).toContainEqual([TWO]);
  has.mockRestore();
  load.mockRestore();
  fire(heads.get('Hear only take 1'), 'onClick');
});

test.each([0, 1])('the take menu leaves moved notes behind; loop length %s', (loopLength) => {
  const { project } = studio();
  const pitchEdits = [{ start: 1.2, end: 1.6, shift: 2 }];
  const region = { ...newAudioRegion(ONE, 1, 2, 'Vox'), loopLength, pitchEdits };
  studio().open({ ...project, tracks: [{ ...project.tracks[0]!, regions: [region] }] });
  const pick = (label: string) => {
    for (const item of takeMenu(clips()[0]!)) if (typeof item === 'object' && 'label' in item && item.label === label) item.run?.();
  };
  pick('Take 1');
  expect(clips()).toMatchObject([{ assetId: ONE, pitchEdits }]);
  pick('Take 2');
  expect(clips().map((r) => [r.assetId, r.pitchEdits])).toEqual([[TWO, undefined]]);
});

test('the take menu puts a take that lies beyond the clips where it was recorded', () => {
  const { project } = studio();
  studio().open({ ...project, assets: { ...project.assets, [ONE]: { ...project.assets[ONE]!, takeAt: 6 }, [TWO]: { ...project.assets[TWO]!, takeAt: 0 } } });
  for (const item of takeMenu(clips()[0]!)) if (typeof item === 'object' && 'label' in item && item.label === 'Take 1') item.run?.();
  expect(parts()).toEqual([[2, 0], [1, 6.01]]);
  expect(studio().past.length).toBe(1);
});

test('the take menu of a clip moves and fades the join next to the playhead', () => {
  let position = 0;
  Object.defineProperty(player, 'position', { get: () => position, configurable: true });
  swipe(lanes(), 10, 100, 250);
  const items = () => takeMenu(clips()[0]!).flatMap((item) => (typeof item === 'object' && 'label' in item ? [item] : []));
  const pick = (label: string) => items().find((item) => item.label === label)!.run();
  // Outside the takes there is no join to mean.
  expect(items().some((item) => item.label === 'Move the join to the playhead')).toBe(false);
  position = 2.2;
  pick('Move the join to the playhead');
  expect(parts()).toEqual([[2, 0], [1, 1], [2, 2.2]]);
  expect(items().find((item) => item.checked && item.label.endsWith('ms'))!.label).toBe('10 ms');
  pick('50 ms');
  expect(clips().map((r) => +r.fadeIn.toFixed(3))).toEqual([0, 0.01, 0.05]);
  studio().undo();
  studio().undo();
  expect(parts()).toEqual([[2, 0], [1, 1], [2, 2.5]]);
});

test('the chosen track stays where it is on screen when all automation lanes open and close', () => {
  studio().open(Array.from({ length: 12 }, (_, i) => ({ ...newTrack('audio', `T${i}`), id: `t${i}` })).reduce(addTrack, newProject()));
  studio().selectTrack('t9');
  const place = () => { const v = useView.getState(); return viewRows(studio().project, v).find((r) => r.type === 'track' && r.track.id === 't9')!.y - v.scrollY; };
  useView.setState({ automation: false, height: 400, scrollY: 0 });
  useView.setState({ scrollY: place() - 100 });
  const off = useView.subscribe(stayWithTrack);
  useView.setState({ automation: true });
  expect(place()).toBe(100);
  useView.setState({ automation: false });
  expect(place()).toBe(100);
  // Only the end of its open lanes is in sight: closed, the track itself is.
  useView.setState({ automation: true });
  const row = viewRows(studio().project, useView.getState()).find((r) => r.type === 'track' && r.track.id === 't9')!;
  useView.setState({ scrollY: row.y + row.height - 5 });
  useView.setState({ automation: false });
  expect(place()).toBe(0);
  off();
});

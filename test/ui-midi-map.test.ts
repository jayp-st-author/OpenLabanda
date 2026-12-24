import { beforeEach, expect, it } from 'vitest';
import { addTrack, newTrack, updateTrack } from '../src/model/ops.ts';
import { effectById } from '../src/effects/registry.ts';
import { studio, ui } from './ui-kit.ts';

type Map_ = typeof import('../src/ui/midi-map.ts');
let m: Map_;
let instrumentOf: typeof import('../src/ui/dock/shared.tsx').instrumentOf;
let input: typeof import('../src/ui/midi-input.ts');
const cc = (n: number, v: number) => input.controller.control(n, v / 127, 1);
const track = (i: number) => studio().project!.tracks[i]!;

beforeEach(async () => {
  input = await import('../src/ui/midi-input.ts');
  m = await import('../src/ui/midi-map.ts');
  ({ instrumentOf } = await import('../src/ui/dock/shared.tsx'));
  m.forgetAll();
});
const map = (midi: string, n: number) => { m.choose(m.placeOf(midi)!); cc(n, 0); };

it('picks a fader up without a jump and makes one undo step of the sweep', () => {
  map(`track/${track(0).id}/volume`, 21);
  expect(localStorage.getItem(input.MAP_KEY)).toBe('{"track:1:volume":"cc:21:1"}');
  const steps = studio().past.length;
  for (const v of [10, 40, 60]) cc(21, v);
  expect(track(0).volume).toBe(1);
  // 0 dB is at about 101 of 127.
  for (const v of [90, 105, 110, 120, 127]) cc(21, v);
  expect(track(0).volume).toBeCloseTo(2);
  expect(studio().past.length).toBe(steps + 1);
  ui.actions.undo();
  expect(track(0).volume).toBe(1);
});

it('means the same place in another song and leaves a song without it alone', () => {
  map(`track/${track(2).id}/pan`, 5);
  studio().edit('Remove tracks', (p) => ({ ...p, tracks: p.tracks.slice(0, 2) }));
  cc(5, 64);
  studio().edit('Add track', (p) => addTrack(p, newTrack('audio', 'New')));
  cc(5, 64); cc(5, 0);
  expect(track(2).pan).toBe(-1);
  expect(track(0).pan).toBe(0);
});

it('moves settings of the chosen track\'s effects, sends, the instrument and the master', () => {
  const keys = track(2);
  const effect = { id: 'fx1', type: 'studio-reverb', bypass: false, params: {} };
  studio().edit('Set up', (p) => updateTrack({ ...p, buses: [{ id: 'b', name: 'Room', returnLevel: 1, effects: [] }] }, keys.id, (t) => ({ ...t, effects: [effect] })));
  studio().selectTrack(keys.id);
  const setting = effectById('studio-reverb')!.params.find((d) => d.type === 'number')!.key;
  const sound = instrumentOf(track(2)).params.find((d) => d.type === 'number')!.key;
  const places = [`fx/fx1/${setting}`, `track/${keys.id}/send/b`, 'bus/b/return', 'master', 'fxMix', `sound/${sound}`];
  places.forEach((midi, i) => {
    map(midi, 30 + i);
    for (const v of [127, 0, 127]) cc(30 + i, v);
    const control = m.controlAt(m.placeOf(midi)!)!;
    expect([midi, control.value]).toEqual([midi, control.max]);
  });
  expect(track(2).effects[0]!.params[setting]).toBeDefined();
  expect(track(2).sends).toEqual([{ busId: 'b', level: 2 }]);
});

it('writes automation while it is armed and the song plays, like a drag', () => {
  map(`track/${track(0).id}/pan`, 7);
  ui.session.useView.setState({ armedAutomation: new Set([track(0).id]) });
  ui.session.useTransportState.setState({ playing: true });
  for (const v of [64, 90, 127]) cc(7, v);
  ui.session.useTransportState.setState({ playing: false });
  ui.session.useView.setState({ armedAutomation: new Set() });
  expect(track(0).automation.pan?.length).toBeGreaterThan(0);
});

it('presses buttons with notes and controllers, once per press', () => {
  m.choose('track:2:mute');
  expect(input.controller.note(36, 1)).toBe(true);
  expect(track(1).muted).toBe(false);
  expect(input.controller.note(36, 1)).toBe(true);
  expect(track(1).muted).toBe(true);
  expect(input.controller.note(37, 1)).toBe(false);
  m.choose('loop');
  cc(50, 127);
  const { enabled } = studio().project!.loop;
  cc(50, 127); cc(50, 0);
  expect(studio().project!.loop.enabled).toBe(!enabled);
  // Choosing a mapped control again takes the mapping away.
  m.choose('loop');
  expect(m.useMap.getState().map).toEqual({ 'track:2:mute': 'note:36:1' });
});

it('makes one step of two knobs turned together, and a new one after a rest', async () => {
  map(`track/${track(0).id}/volume`, 21);
  map(`track/${track(1).id}/pan`, 22);
  const steps = studio().past.length;
  for (let i = 0; i < 400; i++) { cc(21, i % 128); cc(22, (i + 40) % 128); }
  expect(studio().past.length).toBe(steps + 1);
  await new Promise((done) => { setTimeout(done, 800); });
  cc(21, 20); cc(21, 127);
  expect(studio().past.length).toBe(steps + 2);
  ui.actions.undo(); ui.actions.undo();
  expect([track(0).volume, track(1).pan]).toEqual([1, 0]);
});

it('turns an endless knob in steps from where the control is, for both kinds there are', () => {
  for (const [up, down] of [[1, 127], [65, 63]] as const) {
    const place = `track:1:volume`;
    m.choose(place);
    for (const v of [up, up, down]) cc(21, v);
    expect(m.sourceName(m.useMap.getState().map[place]!)).toBe('CC 21');
    const before = track(0).volume;
    cc(21, down);
    expect(track(0).volume).toBeLessThan(before);
    expect(track(0).volume).toBeGreaterThan(before * 0.95);
    cc(21, up);
    expect(track(0).volume).toBeCloseTo(before);
    m.forgetAll();
  }
});

it('takes a slow fader near its end for a fader', () => {
  m.choose('track:1:volume');
  for (const v of [2, 3, 4, 5]) cc(21, v);
  expect(m.useMap.getState().waiting).toBe('track:1:volume');
  for (const v of [6, 7, 8]) cc(21, v);
  expect(m.useMap.getState().map).toEqual({ 'track:1:volume': 'cc:21:1' });
});

it('tells two controllers with the same numbers apart, and still knows mappings without a name', () => {
  const from = (device: string, v: number) => input.controller.control(9, v / 127, 1, device);
  m.choose('track:1:pan'); from('Left: hand', 0);
  m.choose('track:2:pan'); from('Right hand', 0);
  for (const v of [0, 127]) from('Right hand', v);
  expect([track(0).pan, track(1).pan]).toEqual([0, 1]);
  for (const v of [0, 127]) from('Left: hand', v);
  expect(track(0).pan).toBe(1);
  m.useMap.setState({ map: { 'track:2:pan': 'cc:9:1' } });
  for (const v of [127, 0]) from('Any', v);
  expect(track(1).pan).toBe(-1);
});

it('says what every mapped control listens to', () => {
  expect(m.sourceName('cc:21:1:Launch Control')).toBe('CC 21');
  expect(m.sourceName('note:36:10')).toBe('Note 36 ch 10');
});

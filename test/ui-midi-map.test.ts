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

it('says what every mapped control listens to', () => {
  expect(m.sourceName('cc:21:1')).toBe('CC 21');
  expect(m.sourceName('note:36:10')).toBe('Note 36 ch 10');
});

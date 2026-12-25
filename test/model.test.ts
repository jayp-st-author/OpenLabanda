import { beforeEach, describe, expect, test } from 'vitest';
import * as ops from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { Effect, Project, Region, Track } from '../src/model/types.ts';
import { lane } from '../src/model/types.ts';

/** Where in the content a region is at a timeline moment: the definition of "sounds the same". */
function contentAt(regions: Region[], time: number): number | null {
  const r = regions.find((x) => time >= x.start && time < x.start + x.duration);
  if (!r) return null;
  const into = r.loopLength ? (time - r.start) % r.loopLength : time - r.start;
  return r.offset + into * (r.type === 'audio' ? r.playbackRate : 1);
}

function song(region: Partial<Region> = {}): { p: Project; id: string; track: string } {
  const track = ops.newTrack('audio', 'Vocals');
  const r = { ...ops.newAudioRegion('a', 2, 8, 'Take'), offset: 0.5, ...region } as Region;
  return { p: ops.addRegion(ops.addTrack(ops.newProject(), track), track.id, r), id: r.id, track: track.id };
}

const only = (p: Project) => p.tracks[0]!.regions;

describe('regions', () => {
  test.each([
    ['plain', {}],
    ['sped up', { playbackRate: 1.5 }],
    ['looped', { loopLength: 1.5 }],
    ['looped and slowed', { loopLength: 2.2, playbackRate: 0.8 }],
    ['negative offset', { offset: -1 }],
  ])('splitting a %s clip anywhere changes nothing you hear', (_, extra) => {
    const { p, id } = song(extra);
    for (const at of [2.3, 3.5, 5, 7.77]) {
      const after = only(ops.splitRegions(p, new Set([id]), at));
      expect(after.length).toBeGreaterThan(1);
      for (let t = 2.01; t < 10; t += 0.0937) expect(contentAt(after, t)).toBeCloseTo(contentAt(only(p), t)!, 6);
      expect(after.reduce((n, r) => n + r.duration, 0)).toBeCloseTo(8, 9);
    }
  });

  test('fades stay at the outer edges of a split', () => {
    const { p, id } = song({ fadeIn: 1, fadeOut: 2 });
    const [a, b] = only(ops.splitRegions(p, new Set([id]), 5));
    expect([a!.fadeIn, a!.fadeOut, b!.fadeIn, b!.fadeOut]).toEqual([1, 0, 0, 2]);
  });

  test('splitting outside the clip does nothing at all', () => {
    const { p, id } = song();
    expect(ops.splitRegions(p, new Set([id]), 20)).toBe(p);
  });

  test('trimming the left edge keeps the sound in place', () => {
    const { p } = song({ playbackRate: 2 });
    const r = only(p)[0]!;
    expect(contentAt([ops.trimStart(r, 4)], 6)).toBeCloseTo(contentAt([r], 6)!, 9);
  });

  test('looping, then pulling back, returns the original clip', () => {
    const r = only(song().p)[0]!;
    const looped = ops.loopTo(r, 26);
    expect([looped.loopLength, looped.duration]).toEqual([8, 24]);
    expect(ops.loopTo(looped, 10)).toEqual(r);
  });

  test('moves stop at zero together and only land on matching tracks', () => {
    let { p, id } = song();
    p = ops.addTrack(p, ops.newTrack('instrument', 'Keys'));
    expect(only(ops.moveRegions(p, new Set([id]), -99))[0]!.start).toBe(0);
    expect(ops.moveRegions(p, new Set([id]), 0, 1)).toBe(p);
    p = ops.addTrack(p, ops.newTrack('audio', 'Double'), 1);
    expect(ops.moveRegions(p, new Set([id]), 1, 1).tracks[1]!.regions[0]!.start).toBe(3);
  });
});

describe('imported tracks', () => {
  const imported = () => {
    const s = song();
    const p: Project = { ...s.p, assets: { render: { id: 'render', name: 'Vocals', kind: 'audio' as const, ext: 'wav', duration: 14 } } };
    return { ...s, p: ops.withOriginals(ops.updateTrack(p, s.track, { playback: 'exact', exact: { assetId: 'render' } })) };
  };

  test('mixing keeps the exact sound, and so do clips; editing what they go through does not', () => {
    const { p, id, track } = imported();
    expect(ops.updateTrack(p, track, { volume: 0.5 }).tracks[0]!.playback).toBe('exact');
    expect(ops.setAutomation(p, track, lane.volume, [{ time: 0, value: 1 }]).tracks[0]!.playback).toBe('exact');
    const moved = ops.moveRegions(p, new Set([id]), 1).tracks[0]!;
    expect([moved.playback, moved.exact]).toEqual(['exact', { assetId: 'render', fx: [], made: { bpm: p.bpm, regions: p.tracks[0]!.regions } }]);
    expect(ops.editTrack(p, track, (t) => ({ ...t, autoPitch: { bypass: false, tonic: 0, scale: [0], strength: 1, mix: 1 } })).tracks[0]!.playback).toBe('editable');
  });

  test('new effects play on top of the render, as long as they come after its own', () => {
    const s = imported();
    const fx = (id: string, bypass = false): Effect => ({ id, type: 'x', bypass, params: { a: 1 } });
    const plain = ops.updateTrack(s.p, s.track, { effects: [fx('one'), fx('off', true), fx('two')], exact: { assetId: 'render' } });
    const p = ops.withOriginals(plain);
    const is = (q: Project) => { const t = q.tracks[0]!; return [t.playback, ...ops.addedTo(t).map((e) => e.id)]; };
    const add = (index?: number) => ops.addEffect(p, s.track, fx('new'), index);
    const at = lane.effect('new', 'a'), line = [{ time: 0, value: 1 }];
    expect(ops.soundSignature(p)).toBe(ops.soundSignature(plain));
    expect([p, add(), add(2), add(0)].map(is)).toEqual([['exact', 'off'], ['exact', 'off', 'new'], ['editable'], ['editable']]);
    expect(is(ops.setAutomation(ops.updateEffect(add(), s.track, 'new', { params: { a: 2 } }), s.track, at, line))).toEqual(['exact', 'off', 'new']);
    expect(is(ops.removeEffect(add(), s.track, 'new'))).toEqual(['exact', 'off']);
    expect(ops.soundSignature(ops.removeEffect(add(), s.track, 'new'))).toBe(ops.soundSignature(p));
    // One that was off makes no difference until it is turned on, and that has to be behind the others.
    expect(is(ops.updateEffect(p, s.track, 'off', { params: {} }))).toEqual(['exact', 'off']);
    expect(is(ops.updateEffect(p, s.track, 'off', { bypass: false }))).toEqual(['editable']);
    expect(is(ops.updateEffect(ops.moveEffect(p, s.track, 'off', 2), s.track, 'off', { bypass: false }))).toEqual(['exact', 'off']);
    // What is in the render can't be changed any more, and one wet/dry mix can't take part of it back.
    const others = [
      ops.updateEffect(add(), s.track, 'one', { params: { a: 2 } }), ops.updateEffect(add(), s.track, 'two', { bypass: true }), ops.removeEffect(add(), s.track, 'one'),
      ops.setAutomation(p, s.track, lane.effect('one', 'a'), line), ops.editTrack(add(), s.track, (t) => ({ ...t, fxMix: 0.5 })), ops.setAutomation(add(), s.track, lane.fxMix, line),
    ];
    expect(others.map((q) => q.tracks[0]!.playback)).toEqual(others.map(() => 'editable'));
    const half = ops.withOriginals(ops.updateTrack(plain, s.track, { fxMix: 0.5 }));
    expect([is(ops.addEffect(half, s.track, fx('new', true))), is(ops.addEffect(half, s.track, fx('new')))]).toEqual([['exact', 'off', 'new'], ['editable']]);
    // Without effects in the render, it is that of the new ones.
    const mixed = ops.setAutomation(ops.editTrack(ops.addEffect(s.p, s.track, fx('new')), s.track, (t) => ({ ...t, fxMix: 0.5 })), s.track, lane.fxMix, line);
    expect([is(mixed), ops.mixesAdded(mixed.tracks[0]!)]).toEqual([['exact', 'new'], true]);

    const copy = ops.duplicateTrack(add(), s.track).tracks[1]!;
    expect(ops.layers(copy)!.inside.map((e) => copy.effects.indexOf(e))).toEqual([0, 2]);
    const clips = ops.renderToClips(ops.setAutomation(add(), s.track, at, line), s.track).tracks[0]!;
    expect([clips.effects.map((e) => e.id), Object.keys(clips.automation)]).toEqual([['off', 'new'], [at]]);
    expect(ops.addedTo({ ...clips, playback: 'exact' }).map((e) => e.id)).toEqual(['off', 'new']);

    // After another chain was chosen in Editable, Exact is the render alone, and the next change to the effects makes it Editable again.
    const swapped = (change: Partial<Track>) => ops.setPlayback(ops.updateTrack(add(), s.track, { playback: 'editable', ...change }), s.track, 'exact');
    const exact = [swapped({}), swapped({ effects: [fx('other')] }), swapped({ effects: [fx('new'), fx('one'), fx('two')] }), swapped({ fxMix: 0.5 })];
    expect(exact.map(is)).toEqual([['exact', 'off', 'new'], ['exact'], ['exact'], ['exact']]);
    expect(is(ops.addEffect(exact[1]!, s.track, fx('more')))).toEqual(['editable']);
    expect(ops.moveRegions(exact[1]!, new Set([s.id]), 1).tracks[0]!.playback).toBe('exact');
    // A song from before renders knew their effects. The untouched one tells, where a track plays our own sound.
    const old: Project = { ...ops.updateTrack(add(), s.track, { playback: 'editable', exact: { assetId: 'render' } }), exactMix: { assetId: 'render', delay: 0, signature: '', masterVolume: 1, untouched: plain } };
    expect(is(ops.setPlayback(ops.withOriginals(old), s.track, 'exact'))).toEqual(['exact', 'off', 'new']);
  });

  test('turning the render into clips covers all of it, seamlessly', () => {
    const { p, track } = imported();
    const t = ops.renderToClips(p, track).tracks[0]!;
    expect(t.playback).toBe('editable');
    expect(t.regions.map((r) => [r.start, r.offset, r.duration])).toEqual([[0, 0, 2], [2, 2, 12]]);
  });
});

test('a tempo change keeps notes on their beats and comes back without drift', () => {
  const t = ops.newTrack('instrument', 'Keys');
  const r = ops.newMidiRegion(4, 4, [{ start: 1, duration: 0.5, pitch: 60, velocity: 0.8 }]);
  const p = ops.addRegion(ops.addTrack(ops.newProject(), t), t.id, r);
  const slow = ops.setTempo(p, 60);
  const moved = only(slow)[0]!;
  expect([moved.start, moved.duration, moved.type === 'midi' && moved.notes[0]!.start]).toEqual([8, 8, 2]);
  const back = only(ops.setTempo(ops.setTempo(p, 87.5), 120))[0]!;
  expect(back.start).toBeCloseTo(4, 12);
});

test('6/8 bars last three quarter notes', () => {
  expect(ops.barLength({ ...ops.newProject(), bpm: 120, timeSignature: [6, 8] })).toBe(1.5);
});

test('notes: quantize, swing, legato, humanize', () => {
  const n = (start: number, pitch = 60) => ({ start, duration: 0.1, pitch, velocity: 0.5 });
  expect(ops.quantize([n(0.24), n(0.51)], 0.25).map((x) => x.start)).toEqual([0.25, 0.5]);
  expect(ops.quantize([n(0.2)], 0.25, 0.5)[0]!.start).toBeCloseTo(0.225);
  expect(ops.quantize([n(0.25)], 0.25, 1, 1)[0]!.start).toBeCloseTo(0.25 + 0.25 / 3);
  expect(ops.legato([n(0), n(0, 64), n(1), n(3)]).map((x) => x.duration)).toEqual([1, 1, 2, 0.1]);
  expect(ops.humanize([n(0)], 0.05, 0.9, () => 0)[0]).toMatchObject({ start: 0, velocity: 0.01 });
});

test('automation holds at the ends and is straight between points', () => {
  const pts = [{ time: 1, value: 0 }, { time: 3, value: 1 }];
  expect([0, 1, 2, 3, 9].map((t) => ops.automationAt(pts, t))).toEqual([0, 0, 0.5, 1, 1]);
  expect(ops.automationAt([], 1)).toBeUndefined();
});

test('volume moves evenly on the fader, whose gain is its place squared', () => {
  const at = (key: string, a: [number, number], b: [number, number], time: number) => (
    ops.automationAt(ops.straightPoints(key, [a, b].map(([t, value]) => ({ time: t, value }))), time)!
  );
  // Where a mix made by BandLab was measured: a fade out over four seconds, and a fade in.
  for (const [time, straight, measured] of [[15.459, 0.514, 0.257], [14.463, 0.771, 0.5786]] as const) {
    expect(at('pan', [13.467, 1.0285], [17.452, 0], time)).toBeCloseTo(straight, 2);
    expect(at('volume', [13.467, 1.0285], [17.452, 0], time)).toBeCloseTo(measured, 2);
    expect(at('send:b', [13.467, 1.0285], [17.452, 0], time)).toBeCloseTo(measured, 2);
  }
  for (const u of [0.1, 0.3, 0.77]) expect(at('volume', [2, 0.04], [6, 1], 2 + 4 * u)).toBeCloseTo((0.2 + 0.8 * u) ** 2, 4);
  // A jump stays a jump, and the points that were set stay as they are.
  const jump = [{ time: 0, value: 1 }, { time: 1, value: 1 }, { time: 1, value: 0 }, { time: 2, value: 0 }];
  expect(ops.straightPoints('volume', jump)).toEqual(jump);
  expect(ops.straightPoints('volume', jump)).toBe(ops.straightPoints('volume', jump));
});

test('a duplicated track owns its effects and their automation', () => {
  const s = song();
  let p = ops.addEffect(s.p, s.track, { id: 'e1', type: 'delay', bypass: false, params: {} });
  p = ops.duplicateTrack(ops.setAutomation(p, s.track, lane.effect('e1', 'mix'), [{ time: 0, value: 1 }]), s.track);
  const copy = p.tracks[1]!;
  expect(copy.effects[0]!.id).not.toBe('e1');
  expect(Object.keys(copy.automation)).toEqual([lane.effect(copy.effects[0]!.id, 'mix')]);
});

describe('undo', () => {
  beforeEach(() => useStudio.getState().open(ops.newProject()));
  const s = () => useStudio.getState();

  test('one drag is one step, and undo then redo lands on the same song', () => {
    const start = s().project;
    for (const v of [0.9, 0.8, 0.7]) s().edit('Master volume', (p) => ({ ...p, masterVolume: v }), 'master');
    s().endGesture();
    s().edit('Master volume', (p) => ({ ...p, masterVolume: 0.2 }), 'master');
    expect(s().past.length).toBe(2);
    const end = s().project;
    s().undo();
    expect(s().project.masterVolume).toBe(0.7);
    s().undo();
    expect(s().project).toBe(start);
    s().redo();
    s().redo();
    expect(s().project).toBe(end);
  });

  test('an edit that changes nothing leaves no step', () => {
    s().edit('Nothing', (p) => p);
    expect(s().past.length).toBe(0);
    expect(s().dirty).toBe(false);
  });
});

describe('the original app\'s finished mix', () => {
  const imported = (): Project => {
    const { p, track } = song();
    const q = ops.addTrack(ops.updateTrack(p, track, { effects: [{ id: 'e', type: 'gain', bypass: false, params: { gain: 1 } }] }), ops.newTrack('audio', 'Empty'));
    return { ...q, exactMix: { assetId: 'mix', delay: 0, signature: ops.soundSignature(q), masterVolume: 1 } };
  };

  test('stays in use while nothing audible changes', () => {
    const p = imported();
    const id = p.tracks[0]!.id;
    const same: Project[] = [
      p, structuredClone(p), { ...p, name: 'Other', masterVolume: 0.2, notes: 'x' },
      ops.updateTrack(p, id, { name: 'Lead', color: '#000000', groupId: 'g' }),
      { ...p, timeSignature: [3, 4] }, { ...p, buses: [{ id: 'b', name: 'Unused', returnLevel: 1, effects: [] }] },
      ops.moveTrack(p, id, 1), ops.addTrack(p, ops.newTrack('audio', 'New and empty')), ops.removeTracks(p, new Set([p.tracks[1]!.id])),
    ];
    for (const q of same) expect(ops.usableMix(q)).toBe(q.exactMix);
  });

  test('the signature of a given song never changes, because saved songs rely on it', () => {
    const region = { ...ops.newAudioRegion('a', 1, 2, 'Take'), id: 'r' };
    const track = { ...ops.newTrack('audio', 'Lead'), id: 't', regions: [region], sends: [{ busId: 'b', level: 0.5 }], automation: { volume: [{ time: 0, value: 1 }] } };
    const p: Project = { ...ops.newProject('Song'), bpm: 93, mastering: ops.newMastering('warm'), tracks: [track], buses: [{ id: 'b', name: 'Bus', returnLevel: 1, effects: [] }] };
    expect(ops.soundSignature(p)).toMatchInlineSnapshot(`"1nk3uev-2fwx3b-gi"`);
  });

  test('steps aside for anything audible, and returns when that is undone', () => {
    useStudio.getState().open(imported());
    const s = () => useStudio.getState();
    const [track, region] = [s().project.tracks[0]!.id, s().project.tracks[0]!.regions[0]!.id];
    const edits: ((p: Project) => Project)[] = [
      (p) => ops.updateTrack(p, track, { volume: 0.5 }), (p) => ops.updateTrack(p, track, { muted: true }), (p) => ops.updateTrack(p, track, { solo: true }),
      (p) => ops.moveRegions(p, new Set([region]), 1), (p) => ops.updateEffect(p, track, 'e', { bypass: true }), (p) => ops.setTempo(p, 100),
      (p) => ops.setAutomation(p, track, lane.pan, [{ time: 0, value: 1 }]), (p) => ({ ...p, mastering: ops.newMastering('loud') }),
      (p) => ops.addTrack(p, { ...p.tracks[0]!, id: 'copy' }),
      // An effect setting that happens to be called what a track's colour is called.
      (p) => ops.updateEffect(p, track, 'e', { params: { gain: 1, color: 0.5 } }),
      (p) => ops.updateTrack({ ...p, buses: [{ id: 'b', name: 'Reverb', returnLevel: 1, effects: [] }] }, track, { sends: [{ busId: 'b', level: 0.5 }] }),
    ];
    for (const change of edits) {
      s().edit('Change', change);
      expect(ops.usableMix(s().project)).toBeNull();
      s().undo();
      expect(ops.usableMix(s().project)).not.toBeNull();
    }
  });
});

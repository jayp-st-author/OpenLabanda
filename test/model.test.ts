import { beforeEach, describe, expect, test } from 'vitest';
import * as ops from '../src/model/ops.ts';
import { useStudio } from '../src/model/store.ts';
import type { AudioRegion, Chain, Effect, Project, Region, Track } from '../src/model/types.ts';
import { lane } from '../src/model/types.ts';

/** Where in the content a region is at a timeline moment: the definition of "sounds the same". */
function contentAt(regions: Region[], time: number): number | null {
  const r = regions.find((x) => time >= x.start && time < x.start + x.duration);
  if (!r) return null;
  const into = r.loopLength ? (time - r.start + (r.loopPhase ?? 0)) % r.loopLength : time - r.start;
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
    // Between its own, nothing is on top: the whole chain is heard against the old one.
    expect([p, add(), add(2), add(0)].map(is)).toEqual([['exact', 'off'], ['exact', 'off', 'new'], ['exact'], ['exact']]);
    expect([p, add(), add(2), add(0)].map((q) => ops.isGuided(q.tracks[0]!))).toEqual([false, false, true, true]);
    expect(is(ops.setAutomation(ops.updateEffect(add(), s.track, 'new', { params: { a: 2 } }), s.track, at, line))).toEqual(['exact', 'off', 'new']);
    expect(is(ops.removeEffect(add(), s.track, 'new'))).toEqual(['exact', 'off']);
    expect(ops.soundSignature(ops.removeEffect(add(), s.track, 'new'))).toBe(ops.soundSignature(p));
    // One that was off makes no difference until it is turned on, and that has to be behind the others.
    expect(is(ops.updateEffect(p, s.track, 'off', { params: {} }))).toEqual(['exact', 'off']);
    const between = ops.updateEffect(p, s.track, 'off', { bypass: false }).tracks[0]!;
    expect([between.playback, ops.isGuided(between), ops.addedTo(between)]).toEqual(['exact', true, []]);
    expect(is(ops.updateEffect(ops.moveEffect(p, s.track, 'off', 2), s.track, 'off', { bypass: false }))).toEqual(['exact', 'off']);
    // What is in the render can be changed too, and the wet/dry mix of all: that is heard as the difference to what it was.
    const others = [
      ops.updateEffect(add(), s.track, 'one', { params: { a: 2 } }), ops.updateEffect(add(), s.track, 'two', { bypass: true }), ops.removeEffect(add(), s.track, 'one'),
      ops.setAutomation(p, s.track, lane.effect('one', 'a'), line), ops.editTrack(add(), s.track, (t) => ({ ...t, fxMix: 0.5 })), ops.setAutomation(add(), s.track, lane.fxMix, line),
    ];
    expect(others.map((q) => [q.tracks[0]!.playback, ops.isGuided(q.tracks[0]!), ops.addedTo(q.tracks[0]!).length > 0])).toEqual(
      [[true, true], [true, true], [true, true], [true, true], [true, false], [true, false]].map((x) => ['exact', ...x]),
    );
    // Where nobody knows how they were set, a change to them still makes all of it ours.
    const unknown = ops.updateTrack(p, s.track, (t) => ({ ...t, exact: { ...t.exact!, was: undefined } }));
    expect([is(ops.updateEffect(unknown, s.track, 'one', { params: { a: 2 } })), is(ops.addEffect(unknown, s.track, fx('new'), 0))]).toEqual([['editable'], ['editable']]);
    const half = ops.withOriginals(ops.updateTrack(plain, s.track, { fxMix: 0.5 }));
    expect([is(ops.addEffect(half, s.track, fx('new', true))), is(ops.addEffect(half, s.track, fx('new')))]).toEqual([['exact', 'off', 'new'], ['exact']]);
    // Without effects in the render, it is that of the new ones.
    const mixed = ops.setAutomation(ops.editTrack(ops.addEffect(s.p, s.track, fx('new')), s.track, (t) => ({ ...t, fxMix: 0.5 })), s.track, lane.fxMix, line);
    expect([is(mixed), ops.mixesAdded(mixed.tracks[0]!)]).toEqual([['exact', 'new'], true]);

    const copy = ops.duplicateTrack(add(), s.track).tracks[1]!;
    expect(ops.layers(copy)!.inside.map((e) => copy.effects.indexOf(e))).toEqual([0, 2]);
    const clips = ops.renderToClips(ops.setAutomation(add(), s.track, at, line), s.track).tracks[0]!;
    expect([clips.effects.map((e) => e.id), Object.keys(clips.automation)]).toEqual([['off', 'new'], [at]]);
    expect(ops.addedTo({ ...clips, playback: 'exact' }).map((e) => e.id)).toEqual(['off', 'new']);

    // With another chain chosen in Editable, none of the old one is left: the clips play by themselves, and it plays on top of them. From before that was known, Exact is the render
    // alone, and the next change to the effects makes it Editable again.
    const swapped = (change: Partial<Track>, was?: Chain) => (
      ops.setPlayback(ops.updateTrack(add(), s.track, (t) => ({ ...t, playback: 'editable', ...change, exact: { ...t.exact!, was } })), s.track, 'exact')
    );
    const heard = swapped({ effects: [fx('other')] }, p.tracks[0]!.exact!.was).tracks[0]!;
    expect([ops.playsClips(heard), ops.addedTo(heard).map((e) => e.id)]).toEqual([true, ['other']]);
    const exact = [swapped({}), swapped({ effects: [fx('other')] }), swapped({ effects: [fx('new'), fx('one'), fx('two')] }), swapped({ fxMix: 0.5 })];
    expect(exact.map(is)).toEqual([['exact', 'off', 'new'], ['exact'], ['exact'], ['exact']]);
    expect(is(ops.addEffect(exact[1]!, s.track, fx('more')))).toEqual(['editable']);
    expect(ops.moveRegions(exact[1]!, new Set([s.id]), 1).tracks[0]!.playback).toBe('exact');
    // A song from before renders knew their effects. The untouched one tells, where a track plays our own sound.
    const old: Project = { ...ops.updateTrack(add(), s.track, { playback: 'editable', exact: { assetId: 'render' } }), exactMix: { assetId: 'render', delay: 0, signature: '', masterVolume: 1, untouched: plain } };
    expect(is(ops.setPlayback(ops.withOriginals(old), s.track, 'exact'))).toEqual(['exact', 'off', 'new']);
  });

  test('with none of its effects left, a recording plays by itself until one is back', () => {
    const s = imported();
    const fx = (id: string, type = 'x'): Effect => ({ id, type, bypass: false, params: {} });
    const p = ops.withOriginals(ops.updateTrack(s.p, s.track, { effects: [fx('one'), fx('tune', 'octaver')], exact: { assetId: 'render' } }));
    const off = (id: string, q = p, bypass = true) => ops.updateEffect(q, s.track, id, { bypass });
    const state = (q: Project) => { const t = q.tracks[0]!; return t.playback === 'editable' ? 'ours' : ops.layers(t)!.known; };
    const none = off('tune', off('one'));
    expect([off('one'), none, ops.removeEffect(none, s.track, 'one'), ops.addEffect(none, s.track, fx('new')), off('tune', none, false)].map(state)).toEqual(['guided', 'clips', 'clips', 'clips', 'guided']);
    const back = off('one', off('tune', none, false), false);
    expect([state(back), ops.soundSignature(back)]).toEqual(['same', ops.soundSignature(p)]);
    // A clip that is stretched or tuned doesn't sound like the original app's by itself. Nor do notes, and vocal tuning is something left.
    const plain = off('one', ops.withOriginals(ops.updateTrack(s.p, s.track, { effects: [fx('one')], exact: { assetId: 'render' } })));
    const clip = (change: object, q = plain) => ops.editTrack(q, s.track, (t) => ({ ...t, regions: t.regions.map((r, i) => (i ? r : { ...r, ...change }) as Region) }));
    expect([{ playbackRate: 1.1 }, { pitchShift: 2 }, { pitchShift: 2, muted: true }, { gain: 0.5, start: 9 }].map((c) => state(clip(c)))).toEqual(['guided', 'guided', 'clips', 'clips']);
    expect(state(clip({ pitchShift: 2 }, none))).toBe('ours');
    const track = (change: Partial<Track>) => state(ops.updateTrack(plain, s.track, change));
    expect([{ autoPitch: { bypass: false } as Track['autoPitch'] }, { kind: 'instrument' as const }, { regions: [] }].map(track)).toEqual(['guided', 'guided', 'guided']);
  });

  test('a changed effect keeps the render, and taking the change back leaves no trace', () => {
    const s = imported();
    const fx = (id: string, type = 'x', params: Effect['params'] = { a: 1 }): Effect => ({ id, type, bypass: false, params, importedParams: { b: 1 } });
    const line = (value: number) => [{ time: 0, value }, { time: 4, value: 1 }], at = lane.effect('one', 'a');
    const plain = ops.updateTrack(s.p, s.track, { effects: [fx('one'), fx('tune', 'octaver'), fx('two')], fxMix: 0.8, automation: { volume: line(1), [at]: line(0) }, exact: { assetId: 'render' } });
    const p = ops.withOriginals(plain);
    expect(p.tracks[0]!.exact!.was).toEqual({ effects: plain.tracks[0]!.effects.map(({ importedParams: _, ...e }) => e), fxMix: 0.8, automation: { [at]: line(0) } });
    const state = (q: Project) => { const t = q.tracks[0]!; return t.playback === 'editable' ? 'ours' : ops.isGuided(t) ? 'guided' : ops.layers(t)!.known; };
    const set = (id: string, change: Partial<Effect>) => (q: Project) => ops.updateEffect(q, s.track, id, change);
    const track = (change: Partial<Track>) => (q: Project) => ops.editTrack(q, s.track, (t) => ({ ...t, ...change }));
    const back = track({ effects: plain.tracks[0]!.effects, fxMix: 0.8, automation: plain.tracks[0]!.automation });
    const edits = [
      set('one', { params: { a: 2 } }), set('two', { bypass: true }), track({ fxMix: 1 }), (q: Project) => ops.moveEffect(q, s.track, 'one', 2), (q: Project) => ops.removeEffect(q, s.track, 'one'),
      (q: Project) => ops.setAutomation(q, s.track, at, line(0.5)), (q: Project) => ops.setAutomation(q, s.track, at, []), (q: Project) => ops.setAutomation(q, s.track, lane.fxMix, line(0)),
    ];
    for (const edit of edits) {
      const q = edit(p);
      expect([state(q), ops.soundSignature(q) === ops.soundSignature(p)]).toEqual(['guided', false]);
      expect([state(back(q)), ops.soundSignature(back(q))]).toEqual(['same', ops.soundSignature(p)]);
    }
    // No filter makes another pitch, instrument or tuning.
    const others = [set('tune', { params: { a: 2 } }), set('tune', { bypass: true }), (q: Project) => ops.addEffect(q, s.track, fx('new', 'pitch-shifter'), 0), track({ autoPitch: { bypass: false, tonic: 0, scale: [0], strength: 1, mix: 1 } })];
    expect(others.map((edit) => state(edit(p)))).toEqual(others.map(() => 'ours'));
    expect(state(ops.addEffect(ops.withOriginals(ops.updateTrack(plain, s.track, { fxMix: 1 })), s.track, fx('new', 'pitch-shifter')))).toBe('same');
    // A copy goes on by itself, whatever has been removed.
    const copied = ops.duplicateTrack(ops.removeEffect(p, s.track, 'one'), s.track).tracks[1]!;
    expect([ops.isGuided(copied), copied.exact!.was!.effects.some((e) => ['one', 'tune', 'two'].includes(e.id)), Object.keys(copied.exact!.was!.automation)]).toEqual([true, false, [lane.effect(copied.exact!.was!.effects[0]!.id, 'a')]]);
    expect(copied.exact!.fx).toEqual(copied.exact!.was!.effects.map((e) => e.id));

    // Songs from before. Only the untouched song tells what a track that knows its effects had been set to.
    const old = (change: Partial<Track>, untouched = true): Project => ({
      ...ops.updateTrack(p, s.track, (t) => ({ ...t, exact: { ...t.exact!, was: undefined }, ...change })), ...(untouched && { exactMix: { assetId: 'render', delay: 0, signature: '', masterVolume: 1, untouched: plain } }),
    });
    const { effects } = plain.tracks[0]!;
    const louder = [{ ...effects[0]!, params: { a: 5 } }, ...effects.slice(1)];
    const known = (q: Project) => !!ops.withOriginals(q).tracks[0]!.exact!.was;
    expect([old({}), old({ effects: louder, playback: 'editable' }), old({ effects: louder }), old({ fxMix: 1 }), old({}, false)].map(known)).toEqual([true, true, false, false, false]);
    const unheard = old({ effects: louder });
    expect([ops.withOriginals(unheard) === unheard, state(set('two', { bypass: true })(unheard))]).toEqual([true, 'ours']);
    // Too much of it isn't kept, because it travels to others in one message.
    const many = Array.from({ length: ops.MOST_MADE }, (_, i) => ({ time: i, value: 1 }));
    expect(ops.withOriginals(ops.updateTrack(plain, s.track, { automation: { [at]: many } })).tracks[0]!.exact).toMatchObject({ made: {}, fx: ['one', 'tune', 'two'] });
    expect(known(ops.updateTrack(plain, s.track, { automation: { [at]: many } }))).toBe(false);
    // Nor when its clips only come to it later: together with its effects they would be too much to open the song again.
    const half = ops.updateTrack(p, s.track, (t) => ({ ...t, exact: { ...t.exact!, made: undefined, was: { ...t.exact!.was!, automation: { [at]: many.slice(1 + ops.chainWork({ ...t.exact!.was!, automation: {} })) } } } }));
    expect(ops.withOriginals(half).tracks[0]!.exact!.made).toBeUndefined();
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

test('loops and sounds with a tempo stay joined in another tempo, and come back; an original render and recordings are left alone', () => {
  const [first, next] = [{ loopLength: 4, duration: 24 }, { start: 26, inTempo: true }].map((x) => only(song(x).p)[0]!);
  const recording = only(song().p)[0]!;
  const p = { ...ops.newProject(), tracks: [{ ...ops.newTrack('audio', 'Loops'), regions: [first!, next!, recording] }] };
  const fast = ops.setTempo(p, 150);
  const [a, b, c] = only(fast);
  expect(a!.start + a!.duration).toBeCloseTo(b!.start, 9);
  expect([a!.loopLength, b!.duration, c!.duration]).toEqual([expect.closeTo(3.2, 9), expect.closeTo(6.4, 9), 8]);
  expect([ops.hasOwnSpeed(p), ops.hasOwnSpeed({ ...p, tracks: [{ ...p.tracks[0]!, regions: [first!, next!] }] })]).toEqual([true, false]);
  only(ops.setTempo(fast, 120)).forEach((r, i) => {
    for (const key of ['start', 'duration', 'loopLength', 'playbackRate'] as const) expect((r as AudioRegion)[key]).toBeCloseTo((only(p)[i] as AudioRegion)[key], 9);
  });
  const imported = { ...p, tracks: [{ ...p.tracks[0]!, regions: [first!], playback: 'exact' as const, exact: { assetId: 'x', made: { bpm: 120, regions: [first!] } } }] };
  expect([only(ops.setTempo(imported, 150))[0]!.duration, ops.hasOwnSpeed(imported)]).toEqual([24, false]);
});

test('pieces of one recording that meet stay together in another tempo, and come back', () => {
  const family = crypto.randomUUID(), second = `take-${family}-2`;
  const asset = (id: string, takeAt?: number) => ({ id, name: id, kind: 'audio' as const, ext: 'wav', duration: 20, ...(takeAt !== undefined && { takeAt }) });
  const clip = (id: string, start: number, duration: number, offset: number) => ({ ...ops.newAudioRegion(id, start, duration, id), offset });
  const regions = [
    // Two takes with their crossfade, a clip that was cut, the same sound from its beginning, and what is left of the cut one after a gap.
    clip(family, 4, 1.005, 0), clip(second, 4.995, 1, 0.995), clip('c', 10, 1, 0), clip('c', 11, 1, 1), clip('c', 12, 1, 0), clip('c', 14, 1, 4),
  ];
  const p: Project = { ...ops.newProject(), assets: { [family]: asset(family, 0), [second]: asset(second, 0), c: asset('c') }, tracks: [{ ...ops.newTrack('audio', 'Voice'), regions }] };
  const starts = (x: Project) => only(x).map((r) => expect.closeTo(r.start, 9));
  const slow = ops.setTempo(p, 96);
  expect(only(slow).map((r) => r.start)).toEqual([5, 5.995, 12.5, 13.5, 15, 17.5].map((s) => expect.closeTo(s, 9)));
  expect(only(ops.setTempo(ops.setTempo(slow, 151), 120)).map((r) => r.start)).toEqual(starts(p));
  // The clips of an original render move one by one, as before.
  const imported = { ...p, tracks: [{ ...p.tracks[0]!, playback: 'exact' as const, exact: { assetId: 'x', made: { bpm: 120, regions } } }] };
  expect(only(ops.setTempo(imported, 96)).map((r) => r.start)).toEqual(regions.map((r) => expect.closeTo(r.start * 1.25, 9)));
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

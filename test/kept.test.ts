/** Edited tracks of an imported song: what goes on playing the original app's render, and what plays our own sound. */
import { describe, expect, test } from 'vitest';
import { isMeasured, type Left, leftOf, measureLeft } from '../src/engine/added.ts';
import { neededAssets } from '../src/engine/audio-store.ts';
import { borrow } from '../src/engine/borrow.ts';
import { createGraph, hearing, isPlain, projectEnd, realDeps } from '../src/engine/graph.ts';
import { FADE, isPieced, isWhole, levelAt, oursOfNote, ownLevel, piecesOf, playsOurs } from '../src/engine/kept.ts';
import { renderProject } from '../src/engine/offline.ts';
import { describeTrack } from '../src/engine/rest.ts';
import * as ops from '../src/model/ops.ts';
import { lane, type AudioRegion, type Effect, type Id, type MidiRegion, type Project, type Region, type Track } from '../src/model/types.ts';
import { clipOf, regionNotes } from '../src/engine/regions.ts';
import { validateProject } from '../src/storage/validate.ts';
import { audio, audioTrack, midiTrack, noise, song, SR, standIns } from './engine-kit.ts';

const gain = (value = 1): Track['effects'] => [{ id: 'g', type: 'gain', bypass: false, params: { gain: value } }];
/** An effect that rings on; in the mixer of these tests it is a gain as well. */
const rings = (): Track['effects'] => [{ ...gain()[0]!, type: 'studio-reverb' }];
const exact: Partial<Track> = { playback: 'exact', exact: { assetId: 'render' } };
const three = (extra: Partial<Track> = {}) => audioTrack('t', [
  { id: 'a', start: 1, duration: 2, offset: 0 }, { id: 'b', start: 5, duration: 3, offset: 2 }, { id: 'c', start: 15, duration: 3, offset: 5 },
], { effects: rings(), ...exact, ...extra });
const assets = { render: { id: 'render', name: 'R', kind: 'audio' as const, ext: 'wav', duration: 20 }, a: { id: 'a', name: 'A', kind: 'audio' as const, ext: 'wav', duration: 20 } };
const open = (t: Track): Project => ops.withOriginals({ ...song(t), assets });
const edited = (t: Track, change: (p: Project) => Project): Track => change(open(t)).tracks[0]!;
/** [from, to, shift] of each piece. */
const pieces = (t: Track) => piecesOf(t).map((p) => [+p.from.toFixed(4), +p.to.toFixed(4), p.shift === null ? null : +p.shift.toFixed(4)]);
const clip = (id: Id, change: Partial<Region>) => (p: Project) => ops.mapRegions(p, new Set([id]), (r) => ({ ...r, ...change }) as Region);
const end = Infinity;

describe('which sound plays when', () => {
  test('nothing but the render until something is really different', () => {
    const t = three();
    expect(isWhole(t)).toBe(true);
    const cut = edited(t, (p) => ops.splitRegions(p, new Set(['a', 'b', 'c']), 6.2));
    expect([cut.playback, cut.regions.length, pieces(cut)]).toEqual(['exact', 4, [[0, end, 0]]]);
    expect(pieces(edited(cut, clip('c', { start: 16 }))).length).toBe(3);
    const back = edited(edited(t, clip('b', { start: 6 })), clip('b', { start: 5 }));
    expect([isWhole(back), back.exact!.made!.regions === t.regions]).toEqual([true, true]);
    // Stretched and back again, whatever the last digits of its speed and fades are by then.
    for (const [playbackRate, k] of [[1, 1.1], [1, 0.7], [1.0833, 1.1], [0.77, 1.3]] as const) {
      const old = three();
      old.regions[1] = { ...old.regions[1]!, playbackRate, fadeIn: 0.3, fadeOut: 0.7 } as AudioRegion;
      const same = edited(old, (p) => ops.mapRegions(ops.mapRegions(p, new Set(['b']), (r) => ops.stretchTo(r, r.duration * k)), new Set(['b']), (r) => ops.stretchTo(r, 3)));
      expect([isWhole(same), playbackRate !== 1 || (same.regions[1] as AudioRegion).playbackRate === 1]).toEqual([true, true]);
    }
  });

  test('a deleted, muted or trimmed clip only changes its own place, until the effects have rung out', () => {
    const [none, last] = [edited(three(), (p) => ops.removeRegions(p, new Set(['b']))), edited(three(), (p) => ops.removeRegions(p, new Set(['c'])))];
    expect(pieces(none)).toEqual([[0, 5, 0], [5, 15, null], [15, end, 0]]);
    expect(pieces(last)).toEqual([[0, 15, 0], [15, end, null]]);
    expect(pieces(edited(three(), clip('b', { muted: true })))).toEqual(pieces(none));
    expect(pieces(edited(three(), clip('b', { duration: 2 })))).toEqual([[0, 7, 0], [7, 15, null], [15, end, 0]]);
    // The next clip has enough silence before it to go on as it was.
    expect(pieces(edited(three(), (p) => ops.removeRegions(p, new Set(['a']))))).toEqual([[0, 1, 0], [1, 5, null], [5, end, 0]]);
  });

  test('without effects nothing rings', () => {
    expect(pieces(edited(three({ effects: [] }), clip('b', { duration: 2 })))).toEqual([[0, 7, 0], [7, 15, null], [15, end, 0]]);
    const close = audioTrack('t', [{ id: 'a', start: 0, duration: 4 }, { id: 'b', start: 4, duration: 4, offset: 4 }], exact);
    // The render has the old clip right before the next one, so it takes over just after that has begun.
    expect(pieces(edited(close, clip('a', { gain: 0.5 })))).toEqual([[0, 4.01, null], [4.01, end, 0]]);
    // Nor with those that are over at once.
    expect(pieces(edited({ ...close, effects: [{ id: 'c', type: 'chorus', bypass: false, params: {} }] }, clip('a', { gain: 0.5 })))).toEqual([[0, 4.01, null], [4.01, end, 0]]);
    // With others, what rings on into the next clip is ours for a while.
    expect(pieces(edited({ ...close, effects: rings() }, clip('a', { gain: 0.5 })))).toEqual([[0, 7.01, null], [7.01, end, 0]]);
  });

  test('a moved or copied clip takes the render along', () => {
    expect(pieces(edited(three(), clip('b', { start: 10 })))).toEqual([[0, 5, 0], [5, 10, null], [10, 15, 5], [15, end, 0]]);
    const copied = edited(three(), (p) => ops.updateTrack(ops.addRegion(p, 't', { ...p.tracks[0]!.regions[0]!, id: 'd', start: 25 }), 't', { volume: 0.5 }));
    // Up to where the render goes on with another clip.
    expect(pieces(copied)).toEqual([[0, 25, 0], [25, 29, 24], [29, end, null]]);
    // Onto another clip, both go through our effects.
    expect(pieces(edited(three(), clip('a', { start: 6 }))).map((p) => p[2])).toEqual([0, null, 0]);
    // Automation of effects doesn't move along.
    const swept = { automation: { [lane.effect('g', 'gain')]: [{ time: 0, value: 1 }] } };
    expect(pieces(edited(three(swept), clip('b', { start: 10 }))).map((p) => p[2])).toEqual([0, null, 0]);
  });

  test('a clip moved by a hair doesn\'t begin twice', () => {
    const t = edited(three(), clip('b', { start: 5.015 }));
    expect(piecesOf(t).map((p) => [+p.from.toFixed(3), p.shift && +p.shift.toFixed(3), p.gain])).toEqual([[0, 0, undefined], [5, null, 0], [5.015, 0.015, undefined], [15, 0, undefined]]);
  });

  test('clips moved together stay together', () => {
    const rows = audioTrack('t', [0, 1, 2, 3].map((i) => ({ id: `r${i}`, start: 4 + i, duration: 1, offset: i * 3 })), { effects: rings(), ...exact });
    expect(pieces(edited(rows, (p) => ops.moveRegions(p, new Set(['r0', 'r1', 'r2', 'r3']), 8)))).toEqual([[0, 4, 0], [4, 12, null], [12, end, 8]]);
    // One alone still has the end of the clip before it in the render.
    expect(pieces(edited(rows, clip('r2', { start: 20 })))).toEqual([[0, 6, 0], [6, 10, null], [10, 20, 0], [20, end, null]]);
  });

  test('what still rings before a moved clip fades out instead of being cut off', () => {
    const t = edited(three(), clip('c', { start: 8.5 }));
    expect(piecesOf(t).map(({ from, to, shift, tail }) => [from, to, shift, tail])).toEqual([[0, 8.5, 0, 3], [8.5, end, -6.5, undefined]]);
    // Only until the render has something else there.
    const near = edited(three(), (p) => ops.moveRegions(ops.removeRegions(p, new Set(['b'])), new Set(['c']), -11.5));
    expect(piecesOf(near).map((p) => [p.shift, p.tail && +p.tail.toFixed(4)])).toEqual([[0, 1.5], [-11.5, undefined]]);
  });

  test('a changed note is ours with what rings after it, and nothing switches in the middle of another', () => {
    const notes = [0, 1, 2].map((start) => ({ start, duration: 0.5, pitch: 60, velocity: 0.8 }));
    const keys = midiTrack('t', notes, { id: 'a', start: 2 }, exact);
    const t = { ...keys, regions: [...keys.regions, { ...keys.regions[0]!, id: 'b', start: 12 }] };
    const changed = edited(t, clip('a', { notes: notes.map((n, i) => (i === 1 ? { ...n, pitch: 61 } : n)) } as Partial<MidiRegion>));
    expect(pieces(changed)).toEqual([[0, 3, 0], [3, 4, null], [4, end, 0]]);
    // A chord every second, a long note from 4.5 to 6.2, and one from 8.5 to 9.5.
    const long = [...Array.from({ length: 20 }, (_, i) => ({ start: i, duration: 0.9, pitch: 60, velocity: 0.8 })), { start: 4.5, duration: 1.7, pitch: 50, velocity: 0.5 }, { start: 8.5, duration: 1, pitch: 50, velocity: 0.5 }];
    const song20 = midiTrack('t', long.sort((a, b) => a.start - b.start), { id: 'a', start: 0, duration: 20 }, exact);
    const louder = edited(song20, clip('a', { notes: long.map((n) => (n.start === 5 ? { ...n, velocity: 1 } : n)) } as Partial<MidiRegion>));
    expect(pieces(louder)).toEqual([[0, 5, 0], [5, 6, 0], [6, end, 0]]);
    expect(piecesOf(louder).map((p) => p.gain)).toEqual([undefined, 1.1538, undefined]);
    // Cutting a clip in the middle of a note leaves that note whole.
    expect(pieces(edited(t, (p) => ops.splitRegions(p, new Set(['a']), 2.25)))).toEqual([[0, end, 0]]);
    expect(pieces(edited(t, clip('b', { name: 'Chorus', start: 13 })))).toEqual([[0, 12, 0], [12, 13, null], [13, end, 1]]);
  });

  test('changed notes are found elsewhere in the render', () => {
    // Four bars of kick (36) and snare (38), with an open hat (46) at the end of the second.
    const beat = Array.from({ length: 16 }, (_, i) => ({ start: i / 2, duration: 0.1, pitch: i % 2 ? 38 : 36, velocity: 0.8 }));
    const hits = [...beat, { start: 3.75, duration: 0.1, pitch: 46, velocity: 0.5 }].sort((a, b) => a.start - b.start);
    const kit = { ...midiTrack('t', hits, { id: 'a', start: 0, duration: 8 }, exact), kind: 'drums' as const };
    const play = (notes: typeof hits) => edited(kit, clip('a', { notes: notes.toSorted((a, b) => a.start - b.start) } as Partial<MidiRegion>));
    // One more hat, two bars later. There it ended with the next kick.
    const more = play([...hits, { start: 7.75, duration: 0.1, pitch: 46, velocity: 0.5 }]);
    expect([pieces(more), playsOurs(more)]).toEqual([[[0, 7.75, 0], [7.75, 8, 4], [8, end, null]], false]);
    // Without a snare, the kick before it fades out in time, and nothing of ours comes in.
    const less = play(hits.filter((n) => n.start !== 5.5));
    expect(piecesOf(less).map(({ from, to, shift, gain, fade }) => [from, to, shift, gain, fade])).toEqual([[0, 5.5, 0, undefined, 0.2], [5.5, 6, null, 0, undefined], [6, end, 0, undefined, undefined]]);
    expect(playsOurs(less)).toBe(false);
    // Two that never came together play one over the other. The kick has the hat's end in it, so it is quieter than the snare's.
    const both = play([...hits, { start: 7.5, duration: 0.1, pitch: 36, velocity: 0.8 }]);
    expect([pieces(both).filter(([from]) => from === 7.5).map(([, , shift]) => shift! % 1), playsOurs(both)]).toEqual([[0.5, 0], false]);
    // All of it louder is still the same sound, but not the render as it is.
    const loud = edited(kit, clip('a', { gain: 1.5 }));
    expect([piecesOf(loud), isWhole(loud), playsOurs(loud)]).toEqual([[{ from: 0, to: end, shift: 0, gain: 1.5 }], false, false]);
    // What the render has nowhere is ours.
    const other = play([...hits, { start: 7.75, duration: 0.1, pitch: 49, velocity: 0.5 }]);
    expect([pieces(other), playsOurs(other)]).toEqual([[[0, 7.75, 0], [7.75, end, null]], true]);

    const keys = midiTrack('t', [
      { start: 0, duration: 2, pitch: 60, velocity: 0.8 }, { start: 0, duration: 2, pitch: 64, velocity: 0.8 }, { start: 4, duration: 1, pitch: 60, velocity: 0.8 },
      { start: 8, duration: 1, pitch: 64, velocity: 0.4 },
    ], { id: 'a', start: 0, duration: 20 }, exact);
    const add = (...notes: typeof hits) => piecesOf(edited(keys, (p) => clip('a', { notes: [...(keys.regions[0] as MidiRegion).notes, ...notes.map((n) => ({ ...n, id: `${n.start}` }))] } as Partial<MidiRegion>)(p)))
      .filter((p) => p.from >= 12).map(({ from, to, shift, gain, tail }) => [from, to, shift, gain, tail]);
    const note = (start: number, duration: number, pitch: number, velocity = 0.8) => ({ start, duration, pitch, velocity });
    // A chord let go early, a single note of the same kind and louder, and one that nothing is long enough for.
    expect(add(note(12, 0.5, 60), note(12, 0.5, 64), note(16, 1, 64, 0.6))).toEqual([[12, 12.5, 12, undefined, 0.05], [12.5, 16, null, 0, undefined], [16, end, 8, 1.5, undefined]]);
    expect(add(note(12, 1, 64, 0.6), note(14, 3, 60), note(18, 1, 60))).toEqual([[12, 14, 4, 1.5, 1], [14, 18, null, undefined, 3], [18, 22, 14, undefined, undefined], [22, end, null, 0, undefined]]);
    // Right after a loud chord, a note has more of that chord in it than of itself.
    const after = (end: number) => {
      const old = [{ from: 0, to: end, pitch: 48, level: 0.8 }, { from: 0, to: end, pitch: 55, level: 0.8 }, { from: 1, to: 1.5, pitch: 60, level: 0.5 }];
      return borrow([{ from: 0, to: 8, shift: 0 }, { from: 8, to: Infinity, shift: null }], [...old, { from: 8, to: 8.5, pitch: 60, level: 0.5 }], old).find((p) => p.from === 8)!.shift;
    };
    expect([after(0.95), after(0.5)]).toEqual([null, 7]);
  });

  test('at another tempo, clips and notes take their part of the render along', () => {
    const tempo = (bpm: number) => (p: Project) => ops.setTempo(p, bpm);
    expect(pieces(edited(three(), tempo(60)))).toEqual([[0, 1, 0], [1, 2, null], [2, 6, 1], [6, 10, null], [10, 20, 5], [20, 30, null], [30, end, 15]]);
    // Stretched, they are nothing that is in the render. Back at the old tempo they are again.
    expect([ops.setTempo(open(three()), 60, true), ops.setTempo(ops.setTempo(open(three()), 77), 120), ops.setTempo(ops.setTempo(open(three()), 60, true), 120, true)].map((p) => [p.tracks[0]!.playback, p.tracks[0]!.exact!.tempo, isWhole(p.tracks[0]!)])).toEqual([['editable', 60, false], ['exact', undefined, true], ['exact', undefined, true]]);
    const line = (kind: 'instrument' | 'drums', length: number) => ({ ...midiTrack('t', Array.from({ length: 16 }, (_, i) => ({ start: i, duration: length, pitch: 60 + (i % 3), velocity: 0.5 })), { id: 'a', start: 0, duration: 16 }, exact), kind });
    const oursAt = (t: Track, bpm: number) => piecesOf(edited(t, tempo(bpm))).filter((p) => p.shift === null && p.gain !== 0).length;
    // Drums and faster songs find everything. Slower ones do as long as no note has to end much early, and otherwise all of it is ours.
    expect([oursAt(line('drums', 0.1), 60), oursAt(line('drums', 0.1), 150), oursAt(line('instrument', 0.9), 150), oursAt(line('instrument', 0.9), 110)]).toEqual([0, 0, 0, 0]);
    expect(pieces(edited(line('instrument', 0.9), tempo(80)))).toEqual([[0, end, null]]);
    // A longer note at the same tempo is one the render doesn't have.
    expect(playsOurs(edited(line('instrument', 0.5), clip('a', { notes: [{ start: 3, duration: 0.6, pitch: 60, velocity: 0.5 }] } as Partial<MidiRegion>)))).toBe(true);
    // A song from before tracks knew this learns it when it is opened.
    const slow = ops.setTempo(open(line('drums', 0.1)), 60);
    const old = ops.updateTrack(slow, 't', (t) => ({ ...t, exact: { ...t.exact!, tempo: undefined } }));
    expect([validateProject(structuredClone(slow)).tracks[0]!.exact!.tempo, ops.withOriginals(old).tracks[0]!.exact!.tempo, ops.withOriginals(slow) === slow]).toEqual([60, 60, true]);
  });

  test('there and back again, a tempo change leaves the finished mix as it was', () => {
    const notes = midiTrack('n', [{ start: 0.1, duration: 0.3, pitch: 60, velocity: 0.5 }, { start: 1.7, duration: 0.3, pitch: 62, velocity: 0.5 }], { id: 'x', start: 0.1, duration: 3 }, exact);
    const clips = three({ id: 'c', automation: { volume: [{ time: 0.7, value: 1 }, { time: 3.3, value: 0.5 }] } });
    const plain = { ...song(clips, notes), assets };
    const p = ops.withOriginals({ ...plain, exactMix: { assetId: 'a', delay: 0, signature: ops.soundSignature(plain), masterVolume: 1, untouched: plain } });
    expect(ops.usableMix(p)).not.toBeNull();
    for (const way of [[77], [100, 93.7, 61, 145]]) {
      const away = way.reduce((x, bpm) => ops.setTempo(x, bpm), p);
      expect(ops.usableMix(away)).toBeNull();
      const back = ops.setTempo(away, 120);
      expect([ops.usableMix(back) !== null, back.tracks.map(isWhole)]).toEqual([true, [true, true]]);
      // What was changed on the way stays changed.
      const named = ops.setTempo(ops.mapRegions(away, new Set(['x']), (r) => ({ ...r, start: r.start * 2 })), 120).tracks[1]!.regions[0]!;
      expect(named.start).toBeCloseTo(0.2, 9);
    }
    // A song frozen at another tempo before tracks knew theirs still has its frozen sound.
    const t = ops.setTempo(p, 60).tracks[0]!;
    expect(ops.fingerprint(p, t)).toBe(ops.fingerprint(p, { ...t, exact: { ...t.exact!, tempo: undefined } }));
  });

  test('what is still sounding goes on where notes around it change', () => {
    const hit = (start: number, pitch: number, duration = 0.1, velocity = 0.8) => ({ start, duration, pitch, velocity });
    const change = (kind: 'drums' | 'instrument', was: ReturnType<typeof hit>[], now: ReturnType<typeof hit>[]) => {
      const sorted = (x: typeof was) => x.toSorted((a, b) => a.start - b.start);
      return edited({ ...midiTrack('t', sorted(was), { id: 'a', start: 0, duration: 20 }, exact), kind }, clip('a', { notes: sorted(now) } as Partial<MidiRegion>));
    };
    const told = (t: Track) => piecesOf(t).map((p) => [p.from, p.to, p.shift ?? (p.gain === 0 ? 'silence' : 'ours'), p.tail]);

    // A long note under a melody: with one note of that gone, the long one goes on, and nothing of the other is heard.
    // Ours lets go of it at once where the render has it again, or it would be heard twice.
    const [drone, melody] = [hit(0, 40, 16), Array.from({ length: 16 }, (_, i) => hit(i, 60 + i, 0.5))];
    const without = change('instrument', [drone, ...melody], [drone, ...melody.filter((n) => n.start !== 8)]);
    expect(told(without)).toEqual([[0, 8, 0, undefined], [8, 9, 'ours', 0.05], [9, end, 0, undefined]]);
    expect([oursOfNote(without, 0, 16), oursOfNote(without, 7, 7.5), oursOfNote(without, 10, 10.5)]).toEqual([[{ from: 0, to: 9 }], [], []]);
    expect(levelAt(piecesOf(without)[0]!, 8)).toBe(0);

    // Twice within three seconds, the long note begins again in between, where nobody hears it.
    const twice = change('instrument', [drone, ...melody], [drone, ...melody.filter((n) => n.start !== 8 && n.start !== 11)]);
    expect(oursOfNote(twice, 0, 16)).toEqual([{ from: 0, to: 9 }, { from: 9.05, to: 12 }]);
    // The same where a short new note would still ring: struck again at 9.5, the one from 9 would be a hit that isn't in the song.
    const short = change('instrument', [hit(9, 40, 2)], [hit(8, 70, 0.5), hit(9, 40, 2), hit(9.5, 71, 0.2)]);
    expect([told(short)[1], oursOfNote(short, 9, 11)[0]!.from]).toEqual([[8, 9, 'ours', 0.05], 9.05]);

    // A new drum rings on over the ones that follow, and only that one is ours.
    const beat = Array.from({ length: 16 }, (_, i) => hit(i / 2, i % 2 ? 38 : 36));
    const crash = change('drums', beat, [...beat, hit(1.25, 49)]);
    expect(told(crash)).toEqual([[0, 1.25, 0, 0.25], [1.25, 1.5, 'ours', 3], [1.5, end, 0, undefined]]);
    expect([oursOfNote(crash, 1.25, 1.35), oursOfNote(crash, 1.5, 1.6), ownLevel(crash).map((p) => [+p.time.toFixed(2), p.value])]).toEqual([[{ from: 1.25, to: 1.35 }], [], [[0, 0], [1.24, 0], [1.25, 1], [4.49, 1], [4.5, 0]]]);
    // The start of a kick doesn't stand in for all of it.
    expect(told(change('drums', [hit(0, 36), hit(0.05, 42)], [hit(0, 36), hit(0.05, 42), hit(4, 36)]))[1]).toEqual([4, end, 'ours', 3]);
    // Silent hits change nothing.
    expect(isWhole(change('drums', beat, [...beat, hit(1.25, 49, 0.1, 0)]))).toBe(true);
    // Two found one by one end when both have to.
    const pair = change('drums', [hit(0, 36), hit(0.5, 42), hit(1, 38), hit(2, 42)], [hit(0, 36), hit(0.5, 42), hit(1, 38), hit(2, 42), hit(5, 36), hit(5, 38), hit(7, 41)]);
    expect(told(pair).slice(-4)).toEqual([[5, 5.5, 5, undefined], [5, 6, 4, undefined], [6, 7, 'silence', undefined], [7, end, 'ours', 3]]);
  });

  test('anything but clips makes the whole track ours, and it can go back', () => {
    const t = edited(three(), (p) => ops.editTrack(p, 't', (x) => ({ ...x, instrument: { kind: 'sampler' } as unknown as Track['instrument'] })));
    expect([t.playback, isPieced(t)]).toEqual(['editable', false]);
    // Changed effects keep the render, but it can't play alone.
    const turned = edited(three(), (p) => ops.updateEffect(p, 't', 'g', { params: { gain: 0.5 } }));
    expect([turned.playback, ops.isGuided(turned), isWhole(turned), pieces(turned)]).toEqual(['exact', true, false, [[0, end, 0]]]);
    const moved = edited(t, clip('b', { start: 10 }));
    const back = edited(moved, (p) => ops.setPlayback(p, 't', 'exact'));
    expect([moved.playback, back.playback, pieces(back).length]).toEqual(['editable', 'exact', 4]);
    // What is in time with the song only fits the tempo it was made at. So does what automation moves.
    const echo = (params: Effect['params'], type = 'echo') => open(three({ effects: [{ id: 'e', type, bypass: false, params }] }));
    const beats = { delayUnitSelection: 'syncDelay', syncDelay: 'quarterNote', delayTime: 0.3 };
    for (const p of [echo(beats), echo({ period: 'quarterNote' }, 'pump'), open(three({ automation: { [lane.effect('g', 'gain')]: [{ time: 0, value: 1 }] } }))]) {
      const slow = ops.setPlayback(ops.setTempo(p, 60), 't', 'exact').tracks[0]!;
      expect([slow.playback, ops.fitsTempo(slow, 60), ops.fitsTempo(slow, 120)]).toEqual(['editable', false, true]);
      // It is back with the tempo, unless the track was changed or played our effects before.
      const away = ops.setTempo(ops.setTempo(p, 60), 90);
      const back = (q: Project) => { const t = ops.setTempo(q, 120).tracks[0]!; return [t.playback, isWhole(t), t.exact!.left]; };
      const other = ops.addEffect(away, 't', { id: 'tune', type: 'octaver', bypass: false, params: {} }, 0);
      const turned = ops.setTempo(ops.updateEffect(away, 't', p.tracks[0]!.effects[0]!.id, { params: { gain: 0.1 } }), 120).tracks[0]!;
      expect([turned.playback, ops.isGuided(turned), turned.exact!.left]).toEqual(['exact', true, undefined]);
      expect([back(away), back(other), back(ops.setTempo(ops.setPlayback(p, 't', 'editable'), 60))]).toEqual([['exact', true, undefined], ['editable', false, undefined], ['editable', false, undefined]]);
      const deleted = ops.setTempo(ops.removeRegions(away, new Set(['b'])), 120).tracks[0]!;
      expect([deleted.playback, isWhole(deleted), validateProject(structuredClone(away)).tracks[0]!.exact!.left]).toEqual(['exact', false, true]);
      expect(ops.soundSignature(away)).toBe(ops.soundSignature(ops.updateTrack(away, 't', (t) => ({ ...t, exact: { ...t.exact!, left: undefined } }))));
    }
    expect(ops.setTempo(echo({ ...beats, delayUnitSelection: 'delayTime' }), 60).tracks[0]!.playback).toBe('exact');
    // Nothing knows what an older song's render was made from once it has been edited, unless the untouched song is there.
    const exactMix = { assetId: 'a', delay: 0, signature: '', masterVolume: 1, untouched: song(three()) };
    const old = { ...open({ ...three(), playback: 'editable' }), exactMix };
    expect([open({ ...three(), playback: 'editable' }), ops.withOriginals(clip('b', { start: 10 })(old))].map((p) => p.tracks[0]!.exact!.made?.regions.map((r) => r.start))).toEqual([undefined, [1, 5, 15]]);
    // Nor when it was set back to Exact after an edit. All of the render plays then, and the next edit makes it ours as it always did.
    const again = ops.withOriginals({ ...song(three({ regions: three().regions.slice(1) })), exactMix });
    expect([isWhole(again.tracks[0]!), clip('b', { start: 10 })(again).tracks[0]!.playback]).toEqual([true, 'editable']);
  });

  test('the song sounds as finished again when a clip is back in its place', () => {
    const p = open(three());
    const moved = clip('b', { start: 6 })(p);
    expect(ops.soundSignature(moved)).not.toBe(ops.soundSignature(p));
    expect(ops.soundSignature(clip('b', { start: 5 })(moved))).toBe(ops.soundSignature(p));
  });
});

describe('effects added to a track', () => {
  const louder = { id: 'new', type: 'gain', bypass: false, params: { gain: 3 } };
  const p = ops.addEffect(open(three()), 't', louder);
  test('play on top of the render, and nothing else is needed', async () => {
    expect([isWhole(p.tracks[0]!), isPlain(p.tracks[0]!), neededAssets(p)]).toEqual([true, false, ['render']]);
    const [render, own] = [noise(SR, 3), noise(SR * 20, 4)];
    const play = async (q: Project) => (await renderProject(q, new Map([['render', audio(render)], ['a', audio(own)]]), { deps: standIns(), start: 0, end: 1, tail: 0 })).getChannelData(0).slice();
    const [one, three_] = [await play(open(three())), await play(p)];
    expect(Math.max(...three_.map((v, i) => Math.abs(v - 3 * one[i]!)))).toBeLessThan(1e-6);
  });
  test('leave as much of the rest of the finished mix as of the track', async () => {
    const render = audio(noise(SR * 6, 3), noise(SR * 6, 4));
    let before: Left = [1, 1];
    const left = async (type: string, params: Effect['params'], fxMix = 1) => {
      const q = ops.addEffect(open(three({ effects: [], fxMix })), 't', { id: 'new', type, bypass: false, params });
      const t = q.tracks[0]!;
      expect([isMeasured(t, 120), leftOf(t, 120)]).toEqual([false, before]);
      await measureLeft(q, t, clipOf(render), hearing(new Map([['render', render]]), realDeps));
      expect(isMeasured(t, 120)).toBe(true);
      // Until a new setting has been measured, the one before counts.
      before = leftOf(t, 120);
      return leftOf(t, 120);
    };
    const [half, late, mixed, high] = [await left('gain', { gain: -6.0206 }), await left('echo', { delayTime: 0.3, dryWetMix: 1 }), await left('gain', { gain: -100 }, 0.75), await left('pitch-shifter', { shift: 7 })];
    expect(half).toEqual([expect.closeTo(0.5, 2), expect.closeTo(0.5, 2)]);
    for (const x of [...late, ...high]) expect(Math.abs(x)).toBeLessThan(0.05);
    for (const x of mixed) expect(x).toBeCloseTo(0.25, 2);
    expect([leftOf(open(three()).tracks[0]!, 120), leftOf(ops.setAutomation(p, 't', lane.effect('new', 'gain'), [{ time: 0, value: 1 }]).tracks[0]!, 120)]).toEqual([[1, 1], [0, 0]]);
  });
  test('and so does a changed one, where the track still plays its render', async () => {
    const heard = (x: Float32Array<ArrayBuffer>) => x.map((v, i) => ((i >= SR && i < 3 * SR) || i >= 5 * SR ? v : 0));
    const render = audio(heard(noise(SR * 8, 3)), heard(noise(SR * 8, 4))), own = audio(noise(SR * 20, 5));
    const audios = new Map([['render', render], ['a', own]]);
    const halved = ops.updateEffect(open(three()), 't', 'g', { params: { gain: 0.5 } });
    // The clip that had the loudest of it is somewhere else now, or gone.
    const [t, cut] = [halved, ops.removeRegions(clip('a', { start: 3.5 })(halved), new Set(['b']))].map((p) => p.tracks[0]!) as [Track, Track];
    for (const x of [t, { ...cut, exact: { ...cut.exact!, assetId: 'other' } }]) {
      expect(isMeasured(x, 120)).toBe(false);
      await measureLeft({ ...halved, tracks: [x] }, x, clipOf(render), hearing(new Map([...audios, ['other', render]]), standIns()));
      expect(leftOf(x, 120)).toEqual([expect.closeTo(0.5, 2), expect.closeTo(0.5, 2)]);
    }
    expect(isMeasured(ops.updateEffect(halved, 't', 'g', { params: { gain: 0.7 } }).tracks[0]!, 120)).toBe(false);
  });
  test('are heard at once, and follow their knobs without a new strip', async () => {
    const deps = standIns();
    const graph = await createGraph(new OfflineAudioContext(2, SR, SR), open(three()), new Map([['render', audio(new Float32Array(SR))]]), { deps });
    const strip = () => graph.strips.get('t')!;
    const before = strip();
    graph.update(p);
    const after = strip();
    expect([after !== before, after.chains.length, after.instrument]).toEqual([true, 1, null]);
    graph.update(ops.updateEffect(p, 't', 'new', { params: { gain: 2 } }));
    expect([strip() === after, deps.sets]).toEqual([true, [['gain', 2, undefined]]]);
    // Its own effects are in the render, so taking them away and back changes nothing here.
    const without = { ...p, tracks: p.tracks.map((t) => ({ ...t, effects: [louder], exact: { ...t.exact!, fx: [] } })) };
    graph.update(without);
    graph.update(ops.updateTrack(without, 't', { effects: [{ ...louder, id: 'off', bypass: true }, louder] }));
    expect(graph.strips.get('t')!.track.effects.length).toBe(2);
  });
});

describe('everything around it', () => {
  const moved = open(edited(three(), clip('b', { start: 10 })));
  test('both sounds are loaded, and the song ends with the last of them', () => {
    expect([neededAssets(open(three())), neededAssets(moved)]).toEqual([['render'], ['render', 'a']]);
    expect([projectEnd(moved), projectEnd(open(edited(three(), (p) => ops.removeRegions(p, new Set(['c'])))))]).toEqual([20, 15]);
  });

  test('the rest of the finished mix goes on where the render is in its place', () => {
    const [was, now] = [open(three()), moved].map((p) => describeTrack(p.tracks[0]!, p, SR));
    expect(was!.sounds).toEqual([{ from: 0, to: 1e9, what: 'render@0*1' }]);
    expect(now!.sounds.filter((s) => s.what === 'render@0*1').map((s) => [s.from, s.to])).toEqual([[0, 5], [15, 1e9]]);
    expect(now!.ring).toBe(0);
  });

  test('a key played by hand is heard where the render plays', async () => {
    const deps = standIns();
    const keys = midiTrack('t', [{ start: 0, duration: 1, pitch: 60, velocity: 0.5 }], { id: 'a', start: 5 }, { ...exact, effects: gain(0) });
    const p = open(edited(keys, clip('a', { gain: 0.5 })));
    const ctx = new OfflineAudioContext(2, SR, SR);
    const graph = await createGraph(ctx, p, new Map([['render', audio(new Float32Array(SR))]]), { deps });
    graph.schedule(0, 0);
    expect(graph.noteOn('t', 64, 0.25)).toBe(true);
    expect((await ctx.startRendering()).getChannelData(0)[SR / 2]).toBeCloseTo(0.25, 5);
  });
});

/**
 * With a render that is what our own effects make of the original clips, any edited track must sound the same whether
 * it plays that render or not. If a piece had the wrong part of the render, this noise would be nothing like it.
 */
describe('edited at random, it sounds like our own mix of the same clips', () => {
  const LENGTH = 28;
  const sound = audio(noise(LENGTH * SR, 1), noise(LENGTH * SR, 2));
  const dice = (seed: number) => { const all = noise(4000, seed); let i = 0; return (n: number) => Math.floor(((all[i++]! + 1) / 2) * n); };
  /** Whole samples, or the render would have to be moved by parts of one. */
  const time = (roll: (n: number) => number, from: number, to: number) => Math.round((from + roll(1000) / 1000 * (to - from)) * SR) / SR;

  const edit = (p: Project, roll: (n: number) => number, n: number): Project => {
    const { regions } = p.tracks[0]!;
    const r = regions[roll(regions.length)];
    if (!r) return p;
    const one = new Set([r.id]);
    const change = (x: Partial<AudioRegion>) => ops.mapRegions(p, one, (y): Region => ({ ...y, ...x }) as Region);
    const at = time(roll, 8, 26);
    const edits: (() => Project)[] = [
      () => change({ start: at }), () => change({ start: at }),
      () => ops.addRegion(p, 't', { ...r, id: `n${n}`, start: at }), () => ops.addRegion(p, 't', { ...r, id: `n${n}`, start: at }),
      () => ops.removeRegions(p, one), () => change({ muted: !r.muted }),
      () => ops.splitRegions(p, one, time(roll, r.start, r.start + r.duration)), () => ops.splitRegions(p, one, time(roll, r.start, r.start + r.duration)),
      () => ops.mapRegions(p, one, (y) => ops.trimStart(y, time(roll, r.start, r.start + r.duration / 2))), () => change({ duration: time(roll, r.duration / 2, r.duration) }),
      // Effects on top of the render, late ones too, and a lane that moves one.
      () => ops.addEffect(p, 't', { id: `f${n}`, type: 'gain', bypass: false, params: { gain: 0.5 + roll(3) / 2 } }), () => ops.addEffect(p, 't', { id: `f${n}`, type: 'late', bypass: roll(4) === 0, params: { frames: 100 + roll(400) } }),
      () => { const added = ops.addedTo(p.tracks[0]!).find((e) => e.type === 'gain'); return added ? ops.setAutomation(p, 't', lane.effect(added.id, 'gain'), [{ time: at, value: 1 }, { time: at, value: 0.5 }]) : p; },
      () => (ops.mixesAdded(p.tracks[0]!) ? roll(2) ? ops.setAutomation(p, 't', lane.fxMix, [{ time: at, value: 1 }, { time: at + 1, value: 0.5 }]) : ops.editTrack(p, 't', (t) => ({ ...t, fxMix: 0.5 })) : p),
      // Clips have to stay on whole samples, and at slower tempos notes may end early.
      () => ops.setTempo(p, p.tracks[0]!.kind === 'audio' ? (p.bpm === 120 ? 60 : 120) : 120 + 10 * roll(8)),
      () => change({ gain: 0.5 }), () => change({ fadeIn: time(roll, 0, r.duration / 3) }), () => change({ fadeOut: time(roll, 0, r.duration / 3) }),
    ];
    return edits[roll(edits.length)]!();
  };

  const kinds: [string, (roll: (n: number) => number) => Track][] = [
    ['clips', (roll) => audioTrack('t', Array.from({ length: 5 }, (_, i) => ({
      id: `c${i}`, start: time(roll, i * 3, i * 3 + 2), duration: time(roll, 0.3, 2.5), offset: time(roll, 0, 12), reversed: roll(5) === 0, loopLength: roll(4) ? 0 : 0.25, fadeOut: roll(3) ? 0 : 0.1,
    })))],
    ['clips through effects', (roll) => ({ ...kinds[0]![1](roll), effects: [...gain(0.5), { id: 'l', type: 'late', bypass: false, params: { frames: 300 } }] })],
    ['notes', (roll) => ({
      ...midiTrack('t', []), regions: Array.from({ length: 3 }, (_, i) => ({
        ...ops.newMidiRegion(time(roll, i * 4, i * 4 + 1), 2.5, Array.from({ length: 4 }, () => ({ start: time(roll, 0, 2.4), duration: time(roll, 0.05, 0.6), pitch: 40 + roll(40), velocity: 0.1 + roll(8) / 100 }))), id: `c${i}`,
      })),
    })],
  ];
  test.each(kinds)('%s', async (_name, make) => {
    let [kept, slowed] = [0, 0];
    // More of them with ROUNDS=100.
    const rounds = Number(process.env.ROUNDS ?? 8);
    for (let seed = 1; seed <= rounds; seed++) {
      const roll = dice(seed);
      const track = make(roll);
      const plain = song(track);
      const play = (p: Project, extra: [Id, AudioBuffer][] = []) => renderProject(p, new Map([['a', sound], ...extra]), { deps: standIns(), start: 0, end: LENGTH, tail: 0 });
      const render = await play(plain);
      let p = open({ ...track, ...exact });
      for (let n = 0; n <= roll(8); n++) p = edit(p, roll, n);
      const t = p.tracks[0]!;
      const list = piecesOf(t);
      // One after the other, unless they begin together.
      expect([list[0]!.from, list.at(-1)!.to, ...list.slice(1).filter((x, i) => x.from < list[i]!.from || (x.from > list[i]!.from && x.from < list[i]!.to))]).toEqual([0, Infinity]);
      if (list.some((x) => x.shift)) kept++;
      if (p.bpm !== 120 && list.some((x) => x.shift)) slowed++;
      const [a, b] = [await play(p, [['render', render]]), await play({ ...p, tracks: [{ ...t, playback: 'editable' }] })];
      for (const c of [0, 1]) {
        const [x, y] = [a.getChannelData(c), b.getChannelData(c)];
        // A note may begin or end one sample earlier, where the sums of its times round differently.
        // Ours fades out just before the render takes over, so that the render has all of the next clip.
        const over = list.filter((p, k) => p.shift !== null && list[k - 1]?.shift === null).map((p) => p.from);
        let differs = (i: number) => Math.abs(x[i]! - y[i]!) > 2e-3 && !over.some((e) => e - FADE < (i + 2) / SR && e > i / SR);
        if (t.kind !== 'audio') {
          // One found elsewhere in the render may be held a little longer or shorter, and meets others at another point of their waves.
          const edges = t.regions.flatMap((r) => (r.type === 'midi' && !r.muted ? regionNotes(r).flatMap((n) => [n.start, n.start + n.duration]) : []));
          const loud = (z: Float32Array, i: number) => Math.hypot(...z.subarray(i, i + 1024)) / 32;
          differs = (i) => i % 512 === 0 && !edges.some((e) => e > i / SR - 0.06 && e < i / SR + 0.06) && Math.abs(loud(x, i) - loud(y, i)) > 2e-3 + 0.2 * loud(y, i);
        }
        const off = x.findIndex((_, i) => differs(i) && (t.kind !== 'audio' || differs(i + 1)));
        expect(off < 0 ? null : JSON.stringify({ seed, second: off / SR, pieces: pieces(t), effects: t.effects.map((e) => [e.id, e.type, e.bypass, e.params]), lanes: t.automation, fxMix: t.fxMix, regions: t.regions.map((r) => [r.id, r.start, r.duration, r.offset]) })).toBeNull();
      }
    }
    // The renders moved along often enough to mean something.
    expect(kept).toBeGreaterThan(rounds / 8);
    if (rounds > 20) expect(slowed).toBeGreaterThan(rounds / 50);
  }, 600_000);
});

test('no file can hold the page up with clips to compare', () => {
  const many = (n: number, extra: Partial<AudioRegion> = {}) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, start: i, duration: 0.8, offset: (i * 7) % 90, ...extra }));
  const took = (t: Track) => { const from = performance.now(); piecesOf(t); const ms = performance.now() - from; if (process.env.TOLD) console.log(Math.round(ms)); return ms; };
  // The most that is compared, all of it moved, as while dragging. A quarter of a second on an idle PC.
  const t = open(audioTrack('t', many(1900), { effects: gain(), ...exact }));
  expect(t.tracks[0]!.exact!.made).toBeDefined();
  expect(took(ops.moveRegions(t, new Set(t.tracks[0]!.regions.map((r) => r.id)), 0.5).tracks[0]!)).toBeLessThan(5000);
  expect(open(audioTrack('t', many(2100), exact)).tracks[0]!.exact!.made).toBeUndefined();
  const notes = (n: number, pitch: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ start: i / 8, duration: 0.1, pitch: pitch(i), velocity: 0.5 + (i % 7) / 20 }));
  for (const pitch of [() => 60, (i: number) => 40 + (i * i) % 30]) {
    const keys = open(midiTrack('t', notes(6000, pitch), { id: 'a', start: 0, duration: 800 }, exact));
    expect(keys.tracks[0]!.exact!.made).toBeDefined();
    expect(took(clip('a', { notes: notes(6000, (i) => pitch(i + 1)) } as Partial<MidiRegion>)(keys).tracks[0]!)).toBeLessThan(5000);
  }
  const made = (regions: Track['regions']) => ({ ...open(audioTrack('t', many(3), exact)).tracks[0]!, exact: { assetId: 'render', made: { bpm: 120, regions } } });
  for (const regions of [many(20_000), many(10, { duration: 100, loopLength: 0.0011 })].map((r) => audioTrack('x', r).regions)) {
    expect(() => validateProject({ ...open(made(regions)), format: 'openlab-project', version: 1 })).toThrow('exact.made');
    expect(took({ ...made([]), regions })).toBeLessThan(5000);
  }
});

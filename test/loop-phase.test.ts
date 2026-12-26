/** Loops that begin inside a repeat: `loopPhase`. */
import { describe, expect, test } from 'vitest';
import { FADE, piecesOf } from '../src/engine/kept.ts';
import { renderProject } from '../src/engine/offline.ts';
import { addRegionAudio, clipOf, needsStretch, regionNotes } from '../src/engine/regions.ts';
import { spanOf, stretched } from '../src/engine/stretch.ts';
import { exportMidi } from '../src/export/midi.ts';
import { renderClip } from '../src/export/clip.ts';
import { defaultInstrumentParams, fallbackInstrument } from '../src/instruments/registry.ts';
import { readMidi } from '../src/midi/file.ts';
import * as ops from '../src/model/ops.ts';
import type { AudioRegion, MidiRegion, Note, Region, Track } from '../src/model/types.ts';
import { checkShared } from '../src/share/batch.ts';
import { apply, diff } from '../src/share/changes.ts';
import { validateProject } from '../src/storage/validate.ts';
import { heardAt, setLoop, setPart, songAt, soundAt } from '../src/ui/dock/audioEdits.ts';
import { contentOrigin, onSongGrid, toContent } from '../src/ui/dock/noteEdits.ts';
import { withPatterns } from '../src/ui/dock/pattern-play.ts';
import { patternKey, setPatternLength } from '../src/ui/dock/patterns.ts';
import { drawRoll, KEYS, noteAt, rowY, RULER, type Scene as Roll, timeToX } from '../src/ui/dock/rollDraw.ts';
import { heardContent, reverseRegion, trimWithin } from '../src/ui/edits.ts';
import { layoutRows } from '../src/ui/timeline/layout.ts';
import { INK, paintTimeline, type Scene } from '../src/ui/timeline/paint.ts';
import { dice } from './edits-kit.ts';
import { audio, audioTrack, midiTrack, noise, song, SR } from './engine-kit.ts';
import { soft } from './soft-kit.ts';

const LONG = 3;
const recording = audio(noise(LONG * SR), noise(LONG * SR, 2));
const loop = (change: Partial<AudioRegion> = {}): AudioRegion => ({ ...ops.newAudioRegion('a', 1, 7, 'Loop'), loopLength: 2, ...change });
const hit = (start: number, pitch = 60, duration = 0.1): Note => ({ start, duration, pitch, velocity: 0.8 });
const riff = (change: Partial<MidiRegion> = {}): MidiRegion => ({ ...ops.newMidiRegion(1, 7, [hit(0), hit(0.5, 62), hit(1.5, 64)], 'Riff'), loopLength: 2, ...change });
const ids = (...regions: Region[]) => new Set(regions.map((r) => r.id));

/** A clip as the engine mixes it, stretched where it has to be. */
async function play(regions: Region[]): Promise<Float32Array> {
  const out = new Float32Array(12 * SR);
  for (const r of regions as AudioRegion[]) {
    const span = needsStretch(r) && spanOf(r, recording);
    addRegionAudio({ from: 0, sampleRate: SR, channels: [out] }, r, span ? await stretched(recording, span) : clipOf(recording));
  }
  return out;
}
/** The first sample from second `from` on that isn't the same. */
const differs = (a: Float32Array, b: Float32Array, from = 0): number => {
  const at = Math.round(from * SR);
  const i = a.subarray(at).findIndex((x, n) => x !== b[at + n]);
  return i < 0 ? -1 : i + at;
};

describe('the same samples as the whole loop', () => {
  test.each([
    ['as it is', {}], ['backwards', { reversed: true }], ['at another speed', { playbackRate: 1.3, preservePitch: false }],
    ['stretched', { playbackRate: 1.25 }], ['stretched as BandLab does', { playbackRate: 0.8, stretch: { start: 1, offset: 0.2, loopLength: 1.5, into: 0 } }],
  ] as [string, Partial<AudioRegion>][])('trimmed or sliced %s', async (_, change) => {
    const d = dice(3);
    const whole = loop({ offset: 0.2, loopLength: 1.5, ...change });
    const all = await play([whole]);
    for (const at of [1.37, 2.5, 1 + 1.5, 4.123456, (3 * SR + 0.5) / SR, d.between(1, 7)]) {
      const cut = ops.trimStart(whole, at);
      expect(differs(all, await play([cut]), at + 1 / SR), `trimmed at ${at}`).toBe(-1);
      // Trimming on, or back out again, is the same as going there at once.
      expect(ops.loopStart(ops.trimStart(ops.trimStart(whole, 5.9), at)) % 1.5).toBeCloseTo(ops.loopStart(cut) % 1.5, 9);
      const pieces = ops.splitRegions(song(audioTrack('t', [whole])), ids(whole), at).tracks[0]!.regions;
      expect(pieces).toHaveLength(2);
      expect(differs(all, await play(pieces)), `sliced at ${at}`).toBe(-1);
    }
  });

  test('looped out to the left', async () => {
    const late = loop({ start: 4.3, duration: 4 });
    const out = ops.trimStart(late, 1.1);
    expect([out.start, out.duration, out.loopPhase]).toEqual([1.1, expect.closeTo(7.2, 9), expect.closeTo(0.8, 9)]);
    // As if the loop had begun two repeats earlier.
    expect(differs(await play([out]), await play([{ ...late, start: 0.3, duration: 8 }]), 1.1 + 1 / SR)).toBe(-1);
    expect(ops.trimStart(out, 4.3)).toEqual({ ...late, duration: expect.closeTo(4, 9) });
  });

  test('drums, through the whole mixer, an export of the clip and its notes', async () => {
    const def = fallbackInstrument('drums');
    const beat = riff({ notes: [hit(0, 36), hit(0.5, 38), hit(1.5, 42)] });
    const kit = (regions: Region[]): Track => ({ ...midiTrack('d', []), kind: 'drums', instrument: { id: def.id, params: defaultInstrumentParams(def) }, regions });
    const render = async (regions: Region[]) => (await renderProject(song(kit(regions)), new Map(), { start: 0, end: 9, tail: 0 })).getChannelData(0);
    const cut = ops.trimStart(beat, 4.3) as MidiRegion;
    const pieces = ops.sliceRegion(beat, 0, 4.3).concat(ops.sliceRegion(beat, 4.3, 9));
    const [all, sliced, trimmed] = await soft(async () => [await render([beat]), await render(pieces), await render([cut])]) as [Float32Array, Float32Array, Float32Array];
    expect(differs(all, sliced)).toBe(-1);
    expect(all.some((x) => Math.abs(x) > 0.05)).toBe(true);
    // Its first hit is the one at 4.5, where the whole loop has it.
    expect(trimmed.findIndex((x) => Math.abs(x) > 1e-4) / SR).toBeCloseTo(4.5, 1);
    const near = (r: MidiRegion) => regionNotes(r, { drums: true }).map((n) => [+n.start.toFixed(6), n.pitch]);
    expect(near(cut)).toEqual(near(beat).filter(([start]) => start! >= 4.3));
    const midi = readMidi(new Uint8Array(await exportMidi(song(kit([cut]))).arrayBuffer()));
    expect(midi.tracks.flatMap((t) => t.notes).map((n) => n.start)).toEqual(near(cut).map(([start]) => expect.closeTo(start!, 2)));
    const wav = async (r: Region) => (await renderClip(r as AudioRegion, new Map([['a', recording]]))).getChannelData(0);
    const [whole, part] = await soft(async () => [await wav(loop()), await wav(ops.trimStart(loop(), 2.25))]) as [Float32Array, Float32Array];
    expect(differs(whole.slice(1.25 * SR), part)).toBe(-1);
  });

  test('BandLab\'s render of a track goes on, also with a trimmed loop that is moved', () => {
    const p = ops.withOriginals(song(audioTrack('t', [loop({ start: 0 })], { playback: 'exact', exact: { assetId: 'render' } })));
    const id = p.tracks[0]!.regions[0]!.id;
    // Only what was cut away is missing.
    const left = piecesOf(ops.mapRegions(p, new Set([id]), (r) => ops.trimStart(r, 2.5)).tracks[0]!);
    expect(left.filter((x) => x.to > 2.5 + 3 * FADE).map((x) => [x.shift, x.gain])).toEqual([[0, undefined]]);
    const cut = ops.splitRegions(p, new Set([id]), 2.5);
    expect(piecesOf(cut.tracks[0]!)).toEqual([{ from: 0, to: Infinity, shift: 0 }]);
    // The second repeat of the render has it from 0.5 on.
    const moved = ops.moveRegions(cut, new Set([cut.tracks[0]!.regions[1]!.id]), 10);
    expect(piecesOf(moved.tracks[0]!).filter((x) => x.shift).map((x) => x.shift)).toEqual([12]);
  });
});

describe('edits keep the rhythm where it is', () => {
  const cut = ops.trimStart(loop(), 1.7) as AudioRegion;
  const p = song(audioTrack('t', [cut]));
  const only = (q = p) => q.tracks[0]!.regions[0] as AudioRegion;

  test('a loop that begins with a repeat is stored as before', () => {
    expect(cut.loopPhase).toBeCloseTo(0.7, 9);
    for (const r of [loop(), ops.trimStart(loop(), 3), ops.loopTo(ops.newAudioRegion('a', 0, 2, 'x'), 6), ops.stretchTo(loop(), 3), ops.trimEnd(loop(), 4), reverseRegion(loop(), LONG), setLoop(loop(), false)]) {
      expect(Object.keys(r)).not.toContain('loopPhase');
    }
  });

  test('a new tempo there and back', () => {
    const there = ops.setTempo(p, 90);
    expect([only(there).loopLength, only(there).loopPhase]).toEqual([expect.closeTo(2 * 120 / 90, 9), expect.closeTo(0.7 * 120 / 90, 9)]);
    expect(only(ops.setTempo(there, 120)).loopPhase).toBeCloseTo(0.7, 9);
    // The others hear of the new tempo only, and of nothing that was rounded.
    expect(diff(p, there)).toEqual([{ at: [], tempo: 90, stretch: false }]);
    expect(only(apply(p, diff(p, ops.mapRegions(p, ids(cut), (r) => ops.trimStart(r, 1)))))).not.toHaveProperty('loopPhase');
  });

  test('copies, and the right edge pulled in until nothing repeats', async () => {
    expect(ops.duplicateRegions(p, ids(cut)).project.tracks[0]!.regions[1]).toMatchObject({ loopPhase: cut.loopPhase });
    const short = ops.loopTo(cut, 2.6);
    expect(short).toMatchObject({ loopLength: 0, offset: expect.closeTo(0.7, 9) });
    expect(short).not.toHaveProperty('loopPhase');
    expect(differs((await play([cut])).slice(0, 2.6 * SR - 1), await play([short]))).toBe(-1);
    expect(ops.loopTo(cut, 6)).toMatchObject({ loopLength: 2, loopPhase: cut.loopPhase, duration: expect.closeTo(4.3, 9) });
  });

  test('reversing turns each repeat where it is, or the part there is of one', () => {
    const turned = reverseRegion(cut, LONG) as AudioRegion;
    expect(turned.loopPhase).toBe(cut.loopPhase);
    const part = ops.trimEnd(cut, 2.2) as AudioRegion;
    const back = reverseRegion(part, LONG) as AudioRegion;
    for (const into of [0.05, 0.2, 0.45]) expect(LONG - heardAt(back, part.start + into)!).toBeCloseTo(heardAt(part, part.start + part.duration - into)!, 9);
    for (const r of [cut, part]) expect(reverseRegion(reverseRegion(r, LONG), LONG)).toEqual({ ...r, offset: expect.closeTo(r.offset, 9), loopPhase: expect.closeTo(r.loopPhase!, 9) });
  });

  test('Loop off leaves one round where it is heard', async () => {
    const all = await play([cut]);
    const same = async (r: AudioRegion) => { const [a, b] = [Math.round(r.start * SR) + 1, Math.round(ops.regionEnd(r) * SR) - 1]; expect(differs(all.slice(0, b), await play([r]), a / SR)).toBe(-1); };
    const round = setLoop(cut, false);
    expect(round).toMatchObject({ start: 3, duration: 2, loopLength: 0, offset: 0 });
    // Too short for a whole one: the longer part.
    const rest = setLoop(ops.trimEnd(cut, 3.4) as AudioRegion, false);
    expect(rest).toMatchObject({ start: cut.start, duration: expect.closeTo(1.3, 9), offset: expect.closeTo(0.7, 9) });
    for (const r of [round, rest]) { expect(r).not.toHaveProperty('loopPhase'); await same(r); }
  });

  test('the clip panel knows what is heard, and where', () => {
    expect(heardAt(cut, 1.7)).toBeCloseTo(0.7, 9);
    expect(heardAt(cut, 3.1)).toBeCloseTo(0.1, 9);
    expect(soundAt(cut, 3.1, LONG)).toBeCloseTo(0.1, 9);
    // The first round begins before the clip.
    expect(songAt(cut, 0.1, LONG)).toBeCloseTo(1.1, 9);
    // A shorter part: the beginning of the clip stays inside a repeat.
    expect(setPart(cut, 'end', 0.5, LONG)).toMatchObject({ loopLength: 0.5, loopPhase: expect.closeTo(0.2, 9) });
    expect(trimWithin(cut, 'left', 0.5, LONG)).toMatchObject({ start: 0.5, loopPhase: expect.closeTo(1.5, 9) });
  });
});

describe('notes', () => {
  const cut = ops.trimStart(riff(), 1.7) as MidiRegion;

  test('land where the pointer is, and on the grid of the song', () => {
    expect(contentOrigin(cut)).toBeCloseTo(1, 9);
    expect([1.7, 3.1, 5.2].map((t) => toContent(cut, t))).toEqual([0.7, 0.1, 0.2].map((x) => expect.closeTo(x, 9)));
    // The clip begins off the grid, but its content doesn't.
    expect(onSongGrid(cut, [hit(0.52)], (n) => ops.quantize(n, 0.25))[0]!.start).toBeCloseTo(0.5, 9);
  });

  test('a pattern is the same one wherever its clip begins, and plays alone in time with the clip', () => {
    expect(patternKey(cut)).toBe(patternKey(riff()));
    expect(setPatternLength(cut, 4)).toMatchObject({ loopLength: 4, duration: cut.duration, loopPhase: cut.loopPhase });
    const p = song({ ...midiTrack('d', []), kind: 'drums', regions: [cut] });
    const at = (r: Region) => regionNotes(r as MidiRegion, { drums: true }).slice(0, 3).map((n) => +n.start.toFixed(6));
    expect(at(withPatterns(p, { alone: { trackId: 'd', clipId: cut.id }, live: null, turns: [] }).tracks[0]!.regions[0]!)).toEqual(at(cut));
    // In live mode it comes in at a bar, from its beginning.
    expect(at(withPatterns(p, { alone: null, live: 'd', turns: [{ clipId: cut.id, from: 0 }] }).tracks[0]!.regions[0]!)).toEqual([0, 0.5, 1.5]);
  });

  /** Everything drawn as [colour, x, y, width]. */
  const pen = () => {
    const drawn: [string, number, number, number][] = [];
    const known: Record<string, unknown> = { fillStyle: '', fillRect: (x: number, y: number, w: number) => drawn.push([String(known.fillStyle), x, y, w]), measureText: () => ({ width: 10 }) };
    known.rect = known.fillRect;
    const ctx = new Proxy(known, { get: (t, k: string) => t[k] ?? (() => {}), set: (t, k: string, v) => { t[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    return { ctx, drawn };
  };

  test('the timeline draws repeats, notes and waves where they are heard', () => {
    const pps = 100;
    const paint = (r: Region) => {
      const { ctx, drawn } = pen();
      const p = song(r.type === 'audio' ? audioTrack('t', [r]) : { ...midiTrack('t', []), regions: [r] });
      const asked: number[] = [];
      const peaks = { length: LONG * SR, sampleRate: SR, levels: [] as unknown[] };
      paintTimeline({
        ctx, width: 1000, height: 200, scrollX: 0, scrollY: 0, pps, snapSeconds: 0, project: p, rows: layoutRows(p, 1, false, false), selected: new Set(), trackId: null,
        peaks: () => { asked.push(peaks.length); return null; }, takeLabel: () => null, lane: () => null, pointSelected: () => false, box: null, live: [],
      } as Scene);
      return drawn;
    };
    const marks = (r: Region) => paint(r).filter(([c, x,, w]) => c === INK.bg && w === 1 && x > r.start * pps).map(([, x]) => x);
    expect(marks(cut)).toEqual([300, 500, 700]);
    const color = song(midiTrack('t', [])).tracks[0]!.color;
    const notes = (r: Region) => paint(r).filter(([c, x,, w]) => c === color && x > r.start * pps && w < 20).map(([, x]) => Math.round(x));
    const whole = notes(riff());
    expect(notes(cut)).toEqual(whole.filter((x) => x > 170));
    expect(whole.length).toBeGreaterThan(8);
  });

  test('the piano roll draws the first round where it began, and finds notes in the others', () => {
    const p = song({ ...midiTrack('t', []), regions: [cut] });
    const { ctx, drawn } = pen();
    const s: Roll = {
      project: p, clip: cut, color: '#ffb000', chosen: new Set(), rows: [64, 62, 60], rowHeight: 12, pps: 100, from: 0, scrollX: 0, scrollY: 0, width: 1000, height: 200,
      velocityLane: false, grid: 0.25, scale: null, marquee: null, pressed: null, names: null,
    };
    drawRoll(ctx, s);
    // A dotted line at each repeat.
    const lines = new Set(drawn.filter(([, x, y, w]) => w === 1 && y === RULER + 8 && x > KEYS).map(([, x]) => x));
    expect([...lines]).toEqual([3, 5, 7].map((t) => timeToX(s, t)));
    for (const t of [1.05, 3.05, 7.05]) expect(noteAt(s, timeToX(s, t), rowY(s, 2) + 5)?.note.start, `at ${t}`).toBe(0);
    expect(noteAt(s, timeToX(s, 2.05), rowY(s, 2) + 5)).toBeNull();
  });
});

test('a slice through a held note plays the rest of it, in a loop as in any other clip', () => {
  const held = { ...ops.newMidiRegion(1, 2, [hit(0.2, 60, 1.5)], 'Pad') };
  const p = ops.addRegion(ops.addTrack(ops.newProject(), { ...ops.newTrack('instrument', 'Keys'), id: 't' }), 't', held);
  const heard = (r: MidiRegion, at: number) => {
    const q = ops.splitRegions(ops.mapRegions(p, ids(held), () => r), ids(r), at);
    return (q.tracks[0]!.regions as MidiRegion[]).flatMap((x) => regionNotes(x)).map((n) => [+n.start.toFixed(6), +n.duration.toFixed(6)]);
  };
  expect(heard(held, 2)).toEqual([[1.2, 0.8], [2, 0.7]]);
  expect(heard({ ...held, loopLength: 2, duration: 4 }, 2)).toEqual([[1.2, 0.8], [2, 0.7], [3.2, 1.5]]);
});

test('only what is heard of a loop counts for its level', () => {
  const of = (change: Partial<AudioRegion>) => heardContent(loop({ offset: 0.5, ...change }), LONG).map((x) => x.map((t) => +t.toFixed(9)));
  expect(of({})).toEqual([[0.5, 2.5]]);
  expect(of({ duration: 0.5 })).toEqual([[0.5, 1]]);
  expect(of({ duration: 0.5, loopPhase: 1 })).toEqual([[1.5, 2]]);
  expect(of({ duration: 1, loopPhase: 1.5 })).toEqual([[2, 2.5], [0.5, 1]]);
  expect(of({ duration: 0.5, loopPhase: 0.5, playbackRate: 0.5, reversed: true })).toEqual([[2, 2.25]]);
});

describe('songs from outside', () => {
  const withPhase = (loopPhase: unknown, change = {}) => ({
    ...song(audioTrack('t', [{ ...loop(change), loopPhase } as AudioRegion])), assets: { a: { id: 'a', name: 'A', kind: 'audio', ext: 'wav', duration: LONG } },
  });

  test('a phase is a number of seconds from 0 on', () => {
    for (const ok of [undefined, 0, 0.7]) expect(() => checkShared(withPhase(ok))).not.toThrow();
    for (const bad of [-0.1, NaN, Infinity, '1', null]) expect(() => validateProject(withPhase(bad)), String(bad)).toThrow('loopPhase');
    expect(() => checkShared(withPhase(1e6))).toThrow('longer than a day');
  });

  test('one that no longer fits its loop, because two people changed both, counts from the next repeat on', async () => {
    const p = validateProject(withPhase(1.9, { loopLength: 0.8 }));
    expect(differs(await play(p.tracks[0]!.regions), await play([loop({ loopLength: 0.8, loopPhase: 0.3 })]))).toBe(-1);
    // Without a loop it means nothing.
    expect(differs(await play([loop({ loopLength: 0, loopPhase: 0.3, duration: 2 })]), await play([loop({ loopLength: 0, duration: 2 })]))).toBe(-1);
  });
});

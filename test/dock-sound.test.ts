import { expect, test, vi } from 'vitest';
import type { MidiRegion } from '../src/model/types.ts';
import { newMidiRegion, newProject } from '../src/model/ops.ts';
import { instruments } from '../src/instruments/registry.ts';
import { KEYS, RULER, type Scene, drawRoll, noteAt, notesIn, rollRows, rowY, timeToX, velocityAt } from '../src/ui/dock/rollDraw.ts';
import { newPad, padPart, setPadEdge, slicePads } from '../src/ui/dock/padEdits.ts';

vi.mock('../src/ui/session.ts', () => ({ player: { preview() {} } }));
const { renderPreview } = await import('../src/ui/dock/preview.ts');

test.each(['grand-piano', 'warm-pad', 'sub-bass', 'studio-kit'])('the preview of %s can be heard', async (id) => {
  const sound = await renderPreview(instruments.find((i) => i.id === id)!);
  const top = sound.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  expect(top).toBeGreaterThan(0.02);
  expect(top).toBeLessThan(2);
});

test('pads: edges and slices', () => {
  const pad = newPad(40, 'a', 'Loop');
  expect(padPart(pad, 2)).toEqual([0, 2]);
  expect(setPadEdge(pad, 'start', 0.5, 2)).toMatchObject({ offset: 0.5, length: 0 });
  expect(setPadEdge(pad, 'end', 1, 2)).toMatchObject({ offset: 0, length: 1 });
  const kept = newPad(45, 'b', 'Snare');
  const made = slicePads([pad, kept], pad, [0, 0.5, 1.2], 2);
  expect(made.map((p) => [p.pitch, p.name, p.offset, p.length])).toEqual([
    [36, 'Loop 1', 0, 0.5], [37, 'Loop 2', 0.5, 0.7], [38, 'Loop 3', 1.2, 0], [45, 'Snare', 0, 0],
  ].map((row) => row.map((v) => (typeof v === 'number' ? expect.closeTo(v) : v))));
});

const scene = (clip: MidiRegion): Scene => ({
  project: newProject(), clip, color: '#3fb8a9', chosen: new Set(), rows: rollRows(clip.notes, false), rowHeight: 14, pps: 100, from: 0,
  scrollX: 0, scrollY: 50 * 14, width: 900, height: 400, velocityLane: true, grid: 0.125, scale: null, marquee: null, pressed: null, names: null,
});

test('notes are found where they are drawn, also on repeats of a loop', () => {
  const n = { start: 0.5, duration: 0.5, pitch: 70, velocity: 0.8 };
  const clip = { ...newMidiRegion(2, 4, [n]), loopLength: 2 };
  const s = scene(clip);
  const y = rowY(s, 127 - 70) + 7;
  expect(timeToX(s, 2.5)).toBe(KEYS + 250);
  expect(noteAt(s, KEYS + 275, y)).toEqual({ note: n, part: 'body' });
  expect(noteAt(s, KEYS + 251, y)?.part).toBe('start');
  expect(noteAt(s, KEYS + 299, y)?.part).toBe('end');
  expect(noteAt(s, KEYS + 475, y)?.note).toBe(n);
  expect(noteAt(s, KEYS + 275, y + 14)).toBeNull();
  expect(notesIn(s, { x0: KEYS + 320, y0: y + 30, x1: KEYS + 280, y1: y - 3 })).toEqual([n]);
  expect(velocityAt(s, s.height - 6)).toBe(0.01);

  const boxes: number[][] = [];
  const known: Record<string, unknown> = { roundRect: (...box: number[]) => boxes.push(box) };
  drawRoll(new Proxy(known, { get: (t, k: string) => t[k] ?? (() => {}), set: () => true }) as unknown as CanvasRenderingContext2D, s);
  expect(boxes.map((b) => Math.round(b[0]!))).toEqual([KEYS + 250, KEYS + 450]);
  expect(boxes[0]![1]).toBeGreaterThan(RULER);
});

test('a clip with very many repeats is drawn in no time', () => {
  let drawn = 0;
  const count = () => { drawn++; };
  const clip = { ...newMidiRegion(0, 900, [{ start: 0, duration: 0.005, pitch: 70, velocity: 0.8 }]), loopLength: 0.01 };
  const ctx = new Proxy({}, { get: (_, k) => (k === 'roundRect' || k === 'fillRect' ? count : () => {}), set: () => true }) as unknown as CanvasRenderingContext2D;
  // All of it on the screen, and then the far end from close by.
  for (const s of [{ pps: 1, scrollX: 0 }, { pps: 1000, scrollX: 890_000 }]) {
    drawn = 0;
    drawRoll(ctx, { ...scene(clip), ...s });
    expect(drawn).toBeGreaterThan(20);
    expect(drawn).toBeLessThan(10_000);
  }
});

test('fold keeps only used rows', () => {
  expect(rollRows([{ start: 0, duration: 1, pitch: 60, velocity: 1 }], true, [36])).toEqual([60, 36]);
  expect(rollRows([], true)).toEqual([60]);
  const inC = rollRows([{ start: 0, duration: 1, pitch: 61, velocity: 1 }], false, [], { tonic: 0, steps: [0, 2, 4, 5, 7, 9, 11] });
  expect(inC.filter((p) => p >= 60 && p < 72)).toEqual([71, 69, 67, 65, 64, 62, 61, 60]);
});

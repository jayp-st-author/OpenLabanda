/** Every loop through the engine that plays songs, as the panel puts it in: it can be heard, and it doesn't clip. */
import { expect, test } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { defaultInstrumentParams, instrumentById } from '../src/instruments/registry.ts';
import { addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { packs } from '../src/sounds/catalogue.ts';
import { LOOP_VOLUME, loopLength, loopNotes } from '../src/sounds/fit.ts';
import type { MidiRegion, Project } from '../src/model/types.ts';
import type { Loop } from '../src/sounds/types.ts';
import { db, each, peak, rms, type Sound } from './instruments-render.ts';

const trackOf = (loop: Loop, regions: MidiRegion[]) => {
  const def = instrumentById(loop.on)!;
  return { ...newTrack(def.pads ? 'drums' : 'instrument', loop.name), instrument: { id: def.id, params: defaultInstrumentParams(def) }, regions };
};
async function hear(project: Project, end: number): Promise<Sound> {
  const out = await renderProject(project, silent, { end });
  return [0, 1].map((c) => { const data = new Float32Array(out.length); out.copyFromChannel(data, c); return data; }) as unknown as Sound;
}
const silent = new AudioStore(async () => undefined);

test.each(packs)('$name', async (pack) => {
  // The bar with the most notes on: the likeliest to clip, and a second of work instead of many.
  const bar = 240 / pack.bpm;
  const heard = await each(pack.sounds as Loop[], async (loop) => {
    const notes = loopNotes(loop, null, pack.bpm);
    const count = (i: number) => notes.filter((n) => Math.floor(n.start / bar) === i).length;
    const from = Array.from({ length: loop.bars }, (_, i) => i).reduce((a, b) => (count(b) > count(a) ? b : a)) * bar;
    const busiest = newMidiRegion(0, bar, notes.filter((n) => n.start >= from && n.start < from + bar).map((n) => ({ ...n, start: n.start - from })));
    const sound = await hear(addTrack({ ...newProject(), bpm: pack.bpm }, trackOf(loop, [busiest])), bar);
    return { name: loop.name, on: loop.on, peak: db(peak(sound)), level: db(rms(sound)) };
  });
  if (process.env.LEVELS) process.stdout.write(heard.map((h) => `${pack.name} / ${h.name} (${h.on}): ${h.peak.toFixed(1)} ${h.level.toFixed(1)}\n`).join(''));
  expect(heard).toHaveLength(pack.sounds.length);
  expect(heard.filter((h) => !(h.peak <= 0 && h.level > -45))).toEqual([]);
});

test('all parts of the loudest pack together leave the master below full level', async () => {
  // Measured among all sixteen; the next is 0.2 dB quieter.
  const { bpm, sounds } = packs.find((p) => p.name === 'Elbows')!, loops = sounds as Loop[];
  const end = Math.max(...loops.map((l) => loopLength(l, bpm)));
  const project = loops.reduce<Project>((p, loop) => {
    const length = loopLength(loop, bpm);
    const rounds = Array.from({ length: Math.round(end / length) }, (_, i) => newMidiRegion(i * length, length, loopNotes(loop, null, bpm)));
    return addTrack(p, { ...trackOf(loop, rounds), volume: LOOP_VOLUME });
  }, { ...newProject(), bpm });
  const level = db(peak(await hear(project, end)));
  expect(level).toBeLessThan(-1);
  expect(level).toBeGreaterThan(-12);
});

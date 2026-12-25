/** Every loop through the engine that plays songs, as the panel puts it in: it can be heard, and it doesn't clip. */
import { expect, test } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { renderProject } from '../src/engine/offline.ts';
import { defaultInstrumentParams, instrumentById } from '../src/instruments/registry.ts';
import { addTrack, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';
import { packs } from '../src/sounds/catalogue.ts';
import { loopNotes } from '../src/sounds/fit.ts';
import type { Loop } from '../src/sounds/types.ts';
import { db, each, peak, rms, type Sound } from './instruments-render.ts';

const silent = new AudioStore(async () => undefined);

test.each(packs)('$name', async (pack) => {
  // The bar with the most notes on: the likeliest to clip, and a second of work instead of many.
  const bar = 240 / pack.bpm;
  const heard = await each(pack.sounds as Loop[], async (loop) => {
    const notes = loopNotes(loop, null, pack.bpm);
    const count = (i: number) => notes.filter((n) => Math.floor(n.start / bar) === i).length;
    const from = Array.from({ length: loop.bars }, (_, i) => i).reduce((a, b) => (count(b) > count(a) ? b : a)) * bar;
    const def = instrumentById(loop.on)!;
    const project = addTrack({ ...newProject(), bpm: pack.bpm }, {
      ...newTrack(def.pads ? 'drums' : 'instrument', loop.name), instrument: { id: def.id, params: defaultInstrumentParams(def) },
      regions: [newMidiRegion(0, bar, notes.filter((n) => n.start >= from && n.start < from + bar).map((n) => ({ ...n, start: n.start - from })))],
    });
    const out = await renderProject(project, silent, { end: bar });
    const sound = [0, 1].map((c) => { const data = new Float32Array(out.length); out.copyFromChannel(data, c); return data; }) as unknown as Sound;
    return { name: loop.name, on: loop.on, peak: db(peak(sound)), level: db(rms(sound)) };
  });
  if (process.env.LEVELS) process.stdout.write(heard.map((h) => `${pack.name} / ${h.name} (${h.on}): ${h.peak.toFixed(1)} ${h.level.toFixed(1)}\n`).join(''));
  expect(heard).toHaveLength(pack.sounds.length);
  expect(heard.filter((h) => !(h.peak <= 0 && h.level > -45))).toEqual([]);
});

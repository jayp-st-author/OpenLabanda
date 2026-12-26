/**
 * Measures finished beats as sound. Eight test files share the work, so that none takes long. A whole beat takes half a
 * minute and more to render, so these are the last two bars of the first verse and four bars of the last hook, the fullest section.
 */
import { expect, test } from 'vitest';
import { AudioStore } from '../src/engine/audio-store.ts';
import { integratedLufs } from '../src/engine/mastering.ts';
import { renderProject } from '../src/engine/offline.ts';
import type { Project } from '../src/model/types.ts';
import { beats, beatSong } from '../src/sounds/beats.ts';
import { db, each, peak, rms, type Sound } from './instruments-render.ts';

const silent = new AudioStore(async () => undefined);
async function hear(p: Project, start: number, end: number): Promise<Sound> {
  const out = await renderProject(p, silent, { start, end, tail: 0, groups: 1 });
  return [0, 1].map((c) => { const data = new Float32Array(out.length); out.copyFromChannel(data, c); return data; }) as unknown as Sound;
}

/** Beats `from` and `from + 1` of the sixteen. */
export function soundsRight(from: number): void {
  test.each(beats.slice(from, from + 2))('$name', async (beat) => {
    const p = beatSong(beat), bar = 240 / beat.bpm;
    const verse = beat.sections.find((s) => s.name === 'Verse')!, hook = beat.sections.findLast((s) => s.name.startsWith('Hook'))!;
    const parts = [await hear(p, (verse.bar + verse.bars - 3) * bar, (verse.bar + verse.bars - 1) * bar), await hear(p, hook.bar * bar, (hook.bar + 4) * bar)];
    const both = [0, 1].map((c) => { const [a, b] = parts.map((x) => x[c]!); const all = new Float32Array(a!.length + b!.length); all.set(a!); all.set(b!, a!.length); return all; }) as unknown as Sound;
    const loudness = integratedLufs({ numberOfChannels: 2, length: both[0].length, sampleRate: 44100, getChannelData: (c) => both[c as 0 | 1] as Float32Array<ArrayBuffer> })!;
    const top = db(peak(both));
    // Each track by itself, without the buses, in the bar where its first clip with a note begins.
    const quiet = (await each(p.tracks, async (t) => {
      const [clip] = t.regions, first = clip!.type === 'midi' ? clip!.start + clip!.notes[0]!.start : 0;
      const alone = await hear({ ...p, buses: [], tracks: [{ ...t, sends: [] }] }, first, first + bar);
      return { name: t.name, level: db(rms(alone)) };
    })).filter((t) => t.level < -70);
    if (process.env.LEVELS) process.stdout.write(`${beat.name}: ${loudness.toFixed(1)} LUFS, peak ${top.toFixed(1)}\n`);
    expect(quiet).toEqual([]);
    expect(top).toBeLessThan(-1);
    // No more than 3 LU apart, because all are within these.
    expect(loudness).toBeGreaterThan(-16);
    expect(loudness).toBeLessThan(-13);
  });
}

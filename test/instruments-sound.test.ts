/**
 * Notices when an instrument or a kit sounds different than before: songs were made with it, and imported songs were
 * measured with it. The table holds, for a short tune, the loudness of each half second and of its high end, in dB.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { InstrumentDef } from '../src/instruments/types.ts';
import { instruments } from '../src/instruments/registry.ts';
import { brightness, cut, db, render, rms } from './instruments-render.ts';
import { soft } from './soft-kit.ts';

const RENEW = 'npx vitest run test/instruments-sound.test.ts --mode renew';
const TABLE = new URL('./fixtures/instruments-sound.json', import.meta.url);
const tune: [pitch: number, start: number, duration: number, velocity: number][] = [
  [36, 0, 0.3, 0.9], [60, 0.3, 0.5, 0.6], [64, 0.3, 0.5, 0.7], [67, 0.313, 0.5, 0.8], [72, 0.6, 0.4, 1], [48, 1.1, 0.4, 0.3], [90, 1.6, 0.2, 0.7],
];

async function heard(def: InstrumentDef): Promise<number[]> {
  const sound = await render(def, 2, (node) => {
    if (def.pads) def.pads.forEach((p, i) => node.play(p.pitch, 0.4 + (i % 5) / 10, i * 0.09, 0.1));
    else for (const [pitch, start, duration, velocity] of tune) node.play(pitch, velocity, start, duration);
  });
  const all = [0, 0.5, 1, 1.5].map((from) => db(rms(cut(sound, from, from + 0.5))));
  return [...all, db(brightness(sound) * rms(sound))].map((v) => Math.round(Math.max(-90, v) * 100) / 100);
}

test('every instrument and kit sounds like it did', () => soft(async () => {
  const now: Record<string, number[]> = {};
  for (const def of instruments) if (def.id !== 'sampler') now[def.id] = await heard(def);
  if (import.meta.env.MODE === 'renew') {
    writeFileSync(TABLE, `{\n${Object.entries(now).map(([id, v]) => `  ${JSON.stringify(id)}: [${v.join(', ')}]`).join(',\n')}\n}\n`);
    return;
  }
  const then = JSON.parse(readFileSync(TABLE, 'utf8')) as Record<string, number[]>;
  // An instrument that is gone would leave songs without their sound.
  expect(Object.keys(then).filter((id) => !now[id])).toEqual([]);
  const changed = Object.entries(now).filter(([id, v]) => !then[id] || v.some((x, i) => Math.abs(x - then[id]![i]!) > 0.03));
  expect(changed.map(([id, v]) => `${id}: ${then[id]?.join(' ')} is now ${v.join(' ')}`), `If this is on purpose, run ${RENEW}`).toEqual([]);
}), 120_000);

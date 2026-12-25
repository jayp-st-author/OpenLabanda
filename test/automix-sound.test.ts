/** AutoMix through the real engine: what comes out is as loud as it was meant to be. */
import { expect, test } from 'vitest';
import { integratedLufs } from '../src/engine/mastering.ts';
import { renderProject } from '../src/engine/offline.ts';
import { newAudioRegion, newProject, newTrack } from '../src/model/ops.ts';
import type { Project } from '../src/model/types.ts';
import './ui-kit.ts';
import { bass, both, drums, guitar, voice } from './automix-kit.ts';

const S = 12;
const sounds = new Map(Object.entries({ Drums: both(drums(S, 0.9)), Bass: both(bass(S, 0.05)), 'Guitar 1': both(guitar(S, 0.8)), 'Guitar 2': both(guitar(S, 0.2, 1.01)), Vocals: both(voice(S, 0.03)) }));
const bad = (): Project => ({ ...newProject('Badly balanced'), tracks: [...sounds.keys()].map((name) => ({ ...newTrack('audio', name), id: name, regions: [newAudioRegion(name, 0, S, name)] })) });
const peakOf = (b: AudioBuffer) => Math.max(...[0, 1].map((c) => b.getChannelData(c).reduce((m, v) => Math.max(m, Math.abs(v)), 0)));

test('a badly balanced song ends near its targets, with room above it', async () => {
  const [work, apply] = [await import('../src/ui/automix/work.ts'), await import('../src/ui/automix/apply.ts')];
  const p = bad();
  await work.listen(p, sounds, new AbortController().signal, () => {});
  const chosen = { style: 'balanced', amount: 1, roles: {}, out: new Set<string>() } as const;
  const { plan, gains } = work.planFor(p, chosen)!;
  const mixed = apply.applyMix(p, plan, gains, chosen);
  const off: Record<string, number> = {};
  for (const m of plan.tracks) {
    const alone = await renderProject(mixed, sounds, { onlyTracks: [m.id], includeMaster: false, end: S, tail: 0 });
    off[m.id] = Math.round((integratedLufs(alone)! - m.target) * 10) / 10;
  }
  const peak = 20 * Math.log10(peakOf(await renderProject(mixed, sounds, { includeMaster: false })));
  if (process.env.AUTOMIX_LOG) console.log(off, peak, plan.tracks);
  for (const [name, db] of Object.entries(off)) expect(Math.abs(db), `${name} is off by ${db} dB`).toBeLessThan(2);
  expect(peak).toBeLessThan(-3);
  expect(peak).toBeGreaterThan(-12);

  // The other side of the comparison is as loud.
  const { song: before, equal } = await work.asLoud(apply.removeMix(mixed), mixed, sounds);
  expect(equal).toBe(true);
  const loud = async (x: Project) => integratedLufs(await renderProject(x, sounds, { start: 0, end: 8, tail: 0 }))!;
  expect(Math.abs(await loud(before) - await loud(mixed))).toBeLessThan(1);
});

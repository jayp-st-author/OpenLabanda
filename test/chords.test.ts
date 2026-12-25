import { expect, it } from 'vitest';
import { measure, PIECES } from './chord-songs.ts';

it('chords, arpeggios, two hands, strumming, pads and melodies become the notes that were played', async () => {
  const { cases, average } = await measure(PIECES);
  expect(average).toBeGreaterThanOrEqual(0.85);
  for (const c of cases.filter((c) => c.name.startsWith('melody'))) expect(c.extra, c.name).toBeLessThanOrEqual(1);
  // Louder and longer notes stay so.
  const pairs = cases.filter((c) => c.name === 'arpeggio, grand-piano' || c.name === 'arpeggio, steel-guitar').flatMap((c) => c.pairs);
  const mean = (loud: boolean) => { const v = pairs.filter(([n]) => n.velocity > 0.7 === loud).map(([, h]) => h.velocity); return v.reduce((a, b) => a + b, 0) / v.length; };
  expect(mean(true)).toBeGreaterThan(mean(false) * 1.05);
  const long = cases.filter((c) => /^(chords|two hands), .*piano/.test(c.name)).flatMap((c) => c.pairs);
  expect(long.reduce((sum, [n, h]) => sum + Math.abs(n.duration - h.duration), 0) / long.length).toBeLessThan(0.25);
}, 180_000);

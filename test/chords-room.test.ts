import { expect, it } from 'vitest';
import { measure, PIECES } from './chord-songs.ts';

it('with reverb', async () => {
  expect((await measure(PIECES, { reverb: 3 })).average).toBeGreaterThanOrEqual(0.75);
}, 180_000);

it('with a quiet hiss', async () => {
  const some = PIECES.map((p) => ({ ...p, instruments: p.instruments.slice(0, 1) }));
  expect((await measure(some, { noise: 0.002 })).average).toBeGreaterThanOrEqual(0.85);
}, 60_000);

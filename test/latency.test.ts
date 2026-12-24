/** Finding the clicks of the latency test in what the microphone heard. */
import { expect, it } from 'vitest';
import { clickRow, type Delay, findDelay } from '../src/engine/latency.ts';
import { noise, SR } from './engine-kit.ts';

/** What a microphone hears of the clicks, 0.1 s after recording began. `without` leaves clicks out. */
function heard(delay: number, { level = 0.5, hiss = 0, echo = 0, without = [] as number[], rate = SR, jitter = 0 } = {}) {
  const row = clickRow(rate);
  const out = noise(row.length + rate, 3).map((v) => v * hiss);
  const start = Math.round(0.1 * rate);
  const times = [0, 0.8, 1.65, 2.55, 3.35, 4.25, 5.1, 5.95];
  for (const [n, t] of times.entries()) {
    if (without.includes(n)) continue;
    const click = row.subarray(Math.round(t * rate), Math.round((t + 0.03) * rate));
    for (const [late, loud] of [[0, 1], [0.012, echo]] as const) {
      const at = start + Math.round((t + delay + late + jitter * n) * rate);
      click.forEach((v, i) => { if (at + i < out.length) out[at + i]! += v * level * loud; });
    }
  }
  return findDelay(out, rate, start);
}
const off = (found: Delay, delay: number) => ('delay' in found ? Math.abs(found.delay - delay) : found.problem);

it.each([0, 0.001, 0.0123, 0.143, 0.32, 0.5])('finds a delay of %f s', (delay) => {
  expect(off(heard(delay), delay)).toBeLessThan(1e-4);
  expect(off(heard(delay, { rate: 48000 }), delay)).toBeLessThan(1e-4);
});

it('finds it in noise as loud as the clicks, from far away and with the wires swapped', () => {
  expect(off(heard(0.143, { hiss: 0.1 }), 0.143)).toBeLessThan(5e-4);
  expect(off(heard(0.143, { level: 0.002, hiss: 0.0002 }), 0.143)).toBeLessThan(5e-4);
  expect(off(heard(0.143, { level: -0.3 }), 0.143)).toBeLessThan(1e-4);
});

it('does without up to three clicks', () => {
  expect(off(heard(0.143, { without: [2], hiss: 0.01 }), 0.143)).toBeLessThan(1e-4);
  expect(off(heard(0.143, { without: [0, 3, 7], hiss: 0.01 }), 0.143)).toBeLessThan(1e-4);
  expect(heard(0.143, { without: [0, 3, 6, 7], hiss: 0.05 })).toEqual({ problem: 'noise' });
});

it('takes the sound itself and not its echo, also when that is louder', () => {
  expect(off(heard(0.143, { echo: 0.8 }), 0.143)).toBeLessThan(1e-4);
  expect(off(heard(0.143, { echo: 1.5 }), 0.143)).toBeLessThan(1e-4);
});

it('says why it can\'t tell', () => {
  expect(heard(0.1, { level: 0 })).toEqual({ problem: 'quiet' });
  expect(heard(0.1, { level: 0, hiss: 0.002 })).toEqual({ problem: 'quiet' });
  expect(heard(0.1, { level: 0.02, hiss: 0.5 })).toEqual({ problem: 'noise' });
  expect(heard(0.1, { jitter: 0.001 })).toEqual({ problem: 'spread' });
  // Later than it looks for: the clicks land in the wait for the next one.
  expect(heard(0.86)).toEqual({ problem: 'spread' });
  expect(findDelay(new Float32Array(0), SR, 0)).toEqual({ problem: 'quiet' });
});

it('plays clicks that are quieter than music', () => {
  const peak = clickRow(SR).reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  expect(peak).toBeGreaterThan(0.19);
  expect(peak).toBeLessThanOrEqual(0.2);
});

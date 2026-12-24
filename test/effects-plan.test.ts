/** Changes planned ahead of time: taken back by `cancel`, and kept in the order of their times. */
import { describe, expect, test, vi } from 'vitest';
import { createAutoPitch } from '../src/effects/autopitch.ts';
import { buildChain } from '../src/effects/chain.ts';
import { Graph } from '../src/effects/kit.ts';
import type { EffectNode } from '../src/effects/types.ts';
import { SR, fx, near, render, samples, type Params } from './effects-helpers.ts';

const env = { bpm: 120 };
const item = (type: string, params: Params = {}) => ({ id: type, type, bypass: false, params });
const at = (o: Float32Array[], t: number) => o[0]![Math.round(t * SR)]!;
/** The largest difference between two sounds, from one second on. */
const apart = (a: Float32Array[], b: Float32Array[], from = 0) => {
  let most = 0;
  a.forEach((x, c) => { for (let i = Math.round(from * SR); i < x.length; i++) most = Math.max(most, Math.abs(x[i]! - b[c]![i]!)); });
  return most;
};
const jump = (o: Float32Array[]) => o[0]!.reduce((most, v, i) => (i ? Math.max(most, Math.abs(v - o[0]![i - 1]!)) : 0), 0);
const make = (id: string, params: Params, act: (n: EffectNode) => void) => (ctx: BaseAudioContext) => { const n = fx(id, params)(ctx); act(n); return n; };

const tone = samples(1.2, (t) => 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 3000 * t));
const ones = samples(2.2, () => 1);
const pump = { amount: 1, period: 'quarterNote' };

describe('cancel', () => {
  test('only the new values are heard after starting elsewhere', async () => {
    const filter = { filterType: 'lowpass', frequency: 8000 };
    const ahead = (n: EffectNode, from: number) => { for (let t = from; t < 1.1; t += 0.01) n.set('frequency', 8000 - t * 7000, t); };
    const [changed, wanted, gone, untouched] = await render([tone],
      make('filter', filter, (n) => { ahead(n, 0.1); n.cancel!(0.5); n.set('frequency', 6000, 0.5); }),
      make('filter', filter, (n) => { for (let t = 0.1; t < 0.4999; t += 0.01) n.set('frequency', 8000 - t * 7000, t); n.set('frequency', 6000, 0.5); }),
      make('filter', filter, (n) => { ahead(n, 0.1); n.cancel!(0.1); }),
      make('filter', filter, () => {}));
    expect(apart(changed!, wanted!)).toBeLessThan(1e-6);
    expect(apart(gone!, untouched!)).toBeLessThan(1e-6);
  });

  test('takes back what other settings were worked out from, and exchanged filters', async () => {
    const [values, plain, type, same, twice] = await render([tone],
      // Both knobs move one bell, so the second must not bring back the first one's forgotten value.
      make('three-band-eq', {}, (n) => { n.set('midFreq', 300, 0.6); n.cancel!(0.5); n.set('midGain', 12, 0.5); }),
      make('three-band-eq', {}, (n) => n.set('midGain', 12, 0.5)),
      make('filter', { filterType: 'lowpass', frequency: 900 }, (n) => {
        n.set('filterType', 'highpass', 0.6); n.set('filterType', 'bandpass', 0.8); n.cancel!(0.5); n.set('frequency', 1500, 0.5);
      }),
      make('filter', { filterType: 'lowpass', frequency: 900 }, (n) => n.set('frequency', 1500, 0.5)),
      make('filter', { filterType: 'lowpass', frequency: 900 }, (n) => { n.cancel!(0.5); n.cancel!(NaN); n.set('frequency', 1500, 0.5); n.cancel!(0.9); }));
    expect(apart(values!, plain!)).toBeLessThan(1e-6);
    expect(apart(type!, same!)).toBeLessThan(1e-6);
    expect(apart(twice!, same!)).toBeLessThan(1e-6);
  });

  test('covers planned song positions and speeds, without a click', async () => {
    const [kept, still, moved] = await render([ones],
      make('pump', pump, (n) => { n.sync!(0, 0); n.sync!(0.8, 3.3); n.set('period', 'eighthNote', 0.9); n.cancel!(0.7); }),
      make('pump', pump, (n) => n.sync!(0, 0)),
      // A position planned for just before the cancelled time stays.
      make('pump', pump, (n) => { n.sync!(0, 0); n.sync!(0.699, 0.2); n.set('amount', 0, 0.7); n.cancel!(0.7); }));
    expect(apart(kept!, still!)).toBeLessThan(1e-6);
    // Song second 0.5 sounds at 0.999.
    near([1.009, 1.509].map((t) => at(moved!, t)), [0, 0], 0.03);
    expect(jump(moved!)).toBeLessThan(0.01);
  });

  test('works while playing, and keeps what has been applied', async () => {
    const seen: Float32Array[][] = [];
    for (const live of [true, false]) {
      const [out] = await render([ones], (ctx) => {
        const n = fx('gain', { gain: 0 })(ctx);
        n.set('gain', -20, 0.2);
        if (live) n.set('gain', -40, 1);
        ctx.suspend(0.5).then(() => {
          // Both times are past or present by now.
          n.set('gain', -6);
          if (live) n.cancel!(0.1);
          void ctx.resume();
        });
        return n;
      });
      seen.push(out!);
    }
    expect(apart(seen[0]!, seen[1]!)).toBeLessThan(1e-6);
    near([at(seen[0]!, 0.45), at(seen[0]!, 2)], [0.1, 0.501], 0.005);
  });

  test('a live graph lets go of an exchanged node only once the new one is heard', () => {
    // Only a live context exchanges nodes by the clock, so this one stands in for it.
    const node = () => ({ on: true, gain: { value: 1, setTargetAtTime() {} }, connect: (to: unknown) => to, disconnect(from?: unknown) { if (!from) this.on = false; } });
    const ctx = { currentTime: 0.5, createGain: node };
    vi.useFakeTimers();
    try {
      const g = new Graph(ctx as unknown as BaseAudioContext, 120, {});
      const slot = g.slot();
      const [first, second, third] = [g.gain(), g.gain(), g.gain()];
      const on = () => [first, second, third].map((n) => (n as unknown as { on: boolean }).on);
      slot.load(first!, 0.5);
      g.plan((from) => slot.load(second!, from), 1);
      // Suspended: the clock on the wall goes on, the context's doesn't.
      vi.advanceTimersByTime(5000);
      expect(on()).toEqual([true, true, true]);
      g.cancel(0.8);
      expect(on()).toEqual([true, false, true]);
      ctx.currentTime = 1.5;
      vi.advanceTimersByTime(5000);
      expect(on()).toEqual([true, false, true]);
      g.plan((from) => slot.load(third!, from), 2);
      ctx.currentTime = 2.5;
      vi.advanceTimersByTime(5000);
      expect(on()).toEqual([false, false, true]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('works for auto pitch', async () => {
    const settings = { bypass: false, tonic: 0, scale: [0], strength: 1, mix: 1 };
    const sung = samples(1.2, (t) => [1, 2, 3].reduce((s, h) => s + (0.2 / h) * Math.sin(2 * Math.PI * 255 * h * t), 0));
    const [forgotten, plain, changed] = await render([sung], ...[1, 0, 2].map((what) => (ctx: BaseAudioContext) => {
      const n = createAutoPitch(ctx, settings);
      if (what) { n.set('tonic', 2, 0.4); n.set('mix', 0, 0.6); }
      if (what === 1) { n.cancel!(0.3); n.set('strength', 1, 0.3); }
      return n;
    }));
    expect(apart(forgotten!, plain!)).toBeLessThan(1e-6);
    expect(apart(changed!, plain!)).toBeGreaterThan(0.05);
  });

  test('a chain forgets steps and mix from that time on, but no position from before it', async () => {
    const list = [item('pitch-shifter'), item('pump', pump)];
    const chain = (act: (c: ReturnType<typeof buildChain>) => void) => (ctx: BaseAudioContext) => { const c = buildChain(ctx, list, 1, env); act(c); return c; };
    const [changed, plain] = await render([ones.map(() => 0.5)],
      chain((c) => {
        c.sync(0.3, 0);
        // Reaches the pump, behind the shifter's delay, only after the cancelled time.
        c.sync(0.7, 5.1);
        c.sync(0.9, 7.7);
        c.node('pump')!.set('amount', 0, 0.705);
        c.setMix(0, 0.8);
        c.cancel(0.704);
      }),
      chain((c) => { c.sync(0.3, 0); c.sync(0.7, 5.1); }));
    expect(apart(changed!, plain!)).toBeLessThan(1e-6);
  });
});

describe('changes made out of order', () => {
  test('a new speed uses the song position of its own time', async () => {
    const [turned, wanted, free, freeWanted] = await render([ones],
      make('pump', pump, (n) => { n.sync!(0, 0.2); n.sync!(1.5, 0.1); n.sync!(1.9, 0.1); n.set('period', 'halfNote', 0.6); }),
      make('pump', pump, (n) => { n.sync!(0, 0.2); n.set('period', 'halfNote', 0.6); n.sync!(1.5, 0.1); n.sync!(1.9, 0.1); }),
      make('tremolo', { rate: 2, depth: 1 }, (n) => { n.sync!(0, 0.2); n.sync!(1.5, 0.13); n.set('rate', 3.7, 0.6); }),
      make('tremolo', { rate: 2, depth: 1 }, (n) => { n.sync!(0, 0.2); n.set('rate', 3.7, 0.6); n.sync!(1.5, 0.13); }));
    // Half notes begin at song seconds 0 and 1; second 1 sounds at 0.8.
    near([at(turned!, 0.82)], [0], 0.03);
    expect(apart(turned!, wanted!)).toBeLessThan(1e-6);
    expect(apart(free!, freeWanted!)).toBeLessThan(1e-6);
  });

  test('a knob turned now does not bring a later step of another one forward', async () => {
    const [turned, wanted] = await render([tone],
      make('three-band-eq', {}, (n) => { n.set('midFreq', 3000, 0.8); n.set('midGain', 20, 0.3); }),
      make('three-band-eq', {}, (n) => { n.set('midGain', 20, 0.3); n.set('midFreq', 3000, 0.8); }));
    expect(apart(turned!, wanted!)).toBeLessThan(1e-6);
  });
});

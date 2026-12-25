/** Every instrument on our own Web Audio has to sound like on the real one. */
import { describe, expect, test } from 'vitest';
import { instruments } from '../src/instruments/registry.ts';
import { audio, noise, SR } from './engine-kit.ts';
import { cut, render } from './instruments-render.ts';
import { apart, both } from './soft-kit.ts';

const tone = (seed: number, hz: number) => noise(SR, seed).map((v, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / SR) + 0.08 * v);

// All times are on whole frames, see soft.test.ts.
describe('instruments sound the same', () => {
  test.each(instruments.filter((i) => i.id !== 'sampler'))('$id', async (def) => {
    const notes = def.pads ? def.pads.map((p) => p.pitch) : [36, 60, 64, 79];
    const [ours, theirs] = await both(() => render(def, 1.6, (n) => {
      notes.forEach((pitch, i) => n.play(pitch, 0.4 + 0.1 * (i % 5), 0.25 * (i % 5), 0.25));
      n.play(60, 0.8, 1.25, 0.25);
    }));
    const { level, off } = apart(ours, theirs);
    expect(level).toBeGreaterThan(-60);
    expect(off).toBeLessThan(-90);
  });

  const later = { reversed: true, normalised: true, loop: true, oneShot: false, offset: 0.1, length: 0.07, attack: 0.01, release: 0.1, tone: 3000 };
  test.each([['sampler', {}], ['sampler, pads with settings of their own', later]])('%s', async (_, own) => {
    const def = instruments.find((i) => i.id === 'sampler')!;
    const pad = { name: '', gain: 0.6, pan: 0.3, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true, ...own };
    const pads = [{ ...pad, pitch: 36, assetId: 'a' }, { ...pad, pitch: 38, assetId: 'b', tune: 3 }];
    const [ours, theirs] = await both(() => render(def, 1.2, (n) => {
      n.play(36, 0.9, 0.25, 0.25);
      n.play(38, 0.5, 0.5, 0.25);
      n.play(36, 0.7, 0.75, 0.25);
    }, { pads, audio: { a: audio(tone(4, 300), tone(5, 200)), b: audio(tone(6, 500)) } }));
    const { level, off } = apart(ours, theirs);
    expect(level).toBeGreaterThan(-50);
    expect(off).toBeLessThan(-100);
    expect(apart(cut(ours, 0, 0.24), cut(theirs, 0, 0.24)).level).toBeLessThan(-200);
  });
});

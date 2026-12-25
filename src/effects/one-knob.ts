import { audioParam, db, drive, dryWet, effect, glide, lerp, num, series, type Built, type Graph } from './kit.ts';
import { gainComputer } from './dynamics.ts';
import type { EffectCategory } from './types.ts';

function one(id: string, name: string, category: EffectCategory, about: string, build: (g: Graph) => Built) {
  return effect({ id: `one-knob-${id}`, name: `One-Knob ${name}`, category, bandlab: [], about, params: [num('amount', 'Amount', 0, 1, 0.4)], build });
}

// A gently driven, bass-leaning parallel path; equal-power blend and trim keep the loudness steady.
const warmth = one('warmth', 'Warmth', 'drive', 'Rounds off the edges and adds a little low-end weight.', (g) => {
  const clip = drive(g);
  const low = g.biquad('lowshelf', 180, undefined, 0);
  const high = g.biquad('highshelf', 5000, undefined, 0);
  const level = g.gain();
  series(clip.node, low, high, level);
  const mix = dryWet(g, { input: clip.node, output: level });
  return {
    input: mix.input, output: mix.output,
    on: { amount: (at) => {
      const a = g.n('amount');
      glide(clip.gain, db(7 * a), at); glide(low.gain, 2 * a, at); glide(high.gain, -a, at);
      glide(level.gain, db(-5.8 * a), at); mix.round(a, at);
    } },
  };
});

// Broad high-frequency shelves open the sound without the extra harmonics that made bright noise too loud.
const air = one('air', 'Air', 'eq', 'Lifts the top end for a clearer, more open sound.', (g) => {
  const high = g.biquad('highshelf', 6500, undefined, 0);
  const top = g.biquad('peaking', 12000, 0.65, 0);
  const out = g.gain();
  series(high, top, out);
  return {
    input: high, output: out,
    on: { amount: (at) => {
      const a = g.n('amount');
      glide(high.gain, 5 * a, at); glide(top.gain, 2 * a, at); glide(out.gain, db(-4 * a), at);
    } },
  };
});

// More onset and a little less tail brings hits forward; a small trim offsets the added peak energy.
const punch = one('punch', 'Punch', 'dynamics', 'Brings out attacks and keeps the tails tidy.', (g) => {
  const node = g.worklet('ol-transient');
  const out = g.gain();
  node.connect(out);
  return {
    input: node, output: out,
    on: { amount: (at) => {
      const a = g.n('amount');
      glide(audioParam(node, 'transient'), 6 * a, at); glide(audioParam(node, 'sustain'), -2 * a, at); glide(out.gain, db(-a), at);
    } },
  };
});

// A short, darkening repeat at an equal-power blend adds space without raising steady noise level.
const echo = one('echo', 'Echo', 'delay', 'Adds a quick repeat that sits behind the sound.', (g) => {
  const line = g.delay(0.18);
  const high = g.biquad('lowpass', 4500, -3);
  const back = g.gain(0);
  // Close the loop at `high` (its only exit) so loop timing matches Chromium and the soft renderer.
  series(back, line, high);
  high.connect(back);
  const mix = dryWet(g, { input: line, output: high });
  return {
    input: mix.input, output: mix.output,
    on: { amount: (at) => { const a = g.n('amount'); glide(back.gain, 0.3 * a, at); mix.round(a * 0.45, at); } },
  };
});

// A mid/side matrix widens existing stereo differences while conserving their total energy.
const width = one('width', 'Width', 'utility', 'Opens up the sides of a stereo sound.', (g) => {
  const input = g.stereo(), split = g.split(), merge = g.merge(), out = g.gain();
  input.connect(split);
  merge.connect(out);
  const gains = [0, 1, 2, 3].map(() => g.gain());
  gains.forEach((node, i) => { split.connect(node, i >> 1); node.connect(merge, 0, (i >> 1) ^ (i & 1)); });
  return {
    input, output: out,
    on: { amount: (at) => {
      const a = g.n('amount');
      gains.forEach((node, i) => glide(node.gain, i & 1 ? -a / 2 : 1 + a / 2, at));
      glide(out.gain, 1 / Math.sqrt(1 + a + a * a / 2), at);
    } },
  };
});

// Fewer bits and held samples add grit; equal-power mixing keeps its noise energy close to the dry path.
const crush = one('crush', 'Crush', 'creative', 'Adds sampled grit and digital edges.', (g) => {
  const node = g.worklet('ol-crush');
  const mix = dryWet(g, { input: node, output: node });
  return {
    input: mix.input, output: mix.output,
    on: { amount: (at) => {
      const a = g.n('amount');
      glide(audioParam(node, 'bits'), lerp(16, 4, a), at); glide(audioParam(node, 'hold'), lerp(1, 24, a), at); mix.round(a * 0.75, at);
    } },
  };
});

// Slow, gentle compression holds a mix together; make-up grows with reduction instead of making the knob a volume control.
const glue = one('glue', 'Glue', 'dynamics', 'Gently evens out a mix so its parts hold together.', (g) => {
  const comp = gainComputer(g, { knee: 12, att: 0.02, rel: 0.18 });
  return {
    input: comp.node, output: comp.node,
    on: { amount: (at) => { const a = g.n('amount'); comp.set({ thr: -26 * a, slope: 0.5 * a, makeup: 2.2 * a }, at); } },
  };
});

export const oneKnobs = [warmth, air, punch, echo, width, crush, glue];

import { dryWet, effect, glide, lerp, num, series } from './kit.ts';
import { shifter } from './pitch.ts';
import { tank } from './reverb.ts';

export const shimmerReverb = effect({
  id: 'shimmer-reverb', name: 'Shimmer Reverb', category: 'reverb', bandlab: [],
  about: 'A reverb tail that blooms an octave above the sound.',
  params: [num('size', 'Size', 0, 1, 0.55), num('shimmer', 'Shimmer', 0, 1, 0.5), num('tone', 'Tone', 0, 1, 0.65), num('mix', 'Mix', 0, 1, 0.35)],
  build(g) {
    const input = g.stereo();
    const straight = g.gain(1);
    const pre = g.gain(0);
    const t = tank(g, -3.0103, null, 0.25);
    const octave = shifter(g, 12);
    const back = g.gain(0);
    // Input feeds the tank directly and, as Shimmer rises, through the octave shifter; a bounded fraction of the tail loops back.
    // Close the loop at t.output (its only exit) so loop delay timing matches Chromium and the soft renderer.
    series(input, straight, t.input);
    series(input, pre, octave.input);
    series(octave.output, g.delay(0.02), t.input);
    back.connect(octave.input);
    t.output.connect(back);
    const mix = dryWet(g, { input, output: t.output });
    return {
      input: mix.input, output: mix.output,
      on: {
        size: (at) => t.decay(lerp(0.6, 3.4, g.n('size')), at),
        shimmer: (at) => {
          const s = g.n('shimmer');
          glide(straight.gain, 1 - 0.55 * s, at, 0.05);
          glide(pre.gain, 0.8 * s, at, 0.05);
          glide(back.gain, 0.22 * s, at, 0.05);
        },
        tone: (at) => t.damp(lerp(1800, 14000, g.n('tone')), at),
        mix: (at) => mix.mix(g.n('mix'), at),
      },
    };
  },
});

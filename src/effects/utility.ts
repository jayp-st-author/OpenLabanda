import { db, effect, glide, num, series } from './kit.ts';

const gain = effect({
  id: 'gain', name: 'Gain', category: 'utility', match: 'measured', bandlab: ['gain', 'gain2'],
  about: 'Plain volume, anywhere in the chain.',
  params: [num('gain', 'Gain', -60, 24, 0, 'dB')],
  build(g) {
    const node = g.gain();
    return { input: node, output: node, on: { gain: (at) => glide(node.gain, db(g.n('gain')), at) } };
  },
});

const stereoWidener = effect({
  id: 'stereo-widener', name: 'Stereo Widener', category: 'utility', bandlab: ['stereoSpreader'],
  about: 'Spreads lows and highs separately, and still adds up in mono.',
  params: [
    num('lowerIntensity', 'Low Width', 0, 1, 0.2), num('upperIntensity', 'High Width', 0, 1, 0.5),
    num('upperFrequency', 'Split', 100, 10000, 1000, 'Hz', 'log'),
  ],
  build(g) {
    const input = g.stereo();
    const split = g.split();
    const side = g.mono();
    const low = g.biquad('lowpass', 1000, -6);
    const high = g.biquad('highpass', 1000, -6);
    const lowGain = g.gain();
    const highGain = g.gain();
    const merge = g.merge();
    const output = g.gain();
    input.connect(output);
    input.connect(split);
    // The real difference between the sides, plus a delayed copy so mono sound opens up too.
    const right = g.gain(-0.5);
    const left = g.gain(0.5);
    split.connect(left, 0);
    split.connect(right, 1);
    left.connect(side);
    right.connect(side);
    series(input, g.mono(0.5), g.delay(0.011), side);
    // What is added left is taken away right.
    side.connect(low).connect(lowGain);
    side.connect(high).connect(highGain);
    for (const band of [lowGain, highGain]) {
      band.connect(merge, 0, 0);
      series(band, g.gain(-1)).connect(merge, 0, 1);
    }
    merge.connect(output);
    return {
      input, output,
      on: {
        lowerIntensity: (at) => glide(lowGain.gain, g.n('lowerIntensity'), at),
        upperIntensity: (at) => glide(highGain.gain, g.n('upperIntensity'), at),
        upperFrequency: (at) => { glide(low.frequency, g.n('upperFrequency'), at); glide(high.frequency, g.n('upperFrequency'), at); },
      },
    };
  },
});

export const utility = [gain, stereoWidener];

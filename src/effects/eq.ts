import { between, db, effect, flag, glide, morphFilter, num, pick, series } from './kit.ts';

export const FILTER_TYPES = {
  lowpass: 'Low Pass', highpass: 'High Pass', bandpass: 'Band Pass', lowshelf: 'Low Shelf', highshelf: 'High Shelf', peaking: 'Bell',
  notch: 'Notch', allpass: 'All Pass',
};

/** Measured: what a slider setting really does to a bell's height (dB) and width (octaves). */
const HEIGHT: [number, number][] = [[0, 0], [3, 2.6], [6, 4.5], [12, 10.5], [15, 18.3]];
const WIDTH: [number, number][] = [[3, 3.2], [6, 3], [12, 1.9], [15, 1.4]];
const BELLS = [100, 200, 400, 800, 1600, 3200];

const graphicEq = effect({
  id: 'graphic-eq-7', name: '7-Band Graphic EQ', category: 'eq', match: 'measured', bandlab: ['bossGE7'],
  about: 'Seven sliders. Small moves are broad and gentle, big ones get narrow and strong.',
  params: [
    ...[...BELLS, 6400].map((f) => num(`gainAt${f}Hz`, f < 1000 ? `${f}` : `${f / 1000}k`, -15, 15, 0, 'dB')),
    num('level', 'Level', -30, 30, 0, 'dB'),
  ],
  build(g) {
    const bells = BELLS.map((f) => g.biquad('peaking', f, 1, 0));
    const top = g.biquad('highshelf', 1200, undefined, 0);
    const out = g.gain();
    series(...bells, top, out);
    return {
      input: bells[0]!, output: out,
      on: {
        ...Object.fromEntries(BELLS.map((f, i) => [`gainAt${f}Hz`, (at: number) => {
          const v = g.n(`gainAt${f}Hz`);
          glide(bells[i]!.gain, Math.sign(v) * between(HEIGHT, Math.abs(v)), at);
          glide(bells[i]!.Q, 1 / (2 * Math.sinh((Math.LN2 / 2) * between(WIDTH, Math.abs(v)))), at);
        }])),
        gainAt6400Hz: (at) => glide(top.gain, (g.n('gainAt6400Hz') * 8.6) / 12, at),
        level: (at) => glide(out.gain, db(g.n('level')), at),
      },
    };
  },
});

const threeBand = effect({
  id: 'three-band-eq', name: '3-Band EQ', category: 'eq', match: 'measured', bandlab: ['threeBandEq'],
  about: 'Bass, mids and treble, with a movable middle.',
  params: [
    num('lowGain', 'Low', -30, 30, 0, 'dB'), num('midGain', 'Mid', -30, 30, 0, 'dB'), num('highGain', 'High', -30, 30, 0, 'dB'),
    num('lowFreq', 'Low Frequency', 20, 2000, 220, 'Hz', 'log'), num('midFreq', 'Mid Frequency', 100, 8000, 1000, 'Hz', 'log'),
    num('midQ', 'Mid Focus', 0.1, 10, 1.2, '', 'log'), num('highFreq', 'High Frequency', 1000, 20000, 7000, 'Hz', 'log'),
  ],
  build(g) {
    const low = g.biquad('lowshelf', 220);
    const mid = g.biquad('peaking', 1000);
    const high = g.biquad('highshelf', 7000);
    series(low, mid, high);
    return {
      input: low, output: high,
      on: {
        'lowGain lowFreq': (at) => { glide(low.gain, g.n('lowGain'), at); glide(low.frequency, g.n('lowFreq'), at); },
        'midGain midFreq midQ': (at) => {
          glide(mid.gain, g.n('midGain'), at); glide(mid.frequency, g.n('midFreq'), at); glide(mid.Q, g.n('midQ'), at);
        },
        'highGain highFreq': (at) => { glide(high.gain, g.n('highGain'), at); glide(high.frequency, g.n('highFreq'), at); },
      },
    };
  },
});

const cutsAndBell = effect({
  id: 'cuts-and-bell-eq', name: 'Cuts & Bell EQ', category: 'eq', match: 'measured', bandlab: ['threeBandEq2'],
  about: 'Trim both ends of the spectrum and shape one spot in between.',
  params: [
    num('hpfFreq', 'Low Cut', 10, 10000, 20, 'Hz', 'log'), num('lpfFreq', 'High Cut', 100, 22000, 20000, 'Hz', 'log'),
    num('peakFreq', 'Bell Frequency', 20, 20000, 1000, 'Hz', 'log'), num('peakGain', 'Bell Gain', -30, 30, 0, 'dB'),
    num('peakQ', 'Bell Focus', 0.1, 20, 1, '', 'log'),
  ],
  build(g) {
    const low = g.biquad('highpass', 20);
    const bell = g.biquad('peaking', 1000);
    const high = g.biquad('lowpass', 20000);
    series(low, bell, high);
    return {
      input: low, output: high,
      on: {
        hpfFreq: (at) => glide(low.frequency, g.n('hpfFreq'), at),
        lpfFreq: (at) => glide(high.frequency, g.n('lpfFreq'), at),
        'peakFreq peakGain peakQ': (at) => {
          glide(bell.frequency, g.n('peakFreq'), at); glide(bell.gain, g.n('peakGain'), at); glide(bell.Q, g.n('peakQ'), at);
        },
      },
    };
  },
});

const filter = effect({
  id: 'filter', name: 'Filter', category: 'eq', match: 'measured', bandlab: ['filter'],
  about: 'One filter of any kind, good for sweeps.',
  params: [
    pick('filterType', 'Type', FILTER_TYPES), num('frequency', 'Frequency', 10, 22000, 1000, 'Hz', 'log'),
    num('q', 'Resonance', 0, 30, 1), num('gain', 'Gain', -40, 40, 0, 'dB'),
  ],
  build(g) {
    const f = morphFilter(g);
    // High and low passes take resonance in dB. Other filters need a positive Q.
    const now = () => [g.n('frequency'), Math.max(['highpass', 'lowpass'].includes(g.s('filterType')) ? 0 : 0.0001, g.n('q')), g.n('gain')] as const;
    return {
      input: f.input, output: f.output,
      on: { filterType: (at) => f.load(g.s('filterType') as BiquadFilterType, ...now(), at), 'frequency q gain': (at) => f.set(...now(), at) },
    };
  },
});

const POINTS = [40, 100, 250, 600, 1500, 3500, 7000, 12000];

const parametricEq = effect({
  id: 'parametric-eq', name: '8-Point EQ', category: 'eq', match: 'measured', bandlab: ['visualEq'],
  about: 'Eight points you can place anywhere on the curve.',
  params: POINTS.flatMap((freq, i) => [
    flag(`filter${i}Active`, `Point ${i + 1}`),
    pick(`filter${i}Type`, `Point ${i + 1} Type`, FILTER_TYPES, i === 0 ? 'highpass' : i === 7 ? 'lowpass' : 'peaking'),
    num(`filter${i}Freq`, `Point ${i + 1} Frequency`, 10, 22000, freq, 'Hz', 'log'),
    num(`filter${i}Gain`, `Point ${i + 1} Gain`, -40, 40, 0, 'dB'), num(`filter${i}Bandwidth`, `Point ${i + 1} Focus`, 0.0001, 30, 1),
  ]),
  build(g) {
    const points = POINTS.map(() => morphFilter(g));
    points.forEach((p, i) => { if (i) points[i - 1]!.output.connect(p.input); });
    return {
      input: points[0]!.input, output: points[7]!.output,
      on: Object.fromEntries(points.flatMap((p, i) => {
        const key = `filter${i}`;
        const now = () => [g.n(`${key}Freq`), g.n(`${key}Bandwidth`), g.n(`${key}Gain`)] as const;
        return [
          [`${key}Active ${key}Type`, (at: number) => p.load(g.b(`${key}Active`) ? g.s(`${key}Type`) as BiquadFilterType : null, ...now(), at)],
          [`${key}Freq ${key}Bandwidth ${key}Gain`, (at: number) => p.set(...now(), at)],
        ];
      })),
    };
  },
});

export const eq = [graphicEq, threeBand, cutsAndBell, filter, parametricEq];

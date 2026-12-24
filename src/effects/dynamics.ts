import { audioParam, between, db, drive, effect, flag, glide, lerp, num, pick, series, type Graph } from './kit.ts';
import { DRIVE_FRAMES } from './processors.ts';

type Knob = 'thr' | 'slope' | 'knee' | 'makeup' | 'att' | 'rel' | 'range' | 'expThr' | 'expSlope' | 'shut';

/** The gain computer from processors.ts. `set` changes any of its settings at once. */
export function gainComputer(g: Graph, start: Partial<Record<Knob, number>>, options: object = {}, inputs = 1) {
  const node = g.worklet('ol-dynamics', options, inputs);
  const set = (values: Partial<Record<Knob, number>>, at: number) => {
    for (const [name, value] of Object.entries(values)) glide(audioParam(node, name), value, at);
  };
  set(start, -1);
  return { node, set };
}

/** The compressor from processors.ts that follows every sample; `back` listens to its own output. */
function squeezer(g: Graph, back: boolean, start: Partial<Record<Knob, number>> = {}, inputs = 1) {
  const node = g.worklet('ol-squeeze', { back }, inputs);
  const set = (values: Partial<Record<Knob, number>>, at: number) => {
    for (const [name, value] of Object.entries(values)) glide(audioParam(node, name), value, at);
  };
  set(start, -1);
  return { node, set };
}

/** Frames this browser's own compressor delays the sound by; they don't all look equally far ahead. */
export async function measureCompressorFrames(sampleRate = 44100): Promise<number> {
  const ctx = new OfflineAudioContext(1, 4096, sampleRate);
  const click = ctx.createBuffer(1, 1, sampleRate);
  click.getChannelData(0)[0] = 0.01;
  const source = new AudioBufferSourceNode(ctx, { buffer: click });
  source.connect(new DynamicsCompressorNode(ctx, { threshold: 0, ratio: 1 })).connect(ctx.destination);
  source.start();
  const out = new Float32Array(4096);
  (await ctx.startRendering()).copyFromChannel(out, 0);
  return out.reduce((best, v, i) => (Math.abs(v) > Math.abs(out[best]!) ? i : best), 0);
}

const attack = (max = 1, def = 0.003) => num('attack', 'Attack', 0.001, max, def, 's', 'log');
const release = (max = 1, def = 0.25) => num('release', 'Release', 0.01, max, def, 's', 'log');

const compressor = effect({
  id: 'compressor', name: 'Compressor', category: 'dynamics', match: 'measured', bandlab: ['compressor'],
  about: 'Evens out loud and quiet moments, with automatic make-up gain.',
  params: [
    num('threshold', 'Threshold', -60, 0, -24, 'dB'), num('ratio', 'Ratio', 1, 20, 4, ':1', 'log'), num('knee', 'Knee', 0, 40, 10, 'dB'),
    attack(), release(), num('makeupGain', 'Output', 0.1, 8, 1, '×', 'log'),
  ],
  build(g) {
    const comp = g.compressor();
    const out = g.gain();
    comp.connect(out);
    const names = ['threshold', 'ratio', 'knee', 'attack', 'release'] as const;
    return {
      input: comp, output: out,
      // Browsers look 6 ms ahead.
      latency: Math.floor(0.006 * g.ctx.sampleRate) / g.ctx.sampleRate,
      on: {
        ...Object.fromEntries(names.map((name) => [name, (at: number) => glide(comp[name], g.n(name), at)])),
        makeupGain: (at) => glide(out.gain, g.n('makeupGain'), at),
      },
    };
  },
});

/**
 * Measured on real recordings, to -37 dB: it listens to its own output, twice the setting t below full
 * scale, with a very soft knee, and adds a flat 0.3|t| dB. Because it hears itself, a ratio r ends up as
 * 2 - 1/r between input and output.
 */
const easy = (threshold: number, ratio: number, makeup: number) => ({
  thr: -2.3 - 2 * Math.abs(threshold), slope: 1 - 1 / ratio, makeup: 0.3 * Math.abs(threshold) + makeup,
});
const EASY_KNEE = 27;

const smoothCompressor = effect({
  id: 'smooth-compressor', name: 'Smooth Compressor', category: 'dynamics', match: 'measured', bandlab: ['backCompr'],
  about: 'A forgiving compressor that gets louder and denser as you turn the threshold away from zero.',
  params: [
    num('threshold', 'Threshold', -30, 30, -10, 'dB'), num('ratio', 'Ratio', 1, 20, 4, ':1', 'log'), attack(1, 0.02), release(3, 0.3),
    num('makeupGain', 'Make-up', -12, 24, 0, 'dB'),
  ],
  build(g) {
    const c = squeezer(g, true, { knee: EASY_KNEE });
    return {
      input: c.node, output: c.node,
      on: {
        'threshold ratio makeupGain': (at) => c.set(easy(g.n('threshold'), g.n('ratio'), g.n('makeupGain')), at),
        'attack release': (at) => c.set({ att: g.n('attack') / 10, rel: g.n('release') }, at),
      },
    };
  },
});

const leveler = effect({
  id: 'leveler', name: 'Opto Leveler', category: 'dynamics', match: 'measured', bandlab: ['la2aCompr'],
  about: 'Slow, gentle levelling for vocals and bass.',
  params: [
    num('threshold', 'Peak Reduction', 0, 40, 15, 'dB'), num('makeupGain', 'Gain', -12, 24, 0, 'dB'),
    pick('mode', 'Mode', { compress: 'Compress', limit: 'Limit' }),
  ],
  build(g) {
    const c = squeezer(g, true, { knee: EASY_KNEE, att: 0.0033, rel: 0.28 });
    return {
      input: c.node, output: c.node,
      on: { 'threshold makeupGain mode': (at) => c.set(easy(g.n('threshold'), g.s('mode') === 'limit' ? 10 : 4, g.n('makeupGain')), at) },
    };
  },
});

const peakCompressor = effect({
  id: 'peak-compressor', name: 'Fast Peak Compressor', category: 'dynamics', match: 'measured', bandlab: ['compr1176'],
  about: 'Very fast compression with bite: push the input to squeeze harder.',
  params: [
    num('gain', 'Input', 0, 36, 9, 'dB'), num('makeup', 'Output', -24, 12, 0, 'dB'),
    num('attack', 'Attack Speed', 0, 7, 4), num('release', 'Release Speed', 0, 7.5, 4),
    pick('ratio', 'Ratio', { 4: '4:1', 8: '8:1', 12: '12:1', 20: '20:1' }, '4'),
  ],
  build(g) {
    const c = squeezer(g, false);
    return {
      input: c.node, output: c.node,
      on: {
        'gain makeup ratio': (at) => c.set({ thr: -8 - g.n('gain'), makeup: g.n('gain') + g.n('makeup') + 1.4, slope: 1 - 1 / Number(g.s('ratio')) }, at),
        'attack release': (at) => c.set({ att: lerp(0.00008, 0.00002, g.n('attack') / 7), rel: lerp(0.18, 0.12, g.n('release') / 7.5) }, at),
      },
    };
  },
});

const compander = effect({
  id: 'compander', name: 'Compander', category: 'dynamics', bandlab: ['compander'],
  about: 'Squeezes loud sound and pushes quiet sound further down.',
  params: [
    num('comprThreshold', 'Compress Above', -40, 40, -18, 'dB'), num('expThreshold', 'Expand Below', -90, 0, -60, 'dB'),
    num('makeupGain', 'Make-up', -12, 24, 0, 'dB'),
    pick('mode', 'Mode', { dynamic: 'Dynamic', compressedGater: 'Tight Gate', brokenSpeaker: 'Broken Speaker' }),
  ],
  build(g) {
    const c = gainComputer(g, { knee: 6, att: 0.005, rel: 0.12 });
    const dirt = drive(g, 1, 1);
    const clean = g.gain();
    const dirty = g.gain(0);
    const out = g.gain();
    series(c.node, g.delay(DRIVE_FRAMES / g.ctx.sampleRate), clean, out);
    series(c.node, dirt.node, g.biquad('bandpass', 1400, 0.8), dirty, out);
    return {
      input: c.node, output: out, latency: DRIVE_FRAMES / g.ctx.sampleRate,
      on: {
        'comprThreshold expThreshold makeupGain mode': (at) => {
          const mode = g.s('mode');
          const broken = mode === 'brokenSpeaker';
          c.set({
            thr: -Math.abs(g.n('comprThreshold')), slope: mode === 'dynamic' ? 0.75 : 0.9, makeup: g.n('makeupGain'),
            expThr: g.n('expThreshold'), expSlope: mode === 'dynamic' ? 1 : 5, rel: mode === 'dynamic' ? 0.12 : 0.04,
          }, at);
          glide(dirt.gain, broken ? 12 : 1, at);
          glide(clean.gain, broken ? 0 : 1, at);
          glide(dirty.gain, broken ? 0.7 : 0, at);
        },
      },
    };
  },
});

const gate = effect({
  id: 'gate', name: 'Noise Gate', category: 'dynamics', match: 'measured', bandlab: ['expGate'],
  about: 'Closes between phrases so noise and spill disappear.',
  params: [num('threshold', 'Threshold', -90, 0, -45, 'dB'), attack(0.5, 0.002), release(2, 0.2)],
  build(g) {
    // Measured in the pauses of a song: shut it still lets through a little, and takes half a second to get there.
    const c = gainComputer(g, { expSlope: 0.6 }, { gate: 36 });
    return {
      input: c.node, output: c.node,
      on: {
        threshold: (at) => c.set({ expThr: 0.7 * g.n('threshold'), shut: g.n('threshold') - 3 }, at),
        'attack release': (at) => c.set({ att: g.n('attack'), rel: g.n('release') }, at),
      },
    };
  },
});

const deEsser = effect({
  id: 'de-esser', name: 'De-Esser', category: 'dynamics', match: 'measured', bandlab: ['deEsser'],
  about: 'Turns the voice down for a moment when an S is too sharp.',
  params: [num('frequency', 'Listen Above', 1000, 16000, 5000, 'Hz', 'log'), num('threshold', 'Threshold', -60, 0, -25, 'dB')],
  build(g) {
    const input = g.gain();
    // Measured: the leveler's own compressor without make-up, hearing only what is above the frequency.
    const c = squeezer(g, true, { knee: EASY_KNEE, att: 0.0004, rel: 0.055 }, 2);
    const band = g.biquad('highpass', 5000, -3.0103);
    input.connect(c.node);
    series(input, band).connect(c.node, 0, 1);
    return {
      input, output: c.node,
      on: {
        frequency: (at) => glide(band.frequency, g.n('frequency'), at),
        threshold: (at) => c.set({ ...easy(g.n('threshold'), 4, 0), makeup: 0 }, at),
      },
    };
  },
});

const squealTamer = effect({
  id: 'squeal-tamer', name: 'Squeal Tamer', category: 'dynamics', bandlab: ['antiSqueal'],
  about: 'Rounds off whistling guitar feedback and piercing highs.',
  params: [num('amount', 'Amount', 0, 1, 0.3)],
  build(g) {
    // Measured at one setting: four plain low passes in a row, at 3785 Hz for 0.27. The rest of the way is a guess.
    const cuts = [0, 1, 2, 3].map(() => g.biquad('lowpass', 20000, -3.0103));
    series(...cuts);
    const cutoff = (amount: number) => 2 ** between([[0, Math.log2(20000)], [0.27, Math.log2(3785)], [1, Math.log2(1000)]], amount);
    return { input: cuts[0]!, output: cuts[3]!, on: { amount: (at) => cuts.forEach((c) => glide(c.frequency, cutoff(g.n('amount')), at)) } };
  },
});

const loudnessLimiter = effect({
  id: 'loudness-limiter', name: 'Loudness Limiter', category: 'dynamics', bandlab: ['masteringLimiter'],
  about: 'Pushes a mix louder without letting peaks through.',
  params: [
    num('gain', 'Drive', -12, 24, 3, 'dB'), attack(0.5, 0.002), release(2, 0.1), num('enhance', 'Enhance', 0, 10, 0), flag('softKnee', 'Soft Knee', true),
    num('masterLevel', 'Output', -24, 6, 0, 'dB'),
  ],
  build(g) {
    const input = g.gain();
    const low = g.biquad('lowshelf', 90, undefined, 0);
    const high = g.biquad('highshelf', 8000, undefined, 0);
    const ahead = Math.round(g.ctx.sampleRate * 0.003);
    const glue = gainComputer(g, { thr: -6, slope: 0.6 });
    const wall = gainComputer(g, { thr: -0.4, slope: 1, att: 0.0006, rel: 0.06 }, { ahead, ceiling: db(-0.3) });
    const output = g.gain();
    series(input, low, high, glue.node, wall.node, output);
    return {
      input, output, latency: ahead / g.ctx.sampleRate,
      on: {
        gain: (at) => glide(input.gain, db(g.n('gain')), at),
        'attack release softKnee': (at) => glue.set({ att: g.n('attack'), rel: g.n('release'), knee: g.b('softKnee') ? 12 : 0 }, at),
        enhance: (at) => { glide(low.gain, g.n('enhance') * 0.3, at); glide(high.gain, g.n('enhance') * 0.4, at); },
        masterLevel: (at) => glide(output.gain, db(g.n('masterLevel')), at),
      },
    };
  },
});

const cleanLimiter = effect({
  id: 'clean-limiter', name: 'Clean Limiter', category: 'dynamics', bandlab: ['cleanLimiter'],
  about: 'A transparent ceiling that nothing gets past.',
  params: [
    num('input', 'Input', -24, 24, 0, 'dB'), num('threshold', 'Ceiling', -40, 0, -1, 'dB'),
    pick('attack', 'Attack', { slow: 'Slow', medium: 'Medium', fast: 'Fast' }, 'medium'),
    pick('release', 'Release', { slow: 'Slow', medium: 'Medium', fast: 'Fast' }, 'medium'),
    pick('type', 'Character', { neutral: 'Neutral', lowfreqEmph: 'Low-End Lift' }), flag('truePeak', 'True-Peak Margin'),
  ],
  build(g) {
    const input = g.gain();
    const shelf = g.biquad('lowshelf', 120, undefined, 0);
    const ahead = Math.round(g.ctx.sampleRate * 0.005);
    // The ceiling of the processor is 1, so scale into and out of it.
    const c = gainComputer(g, { thr: -0.1, slope: 1 }, { ahead, ceiling: 1 });
    const output = g.gain();
    series(input, shelf, c.node, output);
    const attacks: Record<string, number> = { slow: 0.0018, medium: 0.001, fast: 0.0004 };
    const releases: Record<string, number> = { slow: 0.4, medium: 0.12, fast: 0.03 };
    return {
      input, output, latency: ahead / g.ctx.sampleRate,
      on: {
        'input threshold truePeak': (at) => {
          const ceiling = g.n('threshold') - (g.b('truePeak') ? 0.7 : 0);
          glide(input.gain, db(g.n('input') - ceiling), at);
          glide(output.gain, db(ceiling), at);
        },
        'attack release': (at) => c.set({ att: attacks[g.s('attack')]!, rel: releases[g.s('release')]! }, at),
        type: (at) => glide(shelf.gain, g.s('type') === 'lowfreqEmph' ? 2 : 0, at),
      },
    };
  },
});

const BANDS = [0, 1, 2, 3];
const BAND_NAMES = ['Low', 'Low Mid', 'High Mid', 'High'];

const multiband = effect({
  id: 'multiband-compressor', name: 'Multiband Compressor', category: 'dynamics', bandlab: ['multibandComp2'],
  about: 'Four compressors, each for its own part of the spectrum.',
  params: [
    num('main_inputGain', 'Input', -24, 24, 0, 'dB'), num('main_outputGain', 'Output', -24, 24, 0, 'dB'),
    num('crossover0', 'Low / Low Mid', 20, 1000, 120, 'Hz', 'log'), num('crossover1', 'Low Mid / High Mid', 100, 6000, 1000, 'Hz', 'log'),
    num('crossover2', 'High Mid / High', 1000, 18000, 5000, 'Hz', 'log'),
    ...BANDS.flatMap((i) => [
      num(`band${i}_threshold`, `${BAND_NAMES[i]} Threshold`, -60, 0, -20, 'dB'), num(`band${i}_ratio`, `${BAND_NAMES[i]} Ratio`, 1, 20, 2, ':1', 'log'),
      num(`band${i}_attack`, `${BAND_NAMES[i]} Attack`, 0.1, 500, 10, 'ms', 'log'), num(`band${i}_release`, `${BAND_NAMES[i]} Release`, 5, 2000, 120, 'ms', 'log'),
      num(`band${i}_makeupGain`, `${BAND_NAMES[i]} Make-up`, -24, 24, 0, 'dB'), flag(`band${i}_solo`, `${BAND_NAMES[i]} Solo`),
    ]),
  ],
  build(g) {
    const input = g.gain();
    const output = g.gain();
    const cuts: BiquadFilterNode[][] = [[], [], []];
    const cut = (cross: number, type: BiquadFilterType, times = 2) => Array.from({ length: times }, () => {
      const f = g.biquad(type, 1000, type === 'allpass' ? Math.SQRT1_2 : -3.0103);
      cuts[cross]!.push(f);
      return f;
    });
    const bands = BANDS.map(() => gainComputer(g, { knee: 6 }));
    const outs = BANDS.map(() => g.gain());
    // Split in the middle, then each half again. The all-pass gives each half the phase turn the
    // other one gets from its second split, so the bands add up flat.
    const low = series(input, ...cut(1, 'lowpass'), ...cut(2, 'allpass', 1));
    const high = series(input, ...cut(1, 'highpass'), ...cut(0, 'allpass', 1));
    series(low, ...cut(0, 'lowpass'), bands[0]!.node);
    series(low, ...cut(0, 'highpass'), bands[1]!.node);
    series(high, ...cut(2, 'lowpass'), bands[2]!.node);
    series(high, ...cut(2, 'highpass'), bands[3]!.node);
    BANDS.forEach((i) => series(bands[i]!.node, outs[i]!, output));
    return {
      input, output,
      on: {
        main_inputGain: (at) => glide(input.gain, db(g.n('main_inputGain')), at),
        main_outputGain: (at) => glide(output.gain, db(g.n('main_outputGain')), at),
        ...Object.fromEntries(cuts.map((filters, i) => [
          `crossover${i}`, (at: number) => filters.forEach((f) => glide(f.frequency, g.n(`crossover${i}`), at)),
        ])),
        ...Object.fromEntries(BANDS.map((i) => [
          ['threshold', 'ratio', 'attack', 'release', 'makeupGain'].map((k) => `band${i}_${k}`).join(' '),
          (at: number) => bands[i]!.set({
            thr: g.n(`band${i}_threshold`), slope: 1 - 1 / g.n(`band${i}_ratio`), makeup: g.n(`band${i}_makeupGain`),
            att: g.n(`band${i}_attack`) / 1000, rel: g.n(`band${i}_release`) / 1000,
          }, at),
        ])),
        [BANDS.map((i) => `band${i}_solo`).join(' ')]: (at) => {
          const solo = BANDS.some((i) => g.b(`band${i}_solo`));
          outs.forEach((o, i) => glide(o.gain, !solo || g.b(`band${i}_solo`) ? 1 : 0, at));
        },
      },
    };
  },
});

const sustainer = effect({
  id: 'sustainer', name: 'Guitar Sustainer', category: 'dynamics', bandlab: ['rossCompr'],
  about: 'Pedal-style squeeze that makes notes ring longer.',
  params: [num('sustain', 'Sustain', 0, 40, 15, 'dB'), num('level', 'Level', -24, 24, 0, 'dB')],
  build(g) {
    const c = gainComputer(g, { slope: 0.85, knee: 8, att: 0.006, rel: 0.35 });
    return {
      input: c.node, output: c.node,
      on: { 'sustain level': (at) => c.set({ thr: -10 - g.n('sustain'), makeup: g.n('sustain') * 0.6 + g.n('level') }, at) },
    };
  },
});

const transientShaper = effect({
  id: 'transient-shaper', name: 'Transient Shaper', category: 'dynamics', bandlab: ['shaper'],
  about: 'More or less attack and tail, whatever the level. Made for drums.',
  params: [
    num('transientGain', 'Attack', -24, 24, 0, 'dB'), num('sustainGain', 'Sustain', -24, 24, 0, 'dB'), num('makeupGain', 'Output', -24, 24, 0, 'dB'),
  ],
  build(g) {
    const node = g.worklet('ol-transient');
    const out = g.gain();
    node.connect(out);
    return {
      input: node, output: out,
      on: {
        transientGain: (at) => glide(audioParam(node, 'transient'), g.n('transientGain'), at),
        sustainGain: (at) => glide(audioParam(node, 'sustain'), g.n('sustainGain'), at),
        makeupGain: (at) => glide(out.gain, db(g.n('makeupGain')), at),
      },
    };
  },
});

export const dynamics = [
  compressor, smoothCompressor, leveler, peakCompressor, compander, gate, deEsser, squealTamer, loudnessLimiter, cleanLimiter, multiband,
  sustainer, transientShaper,
];

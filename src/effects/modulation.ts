import { effect, glide, notePick, num, pick, series, sine, type Graph } from './kit.ts';

/** Two delay lines, one per side, whose times swing. `phase` is how far the right side runs ahead. */
export function swing(g: Graph, seconds: number, phase: number) {
  const input = g.stereo();
  const split = g.split();
  const merge = g.merge();
  input.connect(split);
  const sides = [0, phase].map((p, side) => {
    const line = g.delay(seconds, 0.1);
    // In step with the song, or it would sound different every time it is played.
    const lfo = g.cycle((x) => sine(x + p / (2 * Math.PI)));
    const depth = g.gain(0);
    lfo.node.connect(depth).connect(line.delayTime);
    split.connect(line, side);
    line.connect(merge, 0, side);
    return { lfo, depth };
  });
  return {
    input,
    output: merge,
    rate: (hz: number, at: number) => sides.forEach((s) => s.lfo.tempo(hz, at, true)),
    depth: (secs: number, at: number) => sides.forEach((s) => glide(s.depth.gain, secs, at, 0.05)),
  };
}

const chorus = effect({
  id: 'chorus', name: 'Chorus', category: 'modulation', bandlab: ['chorus'],
  about: 'Makes one sound feel like several playing together.',
  params: [num('rate', 'Rate', 0.01, 8, 0.4, 'Hz', 'log'), num('depth', 'Depth', 0, 1, 0.5)],
  build(g) {
    const input = g.gain();
    const output = g.gain();
    const voice = swing(g, 0.014, Math.PI / 2);
    input.connect(output);
    series(input, voice.input);
    series(voice.output, g.gain(0.8), output);
    return { input, output, on: { rate: (at) => voice.rate(g.n('rate'), at), depth: (at) => voice.depth(g.n('depth') * 0.006, at) } };
  },
});

const ensemble = effect({
  id: 'ensemble-chorus', name: 'Ensemble Chorus', category: 'modulation', bandlab: ['bossCE5'],
  about: 'A pedal chorus with its own tone controls.',
  params: [
    num('speed', 'Rate', 0.05, 10, 0.8, 'Hz', 'log'), num('depth', 'Depth', 0, 10, 5), num('wet', 'Effect Level', 0, 10, 5),
    num('low', 'Low', 0, 10, 5), num('high', 'High', 0, 10, 5),
  ],
  build(g) {
    const input = g.gain();
    const output = g.gain();
    const voice = swing(g, 0.011, Math.PI / 2);
    const low = g.biquad('lowshelf', 250, undefined, 0);
    const high = g.biquad('highshelf', 3000, undefined, 0);
    const wet = g.gain();
    input.connect(output);
    series(input, voice.input);
    series(voice.output, low, high, wet, output);
    return {
      input, output,
      on: {
        speed: (at) => voice.rate(g.n('speed'), at),
        depth: (at) => voice.depth(g.n('depth') * 0.0005, at),
        wet: (at) => glide(wet.gain, g.n('wet') / 7, at),
        low: (at) => glide(low.gain, (g.n('low') - 5) * 2.4, at),
        high: (at) => glide(high.gain, (g.n('high') - 5) * 2.4, at),
      },
    };
  },
});

const spatial = effect({
  id: 'spatial-chorus', name: 'Spatial Chorus', category: 'modulation', bandlab: ['dimensionD'],
  about: 'Width and movement you feel more than hear. Four settings, from subtle to rich.',
  params: [pick('preset', 'Setting', { '01': 'Subtle', '02': 'Open', '03': 'Wide', '04': 'Rich' })],
  build(g) {
    const input = g.stereo();
    const output = g.gain();
    // Measured: the middle passes unchanged, and the sides are the difference of two copies that swing together,
    // a moment apart. So close to each other they cancel in the lows, which stay in the middle.
    const voice = swing(g, 0.0056, 0.2);
    const split = g.split();
    const merge = g.merge();
    const side = g.gain(0.3);
    input.connect(output);
    series(input, voice.input);
    series(voice.output, g.biquad('lowpass', 9000, -3), split);
    split.connect(side, 0);
    const other = g.gain(-1);
    split.connect(other, 1);
    series(other, g.delay(0.00024, 0.01), side);
    side.connect(merge, 0, 0);
    series(side, g.gain(-1)).connect(merge, 0, 1);
    merge.connect(output);
    return {
      input, output,
      on: {
        preset: (at) => {
          // The third is measured, the others are guesses around it.
          const [rate, depth] = ({ '01': [0.25, 0.001], '02': [0.4, 0.001], '03': [0.52, 0.001], '04': [0.52, 0.0015] } as Record<string, [number, number]>)[g.s('preset')]!;
          voice.rate(rate, at); voice.depth(depth, at);
        },
      },
    };
  },
});

const vibrato = effect({
  id: 'vibrato', name: 'Vibrato', category: 'modulation', bandlab: ['bossVB2'],
  about: 'Wobbles the pitch up and down.',
  params: [num('amount', 'Depth', 0, 100, 25, '%'), num('speed', 'Rate', 0.1, 12, 5, 'Hz', 'log')],
  build(g) {
    const latency = g.whole(0.005);
    const voice = swing(g, latency, 0);
    return {
      input: voice.input, output: voice.output, latency,
      on: {
        // Slower swings need more travel for the same change of pitch.
        'amount speed': (at) => { voice.rate(g.n('speed'), at); voice.depth(Math.min(0.0045, (g.n('amount') / 100) * 0.0075 / g.n('speed')), at); },
      },
    };
  },
});

function phase(g: Graph, stages: number) {
  const input = g.gain();
  const output = g.gain(0.7);
  const lfo = g.cycle(sine);
  const depth = g.gain(1700);
  lfo.node.connect(depth);
  const filters = Array.from({ length: stages }, () => {
    const f = g.biquad('allpass', 750, 0.5);
    depth.connect(f.detune);
    return f;
  });
  input.connect(output);
  series(input, ...filters, output);
  return { input, output, filters, rate: (hz: number, at: number) => lfo.tempo(hz, at, true) };
}

const phaser = effect({
  id: 'phaser', name: 'Phaser', category: 'modulation', bandlab: ['phaser'],
  about: 'A sweeping, hollow swirl.',
  params: [num('rate', 'Rate', 0.01, 10, 0.5, 'Hz', 'log')],
  build(g) {
    const p = phase(g, 3);
    return { input: p.input, output: p.output, on: { rate: (at) => p.rate(g.n('rate'), at) } };
  },
});

const phasePedal = effect({
  id: 'phase-pedal', name: 'Phase Pedal', category: 'modulation', bandlab: ['mxrPhase90', 'ehSmallStone'],
  about: 'Warm vintage phasing with an optional sharper voice.',
  params: [num('speed', 'Rate', 0.05, 10, 0.6, 'Hz', 'log'), pick('resonance', 'Voice', { low: 'Soft', high: 'Sharp' })],
  build(g) {
    const p = phase(g, 2);
    return {
      input: p.input, output: p.output,
      on: {
        speed: (at) => p.rate(g.n('speed'), at),
        resonance: (at) => p.filters.forEach((f) => glide(f.Q, g.s('resonance') === 'high' ? 1.4 : 0.5, at)),
      },
    };
  },
});

const tremolo = effect({
  id: 'tremolo', name: 'Tremolo', category: 'modulation', bandlab: ['tremolo'],
  about: 'Pulses the volume, in step on both sides or swaying between them.',
  params: [num('rate', 'Rate', 0.05, 20, 4, 'Hz', 'log'), num('depth', 'Depth', 0, 1, 0.5), num('spread', 'Spread', 0, 180, 0, '°')],
  build(g) {
    const input = g.stereo();
    const split = g.split();
    const merge = g.merge();
    const sides = [g.gain(), g.gain()];
    input.connect(split);
    sides.forEach((s, i) => { split.connect(s, i); s.connect(merge, 0, i); });
    const lfos = [g.cycle(sine), g.cycle((x) => sine(x + 0.25))];
    const left = g.gain();
    // Sine and cosine in the right amounts make a sine of any phase.
    const right = [g.gain(), g.gain()];
    series(lfos[0]!.node, left).connect(sides[0]!.gain);
    right.forEach((r, i) => lfos[i]!.node.connect(r).connect(sides[1]!.gain));
    return {
      input, output: merge,
      on: {
        rate: (at) => lfos.forEach((l) => l.tempo(g.n('rate'), at, true)),
        'depth spread': (at) => {
          const half = g.n('depth') / 2;
          const angle = (g.n('spread') * Math.PI) / 180;
          sides.forEach((s) => glide(s.gain, 1 - half, at));
          glide(left.gain, half, at);
          glide(right[0]!.gain, half * Math.cos(angle), at);
          glide(right[1]!.gain, half * Math.sin(angle), at);
        },
      },
    };
  },
});

const autoPan = effect({
  id: 'auto-pan', name: 'Auto Pan', category: 'modulation', bandlab: ['autoPan'],
  about: 'Moves the sound from side to side.',
  params: [
    num('rateHz', 'Rate', 0.02, 20, 1, 'Hz', 'log'), notePick('rateBeats', 'Note'),
    pick('rateUnitSelection', 'Timing', { rateHz: 'Hertz', rateBeats: 'Notes' }), num('spread', 'Width', 0, 1, 0.7),
  ],
  build(g) {
    const pan = g.pan(0);
    const lfo = g.cycle(sine);
    const depth = g.gain(0);
    lfo.node.connect(depth).connect(pan.pan);
    return {
      input: pan, output: pan,
      on: {
        'rateHz rateBeats rateUnitSelection': (at) => {
          const free = g.s('rateUnitSelection') === 'rateHz';
          lfo.tempo(free ? g.n('rateHz') : 1 / g.note('rateBeats'), at, free);
        },
        spread: (at) => glide(depth.gain, g.n('spread'), at),
      },
    };
  },
});

/** A volume pattern that repeats every note length; `shape` gives how far the sound is turned down. */
function pattern(g: Graph, shape: (x: number) => number) {
  const node = g.gain();
  const source = g.cycle(shape);
  const depth = g.gain(0);
  source.node.connect(depth).connect(node.gain);
  return {
    node,
    time: (at: number) => source.tempo(1 / g.note('period'), at, false, Number(g.values.phase ?? 0)),
    depth: (amount: number, at: number) => glide(depth.gain, -amount, at),
  };
}

const pump = effect({
  id: 'pump', name: 'Pump', category: 'modulation', bandlab: ['pumper', 'pumper2'],
  about: 'Ducks on every beat, like a kick drum pushing the track down.',
  params: [num('amount', 'Amount', 0, 1, 0.6), notePick('period', 'Every'), num('phase', 'Shift', 0, 1, 0)],
  build(g) {
    const p = pattern(g, (x) => (x < 0.02 ? x / 0.02 : Math.max(0, 1 - (x - 0.02) / 0.7) ** 1.6));
    return { input: p.node, output: p.node, on: { 'period phase': p.time, amount: (at) => p.depth(g.n('amount'), at) } };
  },
});

const chopper = effect({
  id: 'chopper', name: 'Chopper', category: 'modulation', bandlab: ['gater2'],
  about: 'Cuts sound into rhythmic slices.',
  params: [num('depth', 'Depth', 0, 1, 1), notePick('period', 'Every', 'eighthNote')],
  build(g) {
    const p = pattern(g, (x) => (x < 0.5 ? Math.max(0, 1 - x / 0.02) : Math.min(1, (x - 0.5) / 0.02)));
    return { input: p.node, output: p.node, on: { period: p.time, depth: (at) => p.depth(g.n('depth'), at) } };
  },
});

const doubler = effect({
  id: 'vocal-doubler', name: 'Vocal Doubler', category: 'modulation', bandlab: ['vocalDoubler'],
  about: 'Adds two slightly loose takes left and right of the voice.',
  params: [num('depth', 'Depth', 0, 1, 0.5), num('spread', 'Spread', 0, 1, 0.8)],
  build(g) {
    const input = g.gain();
    const output = g.gain();
    const level = g.gain();
    const pans = [-1, 1].map((side) => {
      const voice = swing(g, side < 0 ? 0.019 : 0.027, 0);
      voice.rate(side < 0 ? 0.43 : 0.61, -1);
      voice.depth(0.0016, -1);
      const pan = g.pan(0);
      input.connect(voice.input);
      series(voice.output, pan, level);
      return { pan, side };
    });
    input.connect(output);
    level.connect(output);
    return {
      input, output,
      on: {
        depth: (at) => glide(level.gain, g.n('depth') * 0.8, at),
        spread: (at) => pans.forEach((p) => glide(p.pan.pan, p.side * g.n('spread'), at)),
      },
    };
  },
});

export const modulation = [chorus, ensemble, spatial, vibrato, phaser, phasePedal, tremolo, autoPan, pump, chopper, doubler];

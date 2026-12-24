import { between, db, dryWet, effect, glide, lerp, num, flag, pick, random, series, type Graph } from './kit.ts';
import { gainComputer } from './dynamics.ts';

interface Room {
  /** Seconds to fall by 60 dB. */
  decay: number;
  /** Cutoff in Hz at the start; it sinks as the sound dies. */
  bright: number;
  /** Seconds before the first reflection. */
  gap?: number;
  /** How strong single early reflections are next to the dense part. */
  early?: number;
  seed: number;
}

/** Scales each channel to unit energy, so every room is about as loud as the dry sound. */
function normalize(buffer: AudioBuffer): AudioBuffer {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    const scale = 1 / Math.sqrt(data.reduce((sum, v) => sum + v * v, 1e-12));
    data.forEach((v, i) => { data[i] = v * scale; });
  }
  return buffer;
}

/** A made-up room: single reflections, then noise that dies away and gets darker. */
function roomResponse(ctx: BaseAudioContext, { decay, bright, gap = 0, early = 0, seed }: Room): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(2, Math.ceil(sr * (gap + decay * 1.1)), sr);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    const noise = random(seed * 2 + c);
    const start = Math.round(gap * sr);
    const fadeIn = sr * 0.004;
    let y = 0;
    let smooth = 0;
    for (let i = start; i < data.length; i++) {
      const t = (i - start) / sr;
      if (((i - start) & 63) === 0) smooth = 1 - Math.exp((-2 * Math.PI * bright * (0.25 + 0.75 * Math.exp((-3 * t) / decay))) / sr);
      y += (noise() - y) * smooth;
      data[i] = y * 10 ** ((-3 * t) / decay) * Math.min(1, (i - start) / fadeIn);
    }
    for (let k = 0; early && k < 9; k++) {
      const t = (0.003 + 0.04 * Math.abs(noise())) * Math.min(2, 0.5 + decay);
      const at = start + Math.round(t * sr);
      if (at < data.length) data[at]! += early * Math.sign(noise()) * (1 - t * 6);
    }
  }
  return normalize(buffer);
}

/** Bouncing down a coil: high notes arrive later than low ones, over and over. */
function springResponse(ctx: BaseAudioContext, decay: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(2, Math.ceil(sr * decay * 1.1), sr);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    for (const [coil, level] of [[0.037 + c * 0.0021, 1], [0.0473 - c * 0.0017, 0.8]] as const) {
      for (let n = 1; n * coil < decay; n++) data[Math.round((n - 0.7) * coil * sr)]! += level * (n % 2 ? 1 : -1) * 10 ** ((-3 * n * coil) / decay);
    }
    // All-passes smear each bounce into a chirp.
    for (let stage = 0; stage < 60; stage++) {
      let x1 = 0;
      let y1 = 0;
      for (let i = 0; i < data.length; i++) {
        const x = data[i]!;
        y1 = -0.62 * x + x1 + 0.62 * y1;
        x1 = x;
        data[i] = y1;
      }
    }
    let low = 0;
    let rumble = 0;
    for (let i = 0; i < data.length; i++) {
      low += (data[i]! - low) * 0.42;
      rumble += (low - rumble) * 0.02;
      data[i] = low - rumble;
    }
  }
  return normalize(buffer);
}

/** Loop lengths in frames at 44.1 kHz; primes, so echoes don't line up. */
const LOOPS = [1499, 1693, 1877, 2083, 2269, 2477, 2683, 2917, 3119, 3343, 3557, 3779, 4001, 4241, 4483, 4733];

/**
 * A long tail from sixteen delays that feed each other, for decays where a convolution would need
 * huge responses, and that can change length while playing.
 */
function tank(g: Graph, damping = false) {
  const sr = g.ctx.sampleRate;
  const input = g.stereo();
  const burst = g.convolver(roomResponse(g.ctx, { decay: 0.16, bright: 18000, seed: 7 }));
  const split = g.split();
  const merge = g.merge();
  const level = g.gain();
  const output = g.gain();
  const mix = g.mono(-2 / LOOPS.length);
  series(input, burst, split);
  series(burst, g.gain(0.5), output);
  series(merge, level, output);
  const lines = LOOPS.map((frames, i) => {
    const seconds = Math.round((frames * sr) / 44100) / sr;
    const enter = g.mono(1);
    const delay = g.delay(seconds);
    const feed = g.gain(0);
    const damp = damping ? g.biquad('lowpass', 8000, -3.0103) : undefined;
    split.connect(enter, i % 2);
    series(enter, delay, ...(damp ? [damp] : []), feed);
    feed.connect(enter);
    feed.connect(mix);
    mix.connect(enter);
    delay.connect(merge, 0, i % 2);
    return { seconds, feed, damp };
  });
  return {
    input,
    output,
    decay(seconds: number, at: number) {
      const back = (s: number) => 10 ** ((-3 * s) / seconds);
      lines.forEach((l) => glide(l.feed.gain, back(l.seconds), at, 0.05));
      glide(level.gain, Math.sqrt((1 - back(0.07) ** 2) / (LOOPS.length / 2)), at, 0.05);
    },
    damp(hz: number, at: number) {
      lines.forEach((l) => { if (l.damp) glide(l.damp.frequency, hz, at); });
    },
  };
}

/** Stereo width: 0 mono, 1 unchanged. */
function width(g: Graph) {
  const input = g.stereo();
  const split = g.split();
  const merge = g.merge();
  const gains = [0, 1, 2, 3].map(() => g.gain());
  input.connect(split);
  gains.forEach((node, i) => { split.connect(node, i >> 1); node.connect(merge, 0, (i >> 1) ^ (i & 1)); });
  return {
    input,
    output: merge,
    set: (w: number, at: number) => gains.forEach((node, i) => glide(node.gain, i & 1 ? (1 - w) / 2 : (1 + w) / 2, at)),
  };
}

const studioReverb = effect({
  id: 'studio-reverb', name: 'Studio Reverb', category: 'reverb', match: 'measured', bandlab: ['simpleStudioReverb'],
  about: 'From a small room to an endless hall with three knobs.',
  params: [num('mix', 'Mix', 0, 10, 3), num('size', 'Size', 0, 10, 2), num('color', 'Color', 0, 10, 5)],
  build(g) {
    const t = tank(g);
    const tilt = g.biquad('highshelf', 1000, undefined, 0);
    const mix = dryWet(g, { input: t.input, output: series(t.output, tilt) });
    return {
      input: mix.input, output: mix.output,
      on: {
        size: (at) => t.decay(between([[0, 1.2], [1.5, 3.3], [3.5, 6.9], [4.2, 8.35], [5, 9.7], [7.9, 22.4], [10, 31]], g.n('size')), at),
        color: (at) => glide(tilt.gain, lerp(-15, 3, g.n('color') / 10), at),
        mix: (at) => {
          glide(mix.dry, db(-between([[0, 0], [1, 0.2], [5, 0.8], [10, 1.6]], g.n('mix'))), at);
          glide(mix.wet, g.n('mix') / 10, at);
        },
      },
    };
  },
});

const SPACES: Record<string, { label: string; room: Room }> = {
  roomShort: { label: 'Short Room', room: { decay: 0.45, bright: 9000, early: 0.35, seed: 11 } },
  chamberShort: { label: 'Short Chamber', room: { decay: 0.8, bright: 7000, gap: 0.006, early: 0.2, seed: 12 } },
  longPlateShort: { label: 'Plate', room: { decay: 1.2, bright: 14000, seed: 13 } },
  basic: { label: 'Neutral', room: { decay: 0.6, bright: 11000, early: 0.2, seed: 14 } },
  mediumAmbienceShort: { label: 'Medium Ambience', room: { decay: 0.55, bright: 8500, gap: 0.004, early: 0.4, seed: 15 } },
};

const hybridReverb = effect({
  id: 'hybrid-reverb', name: 'Hybrid Reverb', category: 'reverb', bandlab: ['reverbHybrid'],
  about: 'The first reflections of a real-sounding space with an adjustable tail behind them.',
  params: [
    pick('irType', 'Space', Object.fromEntries(Object.entries(SPACES).map(([k, v]) => [k, v.label])), 'basic'),
    num('roomSize', 'Decay', 0.2, 12, 2, 's', 'log'), num('dampening', 'Damping', 500, 20000, 8000, 'Hz', 'log'),
    num('spread', 'Width', 0, 10, 6), num('dryWetMix', 'Mix', 0, 1, 0.3),
  ],
  build(g) {
    const input = g.stereo();
    const space = g.slot();
    const t = tank(g, true);
    const dull = g.biquad('lowpass', 8000, -3);
    const w = width(g);
    series(input, space.input);
    series(space.output, g.gain(0.7), dull);
    series(input, t.input);
    series(t.output, g.gain(0.7), dull, w.input);
    const mix = dryWet(g, { input, output: w.output });
    return {
      input: mix.input, output: mix.output,
      on: {
        irType: (at) => space.load(g.convolver(roomResponse(g.ctx, SPACES[g.s('irType')]!.room)), at),
        roomSize: (at) => t.decay(g.n('roomSize'), at),
        // The whole tail is filtered once and each round trip a little more.
        dampening: (at) => { glide(dull.frequency, g.n('dampening'), at); t.damp(Math.min(20000, g.n('dampening') * 1.5), at); },
        spread: (at) => w.set(g.n('spread') / 6, at),
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
      },
    };
  },
});

const PLACES: Record<string, { label: string; room: Room }> = {
  classroom: { label: 'Classroom', room: { decay: 0.9, bright: 6500, gap: 0.004, early: 0.3, seed: 21 } },
  drumBooth2: { label: 'Drum Booth', room: { decay: 0.28, bright: 9000, early: 0.5, seed: 22 } },
  womensInstitute: { label: 'Village Hall', room: { decay: 1.6, bright: 6000, gap: 0.012, early: 0.2, seed: 23 } },
  studentUnionStairwellTop: { label: 'Stairwell', room: { decay: 2.4, bright: 8000, gap: 0.008, early: 0.25, seed: 24 } },
};

const placeReverb = effect({
  id: 'place-reverb', name: 'Places', category: 'reverb', bandlab: ['univerb'],
  about: 'Puts the sound in an everyday place.',
  params: [
    pick('irType', 'Place', Object.fromEntries(Object.entries(PLACES).map(([k, v]) => [k, v.label]))), num('dryWetMix', 'Mix', 0, 1, 0.3),
  ],
  build(g) {
    const space = g.slot();
    const mix = dryWet(g, space);
    return {
      input: mix.input, output: mix.output,
      on: {
        irType: (at) => space.load(g.convolver(roomResponse(g.ctx, PLACES[g.s('irType')]!.room)), at),
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
      },
    };
  },
});

const springReverb = effect({
  id: 'spring-reverb', name: 'Spring Reverb', category: 'reverb', bandlab: ['springReverb2'],
  about: 'The splashy, boingy reverb of old guitar amps.',
  params: [num('intensity', 'Intensity', 0, 100, 35, '%'), pick('mode', 'Springs', { medium: 'Medium', long: 'Long' })],
  build(g) {
    const space = g.slot();
    const mix = dryWet(g, space);
    return {
      input: mix.input, output: mix.output,
      on: {
        mode: (at) => space.load(g.convolver(springResponse(g.ctx, g.s('mode') === 'long' ? 3.2 : 1.8)), at),
        intensity: (at) => { glide(mix.dry, 1 - g.n('intensity') / 250, at); glide(mix.wet, g.n('intensity') / 100, at); },
      },
    };
  },
});

const quickRoom = effect({
  id: 'quick-room', name: 'One-Knob Room', category: 'reverb', bandlab: ['oneKnobRoom'],
  about: 'A bit of air around the sound. Turn it until it sits right.',
  params: [num('intensity', 'Room', 0, 100, 30, '%')],
  build(g) {
    const room = g.convolver(roomResponse(g.ctx, { decay: 0.7, bright: 8000, gap: 0.003, early: 0.3, seed: 31 }));
    const mix = dryWet(g, { input: room, output: room });
    return {
      input: mix.input, output: mix.output,
      on: { intensity: (at) => { glide(mix.dry, 1 - g.n('intensity') / 300, at); glide(mix.wet, (g.n('intensity') / 100) * 0.8, at); } },
    };
  },
});

const vocalReverb = effect({
  id: 'vocal-reverb', name: 'Vocal Reverb', category: 'reverb', bandlab: ['vocalVerb2'],
  about: 'A smooth plate that can step aside while you sing and bloom in the gaps.',
  params: [
    num('dryWetMix', 'Mix', 0, 1, 0.25), num('size', 'Size', 0, 10, 4), num('earlyReflectGain', 'Early Reflections', -40, 12, -6, 'dB'),
    flag('duckingActive', 'Ducking'), num('duckingAmount', 'Ducking Amount', 0, 24, 8, 'dB'),
    num('duckingThreshold', 'Ducking Threshold', -60, 0, -30, 'dB'),
  ],
  build(g) {
    const input = g.stereo();
    const t = tank(g, true);
    t.damp(9000, -1);
    const early = g.convolver(roomResponse(g.ctx, { decay: 0.12, bright: 10000, gap: 0.008, early: 0.6, seed: 41 }));
    const earlyGain = g.gain();
    const body = g.biquad('highpass', 180, -3);
    const duck = gainComputer(g, { slope: 1, knee: 6, att: 0.01, rel: 0.25 }, {}, 2);
    series(input, g.delay(0.018), t.input);
    series(t.output, body);
    series(input, early, earlyGain, body, duck.node);
    input.connect(duck.node, 0, 1);
    const mix = dryWet(g, { input, output: duck.node });
    return {
      input: mix.input, output: mix.output,
      on: {
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
        size: (at) => t.decay(lerp(0.6, 5, g.n('size') / 10), at),
        earlyReflectGain: (at) => glide(earlyGain.gain, db(g.n('earlyReflectGain')), at),
        'duckingActive duckingAmount duckingThreshold': (at) => {
          duck.set({ thr: g.n('duckingThreshold'), range: g.b('duckingActive') ? g.n('duckingAmount') : 0 }, at);
        },
      },
    };
  },
});

export const reverb = [studioReverb, hybridReverb, placeReverb, springReverb, quickRoom, vocalReverb];

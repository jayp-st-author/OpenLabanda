import { audioParam, between, db, dryWet, effect, glide, lerp, num, flag, pick, random, series, type Graph } from './kit.ts';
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
  /** Seconds the dense part takes to build up. */
  swell?: number;
  /** The same reflections on both sides. */
  mono?: boolean;
  /** Louder or quieter than the dry sound, dB. */
  level?: number;
  seed: number;
}

/** Scales each channel to unit energy, so every room is about as loud as the dry sound. */
function normalize(buffer: AudioBuffer, level = 0): AudioBuffer {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    const scale = db(level) / Math.sqrt(data.reduce((sum, v) => sum + v * v, 1e-12));
    data.forEach((v, i) => { data[i] = v * scale; });
  }
  return buffer;
}

/** A made-up room: single reflections, then noise that dies away and gets darker. */
function roomResponse(ctx: BaseAudioContext, { decay, bright, gap = 0, early = 0, swell = 0.004, mono, level, seed }: Room): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(2, Math.ceil(sr * (gap + decay * 1.1)), sr);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    const noise = random(seed * 2 + (mono ? 0 : c));
    const start = Math.round(gap * sr);
    const fadeIn = sr * swell;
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
  return normalize(buffer, level);
}

/** Bouncing down a coil: high notes arrive later than low ones, over and over. The same on both sides, like the original in two tracks. */
function springResponse(ctx: BaseAudioContext, decay: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(sr * decay * 1.1), sr);
  const data = buffer.getChannelData(0);
  for (const [coil, level] of [[0.037, 1], [0.0473, 0.8]] as const) {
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
  return normalize(buffer);
}

/** Loop lengths in frames at 44.1 kHz; primes, so echoes don't line up. */
const LOOPS = [1499, 1693, 1877, 2083, 2269, 2477, 2683, 2917, 3119, 3343, 3557, 3779, 4001, 4241, 4483, 4733];

/**
 * A long tail from sixteen delays that feed each other, for decays where a convolution would need
 * huge responses, and that can change length while playing.
 * `damping` is the resonance in dB of the low passes that take treble away on every trip; the lower, the gentler.
 */
export function tank(g: Graph, damping?: number, burst: { input: AudioNode; output: AudioNode } | null = null, early = 0.5) {
  const sr = g.ctx.sampleRate;
  const input = g.stereo();
  const short = burst ? null : g.convolver(roomResponse(g.ctx, { decay: 0.16, bright: 18000, seed: 7 }));
  const first = burst ?? { input: short!, output: short! };
  const level = g.gain();
  const output = g.gain();
  const sizes = LOOPS.map((frames) => Math.round((frames * sr) / 44100));
  const loops = g.worklet('ol-tank', { loops: sizes, damping });
  input.connect(first.input);
  series(first.output, loops, level, output);
  series(first.output, g.gain(early), output);
  return {
    input,
    output,
    /** `loud` is how loud the tail begins. By default short tails begin louder, so all carry the same energy. */
    decay(seconds: number, at: number, loud?: number) {
      glide(audioParam(loops, 'decay'), seconds, at, 0.05);
      glide(level.gain, loud ?? Math.sqrt((1 - 10 ** (-0.42 / seconds)) / (LOOPS.length / 2)), at, 0.05);
    },
    damp: (hz: number, at: number) => glide(audioParam(loops, 'damp'), hz, at),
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
    // Measured on five songs, from what the sides hold and the middle doesn't: quiet for 10 ms, densest after 30,
    // and a tail that begins equally loud at any size. Size is its length and Color mostly how much bass is left out.
    const burst = g.convolver(roomResponse(g.ctx, { decay: 0.24, bright: 18000, gap: 0.006, swell: 0.03, seed: 7 }));
    const t = tank(g, -6, { input: burst, output: burst }, 0.25);
    const bass = g.biquad('lowshelf', 200, undefined, 0);
    const treble = g.biquad('highshelf', 3000, undefined, 0);
    const mix = dryWet(g, { input: t.input, output: series(t.output, bass, treble) });
    return {
      input: mix.input, output: mix.output,
      on: {
        size: (at) => t.decay(between([[0, 0.6], [1, 1.45], [2.6, 3.7], [4.5, 7.5], [7.9, 20], [10, 31]], g.n('size')), at, 0.07),
        color: (at) => {
          const color = g.n('color');
          glide(bass.frequency, 110 * Math.exp(0.145 * color), at);
          glide(bass.gain, -11 - color, at);
          glide(treble.gain, lerp(-3, 0, color / 10), at);
          t.damp(lerp(9500, 14500, color / 10), at);
        },
        mix: (at) => {
          glide(mix.dry, 1 - g.n('mix') / 10, at);
          glide(mix.wet, g.n('mix') / 10, at);
        },
      },
    };
  },
});

const SPACES: Record<string, { label: string; room: Room }> = {
  // Measured on its tails after two clips: they start 7 dB lower.
  roomShort: { label: 'Short Room', room: { decay: 0.12, bright: 14000, gap: 0.008, swell: 0.015, early: 0.2, mono: true, level: -7, seed: 11 } },
  chamberShort: { label: 'Short Chamber', room: { decay: 0.2, bright: 12000, gap: 0.015, swell: 0.03, early: 0.1, mono: true, seed: 12 } },
  // Measured on two voices: a little later, longer and 7 dB lower than the dry sound.
  longPlateShort: { label: 'Plate', room: { decay: 0.25, bright: 18000, gap: 0.01, swell: 0.008, mono: true, level: -7, seed: 13 } },
  // Measured: hardly anything for 25 ms, loudest after 65.
  basic: { label: 'Neutral', room: { decay: 0.26, bright: 16000, gap: 0.03, swell: 0.045, mono: true, seed: 14 } },
  // Measured on one bass: how much of it is in the sides while playing, and what is left a second after the last note.
  largeHallShort: { label: 'Large Hall', room: { decay: 0.25, bright: 10000, gap: 0.02, swell: 0.04, early: 0.1, mono: true, level: -11, seed: 16 } },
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
    const space = g.slot();
    const t = tank(g, -3.0103, space, 0.7);
    const w = width(g);
    // The right side comes a little later, which is most of the width.
    const split = g.split();
    const merge = g.merge();
    const late = g.delay(0, 0.01);
    series(t.output, w.input);
    w.output.connect(split);
    split.connect(merge, 0, 0);
    split.connect(late, 1);
    late.connect(merge, 0, 1);
    const mix = dryWet(g, { input: t.input, output: merge });
    return {
      input: mix.input, output: mix.output,
      on: {
        irType: (at) => space.load(g.convolver(roomResponse(g.ctx, SPACES[g.s('irType')]!.room)), at),
        // Measured on nine tracks: the tail begins equally loud at any length, as in the studio reverb.
        roomSize: (at) => t.decay(g.n('roomSize'), at, 0.22),
        // Each round trip loses a little more treble.
        dampening: (at) => t.damp(g.n('dampening') * 0.9, at),
        spread: (at) => { w.set(g.n('spread') / 12, at); glide(late.delayTime, (g.n('spread') * 1.5) / 44100, at); },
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
        // Measured at 14, 15, 36 and 100 %: low settings are quieter than their number says.
        intensity: (at) => { glide(mix.dry, 1 - g.n('intensity') / 250, at); glide(mix.wet, (g.n('intensity') / 100) ** 1.3, at); },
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
    const t = tank(g, -3.0103);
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

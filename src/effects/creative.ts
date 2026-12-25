import {
  audioParam, db, drive, dryWet, effect, follower, glide, lerp, morphFilter, notePick, num, pick, series, sine, type Graph,
} from './kit.ts';
import { DRIVE_FRAMES } from './processors.ts';

const WAH_TYPES = { lpf: 'Low Pass', bpf: 'Band Pass', hpf: 'High Pass' };
const NATIVE: Record<string, BiquadFilterType> = { lpf: 'lowpass', bpf: 'bandpass', hpf: 'highpass' };

/** A filter moved by the level of `source` and by an LFO; both in cents. */
function movingFilter(g: Graph, source: AudioNode, release: number, shape = sine) {
  const env = g.gain(0);
  const swing = g.gain(0);
  const lfo = g.cycle(shape);
  const level = follower(g, source, release);
  level.node.connect(env);
  lfo.node.connect(swing);
  return { filter: morphFilter(g, [env, swing]), env, swing, tempo: lfo.tempo, level };
}

const autoFilter = effect({
  id: 'auto-filter', name: 'Auto Filter', category: 'creative', bandlab: ['autoFilter'],
  about: 'A filter that opens as you play louder and can sway in time.',
  params: [
    num('frequency', 'Frequency', 20, 20000, 2000, 'Hz', 'log'), num('resonance', 'Resonance', 0, 20, 2, 'dB'), num('sensitivity', 'Sensitivity', 0, 10, 2),
    num('drive', 'Drive', 0, 10, 0), pick('filterType', 'Type', WAH_TYPES), num('lfoDepth', 'LFO Depth', 0, 1, 0),
    num('lfoRate', 'LFO Rate', 0.02, 20, 1, 'Hz', 'log'), notePick('syncLfoRate', 'LFO Note'),
    pick('lfoRateUnitSelection', 'LFO Timing', { lfoRate: 'Hertz', syncLfoRate: 'Notes' }),
  ],
  build(g) {
    const input = g.gain();
    const clip = drive(g);
    const level = g.gain();
    const m = movingFilter(g, input, 0.12);
    series(input, clip.node, level, m.filter.input);
    const now = () => [g.n('frequency'), g.n('resonance'), 0] as const;
    return {
      input, output: m.filter.output, latency: DRIVE_FRAMES / g.ctx.sampleRate,
      on: {
        filterType: (at) => m.filter.load(NATIVE[g.s('filterType')]!, ...now(), at),
        'frequency resonance': (at) => m.filter.set(...now(), at),
        sensitivity: (at) => glide(m.env.gain, g.n('sensitivity') * 1200, at),
        // Undriven sound stays in the straight part of the curve.
        drive: (at) => { const d = db(g.n('drive') * 3 - 12); glide(clip.gain, d, at); glide(level.gain, d ** -0.8, at); },
        lfoDepth: (at) => glide(m.swing.gain, g.n('lfoDepth') * 2400, at),
        'lfoRate syncLfoRate lfoRateUnitSelection': (at) => {
          const free = g.s('lfoRateUnitSelection') === 'lfoRate';
          m.tempo(free ? g.n('lfoRate') : 1 / g.note('syncLfoRate'), at, free);
        },
      },
    };
  },
});

/** Cents that the sway goes up and down for each percent. Measured on 24 hits of one drum, as is that it begins at the top. */
const SWAY = 6;
const autoWah = effect({
  id: 'auto-wah', name: 'Auto Wah', category: 'creative', bandlab: ['autoWah'],
  about: 'A wah that follows your playing, or a Pedal knob you can move yourself.',
  params: [
    pick('control', 'Mode', { envelope: 'Follow Playing', pedal: 'Pedal' }), num('pedal', 'Pedal', 0, 1, 0.5),
    num('filter', 'Range', 0, 100, 25, '%'), num('sensitivity', 'Sensitivity', 0, 100, 30, '%'), num('release', 'Release', 0, 100, 30, '%'),
    pick('polarity', 'Direction', { positive: 'Up', negative: 'Down' }), pick('mode', 'Type', WAH_TYPES), num('depth', 'Sway Depth', 0, 100, 0, '%'),
    num('speed', 'Sway Rate', 0.02, 20, 2, 'Hz', 'log'), num('outLevel', 'Output', -24, 24, 0, 'dB'),
  ],
  build(g) {
    const input = g.gain();
    const m = movingFilter(g, input, 0.12, (x) => sine(x + 0.25));
    const out = g.gain();
    input.connect(m.filter.input);
    m.filter.output.connect(out);
    const now = () => [200 * 30 ** (g.s('control') === 'pedal' ? g.n('pedal') : g.n('filter') / 100), g.s('mode') === 'bpf' ? 2.5 : 9, 0] as const;
    const move = (at: number) => {
      const foot = g.s('control') === 'pedal';
      m.filter.set(...now(), at);
      glide(m.env.gain, foot ? 0 : (g.s('polarity') === 'negative' ? -1 : 1) * g.n('sensitivity') * 240, at);
      glide(m.swing.gain, foot ? 0 : g.n('depth') * SWAY, at);
    };
    return {
      input, output: out,
      on: {
        mode: (at) => m.filter.load(NATIVE[g.s('mode')]!, ...now(), at),
        'control pedal filter': move,
        'sensitivity polarity': (at) => glide(m.env.gain, g.s('control') === 'pedal' ? 0 : (g.s('polarity') === 'negative' ? -1 : 1) * g.n('sensitivity') * 240, at),
        release: (at) => glide(m.level.frequency, 0.35 / lerp(0.03, 0.6, g.n('release') / 100), at),
        depth: (at) => glide(m.swing.gain, g.s('control') === 'pedal' ? 0 : g.n('depth') * SWAY, at),
        speed: (at) => m.tempo(g.n('speed'), at, true),
        outLevel: (at) => glide(out.gain, db(g.n('outLevel')), at),
      },
    };
  },
});

const loFi = effect({
  id: 'lo-fi', name: 'Lo-Fi', category: 'creative', bandlab: ['lofi'],
  about: 'The grainy sound of early samplers.',
  params: [num('bitDepth', 'Bits', 2, 16, 12), num('downsample', 'Downsample', 1, 40, 4, '×', 'log'), num('dryWetMix', 'Mix', 0, 1, 1)],
  build(g) {
    const crush = g.worklet('ol-crush');
    const mix = dryWet(g, { input: crush, output: crush });
    return {
      input: mix.input, output: mix.output,
      on: {
        bitDepth: (at) => glide(audioParam(crush, 'bits'), g.n('bitDepth'), at),
        downsample: (at) => glide(audioParam(crush, 'hold'), g.n('downsample'), at),
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
      },
    };
  },
});

const digitalWreck = effect({
  id: 'digital-wreck', name: 'Digital Wreck', category: 'creative', bandlab: ['bitBandit'],
  about: 'Crushes, clips and grinds sound into old game-console territory.',
  params: [
    num('inputGain', 'Input', -24, 24, 0, 'dB'), num('crush', 'Crush', 0, 1, 0.4), num('fidelity', 'Fidelity', 0, 1, 0.5), num('clipperMix', 'Clipping', 0, 1, 0.3),
    pick('emulation', 'Flavor', { clean: 'Clean', dark: 'Dark', thin: 'Thin' }), num('effectMix', 'Mix', 0, 1, 1), num('outputGain', 'Output', -24, 24, 0, 'dB'),
  ],
  build(g) {
    const input = g.gain();
    const crush = g.worklet('ol-crush');
    const clip = drive(g, 5, 1);
    const inner = dryWet(g, { input: clip.node, output: series(clip.node, g.gain(0.4)) }, DRIVE_FRAMES / g.ctx.sampleRate);
    const color = g.slot();
    const out = g.gain();
    series(crush, inner.input);
    series(inner.output, color.input);
    const latency = DRIVE_FRAMES / g.ctx.sampleRate;
    const mix = dryWet(g, { input: crush, output: color.output }, latency);
    series(input, mix.input);
    series(mix.output, out);
    return {
      input, output: out, latency,
      on: {
        inputGain: (at) => glide(input.gain, db(g.n('inputGain')), at),
        outputGain: (at) => glide(out.gain, db(g.n('outputGain')), at),
        crush: (at) => glide(audioParam(crush, 'bits'), lerp(16, 3, g.n('crush')), at),
        fidelity: (at) => glide(audioParam(crush, 'hold'), 30 ** (1 - g.n('fidelity')), at),
        clipperMix: (at) => inner.mix(g.n('clipperMix'), at),
        emulation: (at) => color.load(g.s('emulation') === 'dark' ? g.biquad('lowpass', 3000) : g.s('emulation') === 'thin' ? g.biquad('highpass', 600) : g.gain(), at),
        effectMix: (at) => mix.mix(g.n('effectMix'), at),
      },
    };
  },
});

const reverser = effect({
  id: 'reverser', name: 'Reverser', category: 'creative', bandlab: ['reverser'],
  about: 'Plays every beat backwards right after you hear it.',
  params: [
    num('intervalTimeSec', 'Length', 0.02, 8, 0.5, 's', 'log'), notePick('intervalTimeBeats', 'Note'),
    pick('intervalUnitSelection', 'Timing', { intervalTimeBeats: 'Notes', intervalTimeSec: 'Seconds' }), num('dryWetMix', 'Mix', 0, 1, 0.5),
  ],
  build(g) {
    const node = g.worklet('ol-reverse', { max: 8 });
    const tempo = g.tempo(node);
    const mix = dryWet(g, { input: node, output: node });
    return {
      input: mix.input, output: mix.output,
      on: {
        'intervalTimeSec intervalTimeBeats intervalUnitSelection': (at) => {
          const free = g.s('intervalUnitSelection') === 'intervalTimeSec';
          tempo(1 / (free ? g.n('intervalTimeSec') : g.note('intervalTimeBeats')), at, free);
        },
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
      },
    };
  },
});

const exciter = effect({
  id: 'exciter', name: 'Exciter', category: 'creative', bandlab: ['exciter'],
  about: 'Adds fresh sparkle above the note you choose.',
  params: [
    num('tune', 'Above', 500, 12000, 3000, 'Hz', 'log'), num('harmonics', 'Harmonics', 0, 100, 50, '%'), num('threshold', 'Threshold', -40, 0, -20, 'dB'),
    num('mix', 'Mix', -40, 6, -12, 'dB'),
  ],
  build(g) {
    const input = g.gain();
    const output = g.gain();
    const before = g.biquad('highpass', 3000, -3);
    const after = g.biquad('highpass', 3000, -3);
    const clip = drive(g, 1, 2);
    const level = g.gain();
    const latency = DRIVE_FRAMES / g.ctx.sampleRate;
    series(input, g.delay(latency), output);
    series(input, before, clip.node, after, level, output);
    return {
      input, output, latency,
      on: {
        tune: (at) => [before, after].forEach((f) => glide(f.frequency, g.n('tune'), at)),
        'harmonics threshold mix': (at) => {
          const push = db(-g.n('threshold') * lerp(0.3, 1.2, g.n('harmonics') / 100));
          glide(clip.gain, push, at);
          glide(level.gain, db(g.n('mix')) * push ** -0.4, at);
        },
      },
    };
  },
});

const enhancer = effect({
  id: 'enhancer', name: 'Enhancer', category: 'creative', bandlab: ['enhancer'],
  about: 'One-step polish: a little saturation and a flattering curve.',
  params: [
    pick('mode', 'Style', { standard: 'Standard', general: 'All-Round', warm: 'Warm', modern: 'Modern' }), num('dryWetMix', 'Amount', 0, 1, 0.5),
  ],
  build(g) {
    const clip = drive(g, 1, 2);
    const low = g.biquad('lowshelf', 140, undefined, 0);
    const mid = g.biquad('peaking', 450, 0.7, 0);
    const high = g.biquad('highshelf', 6000, undefined, 0);
    const level = g.gain();
    series(clip.node, g.biquad('highpass', 15, -3), low, mid, high, level);
    const latency = DRIVE_FRAMES / g.ctx.sampleRate;
    const mix = dryWet(g, { input: clip.node, output: level }, latency);
    // Low, mid and high in dB, then drive.
    const styles: Record<string, [number, number, number, number]> = {
      standard: [1.5, -1, 3, 0.6], general: [1, 0, 2, 0.45], warm: [3, 0.5, -0.5, 0.9], modern: [2.5, -2.5, 4.5, 0.6],
    };
    return {
      input: mix.input, output: mix.output, latency,
      on: {
        mode: (at) => {
          const [l, m, h, push] = styles[g.s('mode')]!;
          glide(low.gain, l, at); glide(mid.gain, m, at); glide(high.gain, h, at);
          glide(clip.gain, push, at); glide(level.gain, 1.1 / push, at);
        },
        dryWetMix: (at) => mix.mix(g.n('dryWetMix'), at),
      },
    };
  },
});

export const creative = [autoFilter, autoWah, enhancer, exciter, loFi, digitalWreck, reverser];

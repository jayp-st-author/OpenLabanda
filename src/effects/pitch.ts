import { audioParam, dryWet, effect, glide, num, pick, series, type Graph } from './kit.ts';
import { shiftFrames } from './processors.ts';

const inputType = pick('inputType', 'Made For', { vocal: 'Voice and Melody', percussion: 'Drums' });

/** One shifted copy of the input. */
export function shifter(g: Graph, semitones = 0) {
  // Shifting up would fold the top octave back down, so take it out first.
  const guard = g.biquad('lowpass', g.ctx.sampleRate / 2, -3);
  const node = g.worklet('ol-shift');
  guard.connect(node);
  const shift = (semis: number, at: number) => {
    const ratio = 2 ** (semis / 12);
    glide(guard.frequency, ratio > 1 ? (g.ctx.sampleRate / 2 / ratio) * 0.95 : g.ctx.sampleRate / 2, at);
    // A tiny leftover would keep the splicer busy at "no shift", so land on the value exactly.
    const p = audioParam(node, 'ratio');
    if (at < 0) p.value = ratio;
    else p.setValueAtTime(ratio, at);
  };
  shift(semitones, -1);
  return { input: guard, output: node, shift, percussive: (on: boolean, at: number) => glide(audioParam(node, 'percussive'), on ? 1 : 0, at, 0.0001) };
}

const latency = (g: Graph) => shiftFrames(g.ctx.sampleRate) / g.ctx.sampleRate;

const pitchShifter = effect({
  id: 'pitch-shifter', name: 'Pitch Shifter', category: 'pitch', bandlab: ['pitchShifter'],
  about: 'Moves the pitch up to an octave without changing the speed.',
  params: [num('shift', 'Shift', -12, 12, 0, 'st'), num('mix', 'Mix', 0, 1, 1), inputType],
  build(g) {
    const s = shifter(g);
    const mix = dryWet(g, s, latency(g));
    return {
      input: mix.input, output: mix.output, latency: latency(g),
      on: {
        shift: (at) => s.shift(g.n('shift'), at),
        mix: (at) => mix.mix(g.n('mix'), at),
        inputType: (at) => s.percussive(g.s('inputType') === 'percussion', at),
      },
    };
  },
});

/** A dry path and several fixed shifts with a level each, through a low-pass when `soft`. */
function harmony(g: Graph, voices: Record<string, number>, soft = false) {
  const input = g.gain();
  const output = g.gain();
  const dry = g.gain();
  series(input, g.delay(latency(g)), dry, output);
  const all = Object.entries(voices).map(([key, semitones]) => {
    const s = shifter(g, semitones);
    const level = g.gain();
    const tone = soft ? g.biquad('lowpass', 1000, -3) : undefined;
    input.connect(s.input);
    series(s.output, ...(tone ? [tone] : []), level, output);
    return { key, level, s, tone };
  });
  return {
    input,
    output,
    all,
    latency: latency(g),
    on: {
      dry: (at: number) => glide(dry.gain, g.n('dry'), at),
      ...Object.fromEntries(all.map((v) => [v.key, (at: number) => glide(v.level.gain, g.n(v.key), at)])),
    },
  };
}

const octaver = effect({
  id: 'octaver', name: 'Octaver', category: 'pitch', bandlab: ['octaver'],
  about: 'Adds the same line one and two octaves lower.',
  params: [num('dry', 'Dry', 0, 1, 1), num('oct1', '1 Octave Down', 0, 1, 0.5), num('oct2', '2 Octaves Down', 0, 1, 0), num('tone', 'Tone', 0, 1, 0.5)],
  build(g) {
    const h = harmony(g, { oct1: -12, oct2: -24 }, true);
    return {
      input: h.input, output: h.output, latency: h.latency,
      on: { ...h.on, tone: (at) => h.all.forEach((v) => { if (v.tone) glide(v.tone.frequency, 200 * 40 ** g.n('tone'), at); }) },
    };
  },
});

const harmonizer = effect({
  id: 'harmonizer', name: 'Fixed Harmonies', category: 'pitch', bandlab: ['multiShifter'],
  about: 'Adds fourths, fifths and octaves above and below.',
  params: [
    num('dry', 'Dry', 0, 1, 1), num('octaveUp', 'Octave Up', 0, 1, 0), num('fifthUp', 'Fifth Up', 0, 1, 0.4), num('fourthUp', 'Fourth Up', 0, 1, 0),
    num('fourthDown', 'Fourth Down', 0, 1, 0), num('fifthDown', 'Fifth Down', 0, 1, 0), num('octaveDown', 'Octave Down', 0, 1, 0), inputType,
  ],
  build(g) {
    const h = harmony(g, { octaveUp: 12, fifthUp: 7, fourthUp: 5, fourthDown: -5, fifthDown: -7, octaveDown: -12 });
    return {
      input: h.input, output: h.output, latency: h.latency,
      on: { ...h.on, inputType: (at) => h.all.forEach((v) => v.s.percussive(g.s('inputType') === 'percussion', at)) },
    };
  },
});

export const pitch = [pitchShifter, octaver, harmonizer];

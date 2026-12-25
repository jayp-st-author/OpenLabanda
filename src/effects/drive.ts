import { audioParam, db, drive, effect, glide, knob, lerp, num, pick, series } from './kit.ts';
import type { EffectDef, NumberParam } from './types.ts';
import { DRIVE_FRAMES } from './processors.ts';
import { swing } from './modulation.ts';

const pedalKnob = (key: string, label: string): NumberParam => num(key, label, 0, 10, 5);

interface Pedal {
  id: string;
  name: string;
  about: string;
  bandlab: string[];
  /** 0 smooth, 1 hard clip, 2 lopsided; see `ol-drive`. */
  shape: number;
  /** Lows removed before the clipping, Hz. */
  tight: number;
  /** Gain into the clipping with the knob at 0 and 10, dB. */
  gain: [number, number];
  bias?: number;
  /** Fixed voicing after it. */
  voice: [type: BiquadFilterType, hz: number, q: number, gain: number][];
  /** Loudness trim, dB. */
  trim: number;
  /** Extra tone knobs. */
  tone: ('mid' | 'bass' | 'treble')[];
  modes?: Record<string, string>;
}

const TONES = {
  mid: ['Mid', 'peaking', 750], bass: ['Bass', 'lowshelf', 180], treble: ['Treble', 'highshelf', 2500], tone: ['Tone', 'highshelf', 1500],
} as const;

/** All stomp boxes share one path: tighten, clip, voice, tone knobs, level. */
function pedal(p: Pedal): EffectDef {
  const tones = [...p.tone, ...(p.modes ? ['tone' as const] : [])];
  return effect({
    id: p.id, name: p.name, category: 'drive', about: p.about, bandlab: p.bandlab,
    params: [
      pedalKnob('drive', 'Drive'), ...tones.map((t) => pedalKnob(t, TONES[t][0])), pedalKnob('level', 'Level'),
      ...(p.modes ? [pick('mode', 'Mode', p.modes)] : []),
    ],
    build(g) {
      const tight = g.biquad('highpass', p.tight, -3);
      const clip = drive(g, 1, p.shape, p.bias);
      const knobs = tones.map((t) => g.biquad(TONES[t][1], TONES[t][2], 0.8, 0));
      const out = g.gain();
      series(tight, clip.node, g.biquad('highpass', 25, -3), ...p.voice.map((v) => g.biquad(...v)), ...knobs, out);
      return {
        input: tight, output: out, latency: DRIVE_FRAMES / g.ctx.sampleRate,
        on: {
          drive: (at) => glide(clip.gain, db(lerp(...p.gain, g.n('drive') / 10)), at),
          level: (at) => glide(out.gain, knob(g.n('level')) * db(p.trim), at),
          ...Object.fromEntries(tones.map((t, i) => [t, (at: number) => glide(knobs[i]!.gain, (g.n(t) - 5) * 2.4, at)])),
          ...(p.modes && {
            mode: (at: number) => {
              glide(tight.frequency, g.s('mode') === 'fat' ? 120 : p.tight, at);
              glide(clip.shape, g.s('mode') === 'hard' ? 1 : p.shape, at, 0.0001);
            },
          }),
        },
      };
    },
  });
}

const pedals = [
  pedal({
    id: 'warm-overdrive', name: 'Warm Overdrive', about: 'Smooth mid-heavy push that keeps your playing dynamics.', bandlab: ['tubeScreamer', 'tubeScreamer2'],
    shape: 0, tight: 500, gain: [6, 44], voice: [['peaking', 720, 0.7, 4], ['lowpass', 5000, -3, 0]], trim: -7, tone: ['mid'],
    modes: { classic: 'Classic', fat: 'Fat', hard: 'Hard' },
  }),
  pedal({
    id: 'blues-drive', name: 'Blues Drive', about: 'Open, touch-sensitive breakup.', bandlab: ['bossBD2'],
    shape: 2, tight: 120, gain: [3, 38], voice: [['highshelf', 2500, 0, 2], ['lowpass', 8000, -3, 0]], trim: -5, tone: ['mid'],
  }),
  pedal({
    id: 'hard-distortion', name: 'Hard Distortion', about: 'Raw, buzzy clipping with plenty of cut.', bandlab: ['mxrDistortion'],
    shape: 1, tight: 90, gain: [8, 46], voice: [['lowpass', 7000, -3, 0]], trim: -9, tone: [],
  }),
  pedal({
    id: 'gritty-distortion', name: 'Gritty Distortion', about: 'Thick and snarling, dark at the top.', bandlab: ['proCoRat'],
    shape: 1, tight: 60, gain: [10, 56], voice: [['peaking', 1000, 0.6, 3], ['lowpass', 3800, -3, 0]], trim: -9, tone: ['mid'],
  }),
  pedal({
    id: 'metal-distortion', name: 'Metal Distortion', about: 'Saturated high gain with scooped mids and heavy lows.', bandlab: ['bossMT2'],
    shape: 1, tight: 110, gain: [20, 62], voice: [['peaking', 105, 1.2, 5], ['peaking', 600, 0.8, -7], ['peaking', 4500, 1, 5], ['lowpass', 7500, -3, 0]], trim: -11,
    tone: ['bass', 'treble'],
  }),
  pedal({
    id: 'sustain-fuzz', name: 'Sustain Fuzz', about: 'Huge, singing fuzz that never seems to stop.', bandlab: ['bigMuffPi'],
    shape: 0, tight: 80, gain: [22, 60], voice: [['peaking', 1000, 0.8, -6], ['lowpass', 5000, -3, 0]], trim: -8, tone: ['mid'],
  }),
  pedal({
    id: 'round-fuzz', name: 'Round Fuzz', about: 'Lopsided vintage fuzz, woolly and vocal.', bandlab: ['fuzzFace'],
    shape: 2, tight: 40, gain: [14, 54], bias: 0.35, voice: [['lowpass', 5500, -3, 0]], trim: -6, tone: [],
  }),
];

const overdrive = effect({
  id: 'overdrive', name: 'Overdrive', category: 'drive', bandlab: ['overdrive'],
  about: 'Simple warm grit for anything.',
  params: [num('amount', 'Drive', 0, 10, 2), num('tone', 'Tone', 500, 20000, 8000, 'Hz', 'log'), num('outputGain', 'Output', -24, 18, 0, 'dB')],
  build(g) {
    const clip = drive(g, 1, 0, 0.2);
    const tone = g.biquad('lowpass', 8000, -3);
    const out = g.gain();
    series(clip.node, g.biquad('highpass', 15, -3), tone, out);
    return {
      input: clip.node, output: out, latency: DRIVE_FRAMES / g.ctx.sampleRate,
      on: {
        tone: (at) => glide(tone.frequency, g.n('tone'), at),
        // Measured on two voices: the loudest it gets stays put, more drive only pushes harder against that.
        amount: (at) => glide(clip.gain, db(8 + g.n('amount') * 1.7), at),
        outputGain: (at) => glide(out.gain, db(g.n('outputGain') - 14), at),
      },
    };
  },
});

const tape = effect({
  id: 'tape', name: 'Tape', category: 'drive', bandlab: ['tapeSimulator'],
  about: 'Soft saturation, rounded highs and a little wobble.',
  params: [
    num('drive', 'Drive', 0, 10, 2), num('bias', 'Bias', 0, 100, 50, '%'), num('speed', 'Tape Speed', 3, 30, 15, 'ips', 'log'),
    num('wow', 'Wow', 0, 100, 30, '%'), num('level', 'Level', -24, 12, 0, 'dB'),
  ],
  build(g) {
    const clip = drive(g);
    const bias = audioParam(clip.node, 'bias');
    const middle = g.whole(0.004);
    const wobble = swing(g, middle, 0);
    wobble.rate(0.7, -1);
    const bump = g.biquad('peaking', 60, 0.8, 2);
    const top = g.biquad('lowpass', 15000, -3);
    const out = g.gain();
    series(clip.node, g.biquad('highpass', 15, -3), bump, top, wobble.input);
    wobble.output.connect(out);
    return {
      input: clip.node, output: out, latency: middle + DRIVE_FRAMES / g.ctx.sampleRate,
      on: {
        'drive level': (at) => {
          glide(clip.gain, db(g.n('drive') * 2.4 - 3), at);
          // Measured: more drive never makes it louder.
          glide(out.gain, db(g.n('level') - g.n('drive') * 2.4 + 3), at);
        },
        // Too little bias sounds gritty, too much dulls the top. Measured at three speeds: even at 4.5 the highs stay up to 12 kHz.
        'bias speed': (at) => {
          glide(bias, lerp(0.35, 0, g.n('bias') / 100), at);
          glide(top.frequency, (13500 + 150 * g.n('speed')) * lerp(1.1, 0.95, g.n('bias') / 100), at);
          glide(bump.frequency, g.n('speed') * 4, at);
        },
        wow: (at) => wobble.depth((g.n('wow') / 100) * 0.0012, at),
      },
    };
  },
});

export const drives = [...pedals, overdrive, tape];

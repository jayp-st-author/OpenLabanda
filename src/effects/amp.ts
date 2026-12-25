import { audioParam, db, drive, effect, glide, knob, lerp, num, pick, random, series, type Graph } from './kit.ts';
import { DRIVE_FRAMES } from './processors.ts';

interface Cab {
  label: string;
  /** Low resonance, Hz and dB. */
  thump: [number, number];
  /** Presence peak, Hz and dB. */
  bite: [number, number];
  /** Where the speaker stops, Hz. */
  top: number;
  /** Falls to a shelf above that instead of going silent, dB. */
  shelf?: number;
  seed: number;
}

const CABS: Record<string, Cab> = {
  '4x12CelestionVintage30': { label: '4x12 British', thump: [110, 5], bite: [2600, 6], top: 5000, seed: 1 },
  '4x12MesaBoogie': { label: '4x12 Modern', thump: [85, 6], bite: [2200, 4], top: 4600, seed: 2 },
  '8x10Ampeg': { label: '8x10 Bass', thump: [65, 4], bite: [1400, 3], top: 3600, seed: 3 },
  tweedCabShort: { label: '1x12 Tweed', thump: [130, 4], bite: [2000, 4], top: 4800, seed: 4 },
  twinCab: { label: '2x12 Clean', thump: [105, 3], bite: [3200, 5], top: 5600, seed: 5 },
  '1x12TweedDeluxe': { label: '1x12 Tweed, Close', thump: [95, 4.5], bite: [3000, 7], top: 7000, shelf: -11, seed: 6 },
  '4x12EnglXXL': { label: '4x12 Oversized', thump: [80, 6], bite: [3000, 5], top: 5100, seed: 7 },
};

const cabOptions = (first: string) =>
  Object.fromEntries([first, ...Object.keys(CABS).filter((k) => k !== first)].map((k) => [k, CABS[k]!.label]));

/** Runs a filter over samples; the usual cookbook formulas. `gain` in dB, bells only. */
function pass(data: Float32Array, sr: number, type: 'low' | 'high' | 'bell', hz: number, q: number, gain = 0): void {
  const w = (2 * Math.PI * hz) / sr;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (gain / 40);
  const edge = type === 'low' ? 1 - cos : 1 + cos;
  const [b0, b1, b2, a0, a1, a2] = type === 'bell'
    ? [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a]
    : [edge / 2, type === 'low' ? edge : -edge, edge / 2, 1 + alpha, -2 * cos, 1 - alpha];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  data.forEach((x, i) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    data[i] = y;
  });
}

/** Impulse response of a made-up speaker cabinet; about 0 dB in the low mids. */
function cabResponse(ctx: BaseAudioContext, cab: Cab): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.round(sr * 0.05), sr);
  const data = buffer.getChannelData(0);
  const noise = random(cab.seed);
  data[0] = 1;
  // Reflections off the box and the other cones carve the small dips that make it sound like wood.
  for (let k = 0; k < 14; k++) {
    const t = 0.0002 + 0.006 * Math.abs(noise());
    data[Math.round(t * sr)]! += 0.22 * noise() * Math.exp(-t * 250);
  }
  pass(data, sr, 'high', cab.thump[0] * 0.75, 0.8);
  pass(data, sr, 'bell', cab.thump[0], 1.4, cab.thump[1]);
  pass(data, sr, 'bell', 420, 0.9, -3);
  pass(data, sr, 'bell', cab.bite[0], 1.1, cab.bite[1]);
  if (cab.shelf) {
    pass(data, sr, 'bell', cab.top, 0.8, cab.shelf);
    pass(data, sr, 'low', cab.top * 2, 0.7);
  } else {
    pass(data, sr, 'low', cab.top, 0.9);
    pass(data, sr, 'low', cab.top * 1.15, 0.7);
  }
  return buffer;
}

function speaker(g: Graph) {
  const slot = g.slot();
  return { ...slot, choose: (key: string, at: number) => slot.load(g.convolver(cabResponse(g.ctx, CABS[key]!)), at) };
}

const cabinet = effect({
  id: 'cabinet', name: 'Speaker Cabinet', category: 'amp', bandlab: ['cabinet'],
  about: 'Turns a raw amp or pedal sound into one coming from a speaker.',
  params: [pick('irType', 'Cabinet', cabOptions('twinCab'))],
  build(g) {
    const s = speaker(g);
    return { input: s.input, output: s.output, on: { irType: (at) => s.choose(g.s('irType'), at) } };
  },
});

const mikedCabinet = effect({
  id: 'miked-cabinet', name: 'Miked Cabinet', category: 'amp', bandlab: ['guitarCab'],
  about: 'Pick a cabinet, a microphone and where it stands.',
  params: [
    pick('cabModel', 'Cabinet', cabOptions('4x12CelestionVintage30')),
    pick('micModel', 'Microphone', { shureSM57: 'Dynamic', condenser: 'Condenser', ribbon: 'Ribbon' }),
    pick('micPosition', 'Position', { onAxis: 'Center', offAxis: 'Edge' }),
  ],
  build(g) {
    const s = speaker(g);
    const low = g.biquad('lowshelf', 200, undefined, 0);
    const mid = g.biquad('peaking', 5000, 1, 0);
    const high = g.biquad('highshelf', 3000, undefined, 0);
    series(s.output, low, mid, high);
    // Low shelf, 5 kHz bell, high shelf in dB.
    const mics: Record<string, [number, number, number]> = { shureSM57: [-2, 4, 0], condenser: [1, 0, 3], ribbon: [3, -2, -4] };
    return {
      input: s.input, output: high,
      on: {
        cabModel: (at) => s.choose(g.s('cabModel'), at),
        'micModel micPosition': (at) => {
          const [l, m, h] = mics[g.s('micModel')]!;
          glide(low.gain, l, at); glide(mid.gain, m, at); glide(high.gain, h - (g.s('micPosition') === 'offAxis' ? 6 : 0), at);
        },
      },
    };
  },
});

// shortcut: each vintage model was measured at one drive setting. Estimate 2 dB per step until we have more.
const vintage = (g: Graph) => {
  switch (g.s('staticModel')) {
    case 'orangeGraphic120': return 10.4 + (g.n('drive') - 9.3) * 2;
    case 'jtm45': return 28 + (g.n('drive') - 4.7) * 2;
  }
};

/** Preamp, tone stack and power stage. `gain` is the preamp range in dB. */
function head(g: Graph, gain: [number, number]) {
  const tight = g.biquad('highpass', 70, -3);
  const pre = drive(g, 1, 2, 0.1);
  const bass = g.biquad('lowshelf', 150, undefined, 0);
  const mid = g.biquad('peaking', 600, 0.7, 0);
  const treble = g.biquad('highshelf', 2200, undefined, 0);
  const presence = g.biquad('peaking', 4000, 0.8, 0);
  const power = drive(g, 1.2);
  series(tight, pre.node, g.biquad('highpass', 30, -3), bass, mid, treble, presence, power.node);
  const tone = (f: BiquadFilterNode, key: string, normal = 0, old = 0) => (at: number) =>
    glide(f.gain, (g.n(key) - 5) * 2.4 + (vintage(g) === undefined ? normal : old), at);
  const tones = {
    bass: tone(bass, 'bass', 0, -1.5), mid: tone(mid, 'mid', -3, -6.2), treble: tone(treble, 'treble', 0, 3.6), presence: tone(presence, 'presence'),
  };
  return {
    input: tight,
    output: power.node,
    latency: (2 * DRIVE_FRAMES) / g.ctx.sampleRate,
    /** Applies the drive knob, `trim` dB up or down. */
    gain: (trim: number, at: number) => glide(pre.gain, db(lerp(...gain, g.n('drive') / 10) + trim), at),
    tone: tones,
    // The vintage models drive the power stage after the tone controls, with a clean preamp.
    model: (old: boolean, at: number) => {
      for (const [param, usual, other] of [
        [tight.frequency, 70, 20], [bass.frequency, 150, 100], [mid.frequency, 600, 447], [mid.Q, 0.7, 0.62], [treble.frequency, 2200, 1800],
      ] as const) glide(param, old ? other : usual, at);
      for (const set of Object.values(tones)) set(at);
    },
    power: (push: number | undefined, at: number) => {
      if (push !== undefined) glide(pre.gain, 0.1, at);
      glide(power.gain, push === undefined ? 1.2 : db(push) / 0.0905, at);
    },
  };
}

const ampKnobs = [
  num('drive', 'Gain', 0, 10, 5), num('bass', 'Bass', 0, 10, 5), num('mid', 'Mid', 0, 10, 5), num('treble', 'Treble', 0, 10, 5),
  num('presence', 'Presence', 0, 10, 5),
];

const ampHead = effect({
  id: 'amp-head', name: 'High-Gain Amp Head', category: 'amp', bandlab: ['genericAmp'],
  about: 'Tight, saturated amp without a speaker. Put a cabinet after it.',
  params: [...ampKnobs, num('volume', 'Volume', 0, 10, 5), pick('staticModel', 'Model', {
    mesaDualRectCH3: 'Modern High Gain', crunch: 'Crunch', orangeGraphic120: 'Round Vintage', jtm45: 'Vintage Crunch',
  })],
  build(g) {
    const amp = head(g, [16, 58]);
    const out = g.gain();
    const top = g.slot();
    amp.output.connect(top.input);
    top.output.connect(out);
    const drive = (at: number) => {
      const push = vintage(g);
      amp.power(push, at);
      if (push === undefined) amp.gain(g.s('staticModel') === 'crunch' ? -18 : 0, at);
    };
    const volume = (at: number) => glide(out.gain, knob(g.n('volume')) * (({ orangeGraphic120: 0.225, jtm45: 0.15 } as Record<string, number>)[g.s('staticModel')] ?? 0.45), at);
    return {
      input: amp.input, output: out, latency: amp.latency,
      on: {
        ...amp.tone,
        drive, volume,
        staticModel: (at) => {
          const old = vintage(g) !== undefined;
          top.load(old ? g.biquad('lowpass', 8500, -3) : g.gain(), at);
          amp.model(old, at);
          drive(at);
          volume(at);
        },
      },
    };
  },
});

const guitarAmp = effect({
  id: 'guitar-amp', name: 'Guitar Amp', category: 'amp', bandlab: ['guitarAmp'],
  about: 'A complete amp with its speaker, from clean to crunchy.',
  params: [...ampKnobs, num('master', 'Master', 0, 10, 5), pick('irType', 'Cabinet', cabOptions('tweedCabShort'))],
  build(g) {
    const amp = head(g, [0, 40]);
    const cab = speaker(g);
    const out = g.gain();
    series(amp.output, cab.input);
    series(cab.output, out);
    return {
      input: amp.input, output: out, latency: amp.latency,
      on: {
        ...amp.tone,
        drive: (at) => amp.gain(0, at),
        irType: (at) => cab.choose(g.s('irType'), at),
        master: (at) => glide(out.gain, knob(g.n('master')) * 0.6, at),
      },
    };
  },
});

interface AmpVoice {
  label: string;
  cab: string;
  tight: number;
  gain: [number, number];
  shape: number;
  bias: number;
  /** [bass Hz, mid Hz, treble Hz, mid Q]. */
  stack: [number, number, number, number];
  /** Neutral tone offsets [bass, mid, treble, presence] in dB. */
  voice: [number, number, number, number];
  power: number;
  trim: number;
}

const AMP_VOICES: Record<string, AmpVoice> = {
  clean: { label: 'Guitar — Clean', cab: 'twinCab', tight: 65, gain: [-6, 16], shape: 0, bias: 0, stack: [120, 500, 2600, 0.7], voice: [1, -4, 3.5, 1.5], power: 0.9, trim: 0.65 },
  tweed: { label: 'Guitar — Tweed', cab: 'tweedCabShort', tight: 55, gain: [4, 30], shape: 0, bias: 0.14, stack: [150, 750, 2000, 0.85], voice: [2, 3.5, -2.5, -1], power: 1.5, trim: 0.5 },
  edge: { label: 'Guitar — Edge of Breakup', cab: '1x12TweedDeluxe', tight: 80, gain: [6, 32], shape: 2, bias: 0.08, stack: [130, 900, 2800, 0.9], voice: [-1, 1.5, 3, 2], power: 1.35, trim: 0.5 },
  british: { label: 'Guitar — British Crunch', cab: '4x12CelestionVintage30', tight: 95, gain: [14, 46], shape: 2, bias: 0.1, stack: [140, 1100, 2400, 0.95], voice: [-1.5, 4, 2, 2.5], power: 1.6, trim: 0.42 },
  highGain: { label: 'Guitar — High Gain', cab: '4x12MesaBoogie', tight: 130, gain: [22, 60], shape: 2, bias: 0.12, stack: [130, 550, 2400, 0.8], voice: [1.5, -5.5, 2.5, 3.5], power: 1.8, trim: 0.36 },
  bassClean: { label: 'Bass — Clean', cab: '8x10Ampeg', tight: 28, gain: [-6, 14], shape: 0, bias: 0, stack: [85, 400, 1800, 0.7], voice: [3, -1, 1, 0], power: 0.85, trim: 0.72 },
  bassTube: { label: 'Bass — Warm Tube', cab: '8x10Ampeg', tight: 32, gain: [4, 26], shape: 0, bias: 0.15, stack: [95, 500, 1500, 0.8], voice: [4, 2.5, -2, -1], power: 1.5, trim: 0.52 },
  bassDriven: { label: 'Bass — Driven', cab: '8x10Ampeg', tight: 45, gain: [14, 44], shape: 2, bias: 0.12, stack: [90, 850, 2000, 0.9], voice: [3, 3, 2.5, 2], power: 1.7, trim: 0.42 },
};

const multiAmp = effect({
  id: 'amp-collection', name: 'Guitar & Bass Amps', category: 'amp', bandlab: [],
  about: 'Eight guitar and bass amp characters with a matched or chosen speaker cabinet.',
  params: [
    pick('model', 'Amp', Object.fromEntries(Object.entries(AMP_VOICES).map(([k, v]) => [k, v.label])), 'clean'),
    ...ampKnobs,
    num('master', 'Master', 0, 10, 5),
    pick('cabinet', 'Cabinet', { auto: 'Matched', off: 'None', ...cabOptions('twinCab') }, 'auto'),
  ],
  build(g) {
    const tight = g.biquad('highpass', 65, -3);
    const pre = drive(g, 1, 0, 0);
    const bass = g.biquad('lowshelf', 120, undefined, 0);
    const mid = g.biquad('peaking', 500, 0.7, 0);
    const treble = g.biquad('highshelf', 2600, undefined, 0);
    const presence = g.biquad('peaking', 4000, 0.8, 0);
    const power = drive(g, 1);
    const cab = g.slot();
    const out = g.gain();
    series(tight, pre.node, g.biquad('highpass', 24, -3), bass, mid, treble, presence, power.node, cab.input);
    series(cab.output, out);
    const voice = () => AMP_VOICES[g.s('model')]!;
    const setDrive = (at: number) => glide(pre.gain, db(lerp(...voice().gain, g.n('drive') / 10)), at);
    const setTone = (at: number) => {
      const [b, m, t, p] = voice().voice;
      glide(bass.gain, (g.n('bass') - 5) * 2.4 + b, at);
      glide(mid.gain, (g.n('mid') - 5) * 2.4 + m, at);
      glide(treble.gain, (g.n('treble') - 5) * 2.4 + t, at);
      glide(presence.gain, (g.n('presence') - 5) * 2.4 + p, at);
    };
    const setMaster = (at: number) => glide(out.gain, knob(g.n('master')) * voice().trim, at);
    const setCab = (at: number) => {
      const chosen = g.s('cabinet');
      if (chosen === 'off') cab.load(g.gain(), at);
      else cab.load(g.convolver(cabResponse(g.ctx, CABS[chosen === 'auto' ? voice().cab : chosen]!)), at);
    };
    return {
      input: tight, output: out, latency: (2 * DRIVE_FRAMES) / g.ctx.sampleRate,
      on: {
        model: (at) => {
          const v = voice();
          glide(tight.frequency, v.tight, at);
          glide(pre.shape, v.shape, at);
          glide(audioParam(pre.node, 'bias'), v.bias, at);
          glide(bass.frequency, v.stack[0], at);
          glide(mid.frequency, v.stack[1], at);
          glide(treble.frequency, v.stack[2], at);
          glide(mid.Q, v.stack[3], at);
          glide(power.gain, v.power, at);
          setDrive(at); setTone(at); setMaster(at); setCab(at);
        },
        drive: setDrive,
        'bass mid treble presence': setTone,
        master: setMaster,
        cabinet: setCab,
      },
    };
  },
});

export const amps = [multiAmp, ampHead, guitarAmp, cabinet, mikedCabinet];

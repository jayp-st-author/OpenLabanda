/** Shared parts for building effects: parameter handling, a small graph builder and note lengths. */
import type { ParamValue } from '../model/types.ts';
import type { ChoiceParam, EffectDef, EffectNode, NumberParam, ParamDef, SwitchParam } from './types.ts';

// Parameters

export const num = (
  key: string, label: string, min: number, max: number, def: number, unit = '', curve: 'linear' | 'log' = 'linear',
): NumberParam => ({ type: 'number', key, label, min, max, default: def, unit, curve });

/** `options` maps stored value to label; the first one is the default unless `def` is given. */
export const pick = (key: string, label: string, options: Record<string, string>, def?: string): ChoiceParam => ({
  type: 'choice', key, label, default: def ?? Object.keys(options)[0]!,
  options: Object.entries(options).map(([value, text]) => ({ value, label: text })),
});

export const flag = (key: string, label: string, def = false): SwitchParam => ({ type: 'switch', key, label, default: def });

const NOTES = { whole: 4, half: 2, quarter: 1, eighth: 0.5, sixteenth: 0.25, thirtysecond: 0.125 };
const FEELS = { '': 1, Dotted: 1.5, Triplet: 2 / 3 };

/** Every note length in its canonical spelling, e.g. `eighthNoteDotted`, with its length in beats. */
const noteBeats = new Map<string, number>();
const noteLabels: Record<string, string> = {};
for (const [note, beats] of Object.entries(NOTES)) {
  for (const [feel, factor] of Object.entries(FEELS)) {
    noteBeats.set(`${note}Note${feel}`, beats * factor);
    noteLabels[`${note}Note${feel}`] = `1/${4 / beats}${feel && ` ${feel.toLowerCase()}`}`;
  }
}

/** Reads any spelling ("dottedEighthNote", "eighthNoteDotted", "EIGHTHNOTE") as the canonical one. */
function canonicalNote(text: string): string | undefined {
  const t = text.toLowerCase();
  // "thirtysecond" before the rest, so no shorter name can match inside it.
  const note = Object.keys(NOTES).reverse().find((n) => t.includes(n));
  if (!note) return undefined;
  return `${note}Note${t.includes('dotted') ? 'Dotted' : t.includes('triplet') ? 'Triplet' : ''}`;
}

export const notePick = (key: string, label: string, def = 'quarterNote') => pick(key, label, noteLabels, def);

export const noteSeconds = (note: string, bpm: number) => ((noteBeats.get(canonicalNote(note) ?? '') ?? 1) * 60) / bpm;

export function resolveValue(param: ParamDef, value: ParamValue | undefined): ParamValue {
  if (value === undefined || value === null) return param.default;
  if (param.type === 'switch') {
    if (typeof value === 'string') return value === 'true' || (value !== 'false' && param.default);
    return Boolean(value);
  }
  if (param.type === 'number') {
    const v = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(v) ? Math.min(param.max, Math.max(param.min, v)) : param.default;
  }
  const text = String(value);
  const known = (v: string | undefined) => param.options.find((o) => o.value.toLowerCase() === v?.toLowerCase())?.value;
  return known(text) ?? known(canonicalNote(text)) ?? param.default;
}

export const defaultParams = (def: EffectDef): Record<string, ParamValue> =>
  Object.fromEntries(def.params.map((p) => [p.key, p.default]));

/** Fills in defaults, clamps numbers to their range and replaces invalid choices. Unknown keys are dropped. */
export const resolveParams = (def: Pick<EffectDef, 'params'>, params: Record<string, ParamValue>): Record<string, ParamValue> =>
  Object.fromEntries(def.params.map((p) => [p.key, resolveValue(p, params[p.key])]));

// Audio

export const db = (v: number) => 10 ** (v / 20);
/** A 0..10 pedal or amp knob as gain: 5 is unity, 10 is +12 dB, 0 is nearly silent. */
export const knob = (v: number) => db(v < 5 ? (v - 5) * 8 : (v - 5) * 2.4);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Straight lines between measured points; flat outside them. */
export function between(points: [x: number, y: number][], x: number): number {
  const i = points.findIndex(([px]) => px >= x);
  if (i < 0) return points.at(-1)![1];
  const b = points[i]!;
  const a = points[i - 1] ?? b;
  return a === b ? b[1] : lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
}

/** Time value meaning "before any sound": jump straight to the value. */
const INIT = -1;

export function glide(param: AudioParam, value: number, at: number, timeConstant = 0.01): void {
  if (at < 0) param.value = value;
  else param.setTargetAtTime(value, at, timeConstant);
}

/** When a change asked for at `at` should happen; before the context has started nothing can click. */
export const when = (ctx: BaseAudioContext, at = ctx.currentTime) =>
  ctx.currentTime === 0 && at <= 0 ? INIT : Math.max(at, ctx.currentTime);

/** Repeatable noise in -1..1. */
export function random(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/** Connects nodes one after another and returns the last. */
export function series(...nodes: AudioNode[]): AudioNode {
  return nodes.reduce((a, b) => a.connect(b));
}

export function audioParam(node: AudioWorkletNode, name: string): AudioParam {
  const p = node.parameters.get(name);
  if (!p) throw new Error(`The audio processor has no "${name}" setting.`);
  return p;
}

/** Holds one replaceable node, crossfading when it is exchanged. */
export interface Slot {
  input: GainNode;
  output: GainNode;
  load(node: AudioNode, at: number): void;
}

/** Creates nodes, keeps track of them for disposal, and gives typed access to the current parameters. */
export class Graph {
  private owned = new Set<AudioNode>();
  readonly ctx: BaseAudioContext;
  readonly bpm: number;
  readonly values: Record<string, ParamValue>;

  constructor(ctx: BaseAudioContext, bpm: number, values: Record<string, ParamValue>) {
    this.ctx = ctx;
    this.bpm = bpm;
    this.values = values;
  }

  n(key: string) { return this.values[key] as number; }
  s(key: string) { return this.values[key] as string; }
  b(key: string) { return this.values[key] as boolean; }
  /** Seconds for a parameter that holds a note length. */
  note(key: string) { return noteSeconds(this.s(key), this.bpm); }

  private own<T extends AudioNode>(node: T): T {
    this.owned.add(node);
    return node;
  }

  gain(value = 1): GainNode {
    const node = this.own(this.ctx.createGain());
    node.gain.value = value;
    return node;
  }

  /** A unity gain that always carries two channels, so mono input reaches both sides. */
  stereo(): GainNode {
    const node = this.gain();
    node.channelCount = 2;
    node.channelCountMode = 'explicit';
    return node;
  }

  /** A gain that mixes its input down to one channel. */
  mono(value = 1): GainNode {
    const node = this.gain(value);
    node.channelCount = 1;
    node.channelCountMode = 'explicit';
    return node;
  }

  biquad(type: BiquadFilterType, frequency: number, q?: number, gain?: number): BiquadFilterNode {
    const node = this.own(this.ctx.createBiquadFilter());
    node.type = type;
    node.frequency.value = frequency;
    if (q !== undefined) node.Q.value = q;
    if (gain !== undefined) node.gain.value = gain;
    return node;
  }

  delay(seconds: number, max = 1): DelayNode {
    const node = this.own(this.ctx.createDelay(max));
    node.delayTime.value = seconds;
    return node;
  }

  /** A running LFO; `phase` in radians, 0 is a sine starting upwards. */
  lfo(hz: number, phase = 0): OscillatorNode {
    const node = this.own(this.ctx.createOscillator());
    node.frequency.value = hz;
    if (phase) {
      const real = new Float32Array([0, Math.sin(phase)]);
      const imag = new Float32Array([0, Math.cos(phase)]);
      node.setPeriodicWave(this.ctx.createPeriodicWave(real, imag, { disableNormalization: true }));
    }
    node.start();
    return node;
  }

  /** A repeating control signal; `shape` gets 0..1 through the cycle. Set its speed with `playbackRate` = Hz. */
  cycle(shape: (x: number) => number): AudioBufferSourceNode {
    const length = Math.round(this.ctx.sampleRate);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    buffer.getChannelData(0).forEach((_, i, a) => { a[i] = shape(i / length); });
    const node = this.own(this.ctx.createBufferSource());
    node.buffer = buffer;
    node.loop = true;
    node.start();
    return node;
  }

  shaper(curve: number[]): WaveShaperNode {
    const node = this.own(this.ctx.createWaveShaper());
    node.curve = new Float32Array(curve);
    return node;
  }

  convolver(ir: AudioBuffer): ConvolverNode {
    const node = this.own(this.ctx.createConvolver());
    node.normalize = false;
    node.buffer = ir;
    return node;
  }

  pan(value: number): StereoPannerNode {
    const node = this.own(this.ctx.createStereoPanner());
    node.pan.value = value;
    return node;
  }

  split(): ChannelSplitterNode { return this.own(this.ctx.createChannelSplitter(2)); }
  merge(): ChannelMergerNode { return this.own(this.ctx.createChannelMerger(2)); }
  compressor(): DynamicsCompressorNode { return this.own(this.ctx.createDynamicsCompressor()); }

  /** One of our processors. They all put out two channels and stop when sent any message. */
  worklet(name: string, processorOptions: object = {}, inputs = 1): AudioWorkletNode {
    return this.own(new AudioWorkletNode(this.ctx, name, {
      numberOfInputs: inputs, numberOfOutputs: 1, outputChannelCount: [2], processorOptions,
    }));
  }

  slot(): Slot {
    const input = this.gain();
    const output = this.gain();
    let current: { node: AudioNode; fade: GainNode } | undefined;
    return {
      input,
      output,
      load: (node, at) => {
        const old = current;
        const fade = this.gain(old && at >= 0 ? 0 : 1);
        input.connect(node).connect(fade).connect(output);
        current = { node, fade };
        if (!old) return;
        glide(fade.gain, 1, at);
        glide(old.fade.gain, 0, at);
        const release = () => { input.disconnect(old.node); this.release(old.node); this.release(old.fade); };
        if (at < 0) release();
        // Offline time doesn't follow the clock, and an offline graph is short-lived anyway.
        else if (!('startRendering' in this.ctx)) setTimeout(() => { if (this.owned.has(old.node)) release(); }, (at - this.ctx.currentTime) * 1000 + 200);
      },
    };
  }

  private release(node: AudioNode): void {
    this.owned.delete(node);
    if (node instanceof AudioWorkletNode) node.port.postMessage('stop');
    if ('stop' in node) (node as AudioScheduledSourceNode).stop();
    node.disconnect();
  }

  dispose(): void {
    for (const node of [...this.owned]) this.release(node);
  }
}

export interface Built {
  input: AudioNode;
  output: AudioNode;
  /**
   * What to do when parameters change. One entry may serve several, separated by spaces. Each runs
   * once at the start; `at` goes straight to `glide` or `Slot.load`.
   */
  on: Record<string, (at: number) => void>;
  /** Seconds. */
  latency?: number;
}

/** A dry path beside a wet one. `mix(0)` is all dry, `mix(1)` all wet; `dryDelay` lines the two up. */
export function dryWet(g: Graph, wet: { input: AudioNode; output: AudioNode }, dryDelay = 0) {
  const input = g.gain();
  const output = g.gain();
  const dry = g.gain();
  const wetGain = g.gain(0);
  input.connect(wet.input);
  wet.output.connect(wetGain).connect(output);
  series(input, ...(dryDelay ? [g.delay(dryDelay)] : []), dry, output);
  return {
    input,
    output,
    dry: dry.gain,
    wet: wetGain.gain,
    mix(amount: number, at: number) {
      glide(dry.gain, 1 - amount, at);
      glide(wetGain.gain, amount, at);
    },
  };
}

/** A filter whose type can change without a click; type `null` lets everything through. */
export function morphFilter(g: Graph, onLoad?: (f: BiquadFilterNode) => void) {
  const slot = g.slot();
  let filter: BiquadFilterNode | undefined;
  return {
    input: slot.input,
    output: slot.output,
    load(type: BiquadFilterType | null, frequency: number, q: number, gain: number, at: number) {
      filter = type ? g.biquad(type, frequency, q, gain) : undefined;
      if (filter) onLoad?.(filter);
      slot.load(filter ?? g.gain(), at);
    },
    set(frequency: number, q: number, gain: number, at: number) {
      if (!filter) return;
      glide(filter.frequency, frequency, at);
      glide(filter.Q, q, at);
      glide(filter.gain, gain, at);
    },
  };
}

/** The level of a signal as a control signal, about 0..0.6 for full-scale sound. */
export function follower(g: Graph, source: AudioNode, releaseSeconds: number) {
  const smooth = g.biquad('lowpass', 0.35 / releaseSeconds, -6);
  series(source, g.mono(), g.shaper([1, 0, 1]), smooth);
  return smooth;
}

/** Drive stage from processors.ts. */
export function drive(g: Graph, gain = 1, shape = 0, bias = 0) {
  const node = g.worklet('ol-drive');
  audioParam(node, 'gain').value = gain;
  audioParam(node, 'shape').value = shape;
  audioParam(node, 'bias').value = bias;
  return { node, gain: audioParam(node, 'gain'), shape: audioParam(node, 'shape') };
}

/**
 * Protects ears and speakers: what goes beyond +23.5 dBFS (15) is taken away again. Below that the
 * curve is zero, so sound passes unchanged. One point per unit, up to +72 dBFS.
 */
const EXCESS = Array.from({ length: 8193 }, (_, i) => { const x = i - 4096; return -Math.sign(x) * Math.max(0, Math.abs(x) - 15); });

/** Turns a graph description into an effect definition. */
export function effect(
  spec: Omit<EffectDef, 'create' | 'match'> & { match?: 'measured'; build(g: Graph): Built },
): EffectDef {
  const { build, ...rest } = spec;
  return {
    match: 'similar',
    ...rest,
    create(ctx, params, env): EffectNode {
      const g = new Graph(ctx, env.bpm > 0 ? env.bpm : 120, resolveParams(spec, params));
      const built = build(g);
      const handlers = new Map<string, (at: number) => void>();
      for (const [keys, run] of Object.entries(built.on)) {
        for (const key of keys.split(' ')) handlers.set(key, run);
        run(INIT);
      }
      const output = g.gain();
      built.output.connect(output);
      series(built.output, g.gain(1 / 4096), g.shaper(EXCESS), output);
      return {
        input: built.input,
        output,
        latency: built.latency ?? 0,
        set(key, value, at) {
          const param = spec.params.find((p) => p.key === key);
          if (!param) return;
          g.values[key] = resolveValue(param, value);
          handlers.get(key)?.(when(ctx, at));
        },
        dispose: () => g.dispose(),
      };
    },
  };
}

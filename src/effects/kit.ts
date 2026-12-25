/** Shared parts for building effects: parameter handling, a small graph builder and note lengths. */
import type { ParamValue } from '../model/types.ts';
import { ARRIVE } from './processors.ts';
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
  // Saved projects may lack the whole list.
  Object.fromEntries(def.params.map((p) => [p.key, resolveValue(p, params?.[p.key])]));

// Audio

export const db = (v: number) => 10 ** (v / 20);
/** A 0..10 pedal or amp knob as gain: 5 is unity, 10 is +12 dB, 0 is nearly silent. */
export const knob = (v: number) => db(v < 5 ? (v - 5) * 8 : (v - 5) * 2.4);
/** One wave for x from 0 to 1, starting upwards. */
export const sine = (x: number) => Math.sin(2 * Math.PI * x);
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

/** `at`, or now when that is past or no time at all. */
export const notPast = (ctx: BaseAudioContext, at?: number) => (Number.isFinite(at) ? Math.max(at!, ctx.currentTime) : ctx.currentTime);

/** The settings our nodes can have. Going through all properties of a node would copy its curves and buffers. */
const NATIVE_PARAMS = ['gain', 'frequency', 'detune', 'Q', 'delayTime', 'pan', 'threshold', 'knee', 'ratio', 'attack', 'release', 'offset'];

function paramsOf(node: AudioNode): Iterable<AudioParam> {
  if (node instanceof AudioWorkletNode) return node.parameters.values();
  const all = node as unknown as Record<string, unknown>;
  return NATIVE_PARAMS.map((name) => all[name]).filter((p) => p instanceof AudioParam);
}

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
  /** `drop` runs when the node is let go, to undo connections made to it elsewhere. */
  load(node: AudioNode, at: number, drop?: () => void): void;
}

/**
 * Sets the speed of a repeating movement in Hz. It keeps to the song's time, `delay` cycles late.
 * `free` is for speeds not tied to the beat: a change goes on from where the movement is.
 */
export type Tempo = (hz: number, at: number, free?: boolean, delay?: number) => void;

/** A change that hasn't been heard yet: asked for at `at`, taking hold at `from`. */
interface Plan {
  at: number;
  from: number;
  run(from: number): void;
  undo: (() => void)[];
}

/** Creates nodes, keeps track of them for disposal, and gives typed access to the current parameters. */
export class Graph {
  private owned = new Set<AudioNode>();
  /** In the order of `from`. */
  private plans: Plan[] = [];
  private undo: (() => void)[] | undefined;
  /** Song second at context time 0. Until told otherwise, the song starts with the effect. */
  private origin: number;
  private restarts: ((at: number) => void)[] = [];
  /** Tell processors how many frames the song is ahead of the context. */
  private clocks: ((ahead: number, at: number) => void)[] = [];
  readonly ctx: BaseAudioContext;
  readonly bpm: number;
  readonly values: Record<string, ParamValue>;

  constructor(ctx: BaseAudioContext, bpm: number, values: Record<string, ParamValue>) {
    this.ctx = ctx;
    this.bpm = bpm;
    this.values = values;
    this.origin = -ctx.currentTime;
  }

  n(key: string) { return this.values[key] as number; }
  s(key: string) { return this.values[key] as string; }
  b(key: string) { return this.values[key] as boolean; }
  /** Seconds for a parameter that holds a note length. */
  note(key: string) { return noteSeconds(this.s(key), this.bpm); }
  /** The nearest time that is a whole number of frames, for delays that count as latency. */
  whole(seconds: number) { return Math.round(seconds * this.ctx.sampleRate) / this.ctx.sampleRate; }

  /**
   * Makes a change; `run` gets the time for `glide` and has to tell `onUndo` how to restore whatever
   * it changes besides audio parameters. Changes build on each other, so the ones already planned
   * for later are taken back first and made again on top of this one.
   */
  plan(run: (from: number) => void, at?: number, from = at): void {
    const plan = { at: notPast(this.ctx, at), from: notPast(this.ctx, from), run, undo: [] };
    this.plans = this.plans.filter((p) => p.from > this.ctx.currentTime);
    const later = this.plans.find((p) => p.from > plan.from);
    this.make([plan, ...(later ? this.takeBack(later.from) : [])]);
  }

  /** Forgets changes planned for `at` or later. */
  cancel(at: number): void {
    const since = notPast(this.ctx, at);
    this.plans = this.plans.filter((p) => p.from > this.ctx.currentTime);
    const first = this.plans.find((p) => p.at >= since);
    // One asked for earlier may take hold later, so it can be among them.
    if (first) this.make(this.takeBack(first.from).filter((p) => p.at < since));
  }

  /** Inside `plan`: what to do when the change is taken back. */
  onUndo(restore: () => void): void {
    this.undo?.push(restore);
  }

  private make(plans: Plan[]): void {
    for (const p of plans) {
      this.undo = p.undo = [];
      p.run(p.from === 0 ? INIT : p.from);
      this.undo = undefined;
      if (p.from > this.ctx.currentTime) this.plans.push(p);
    }
  }

  /** Undoes everything that takes hold at `from` or later, which must be in the future, and returns it. */
  private takeBack(from: number): Plan[] {
    const first = this.plans.findIndex((p) => p.from >= from);
    const plans = this.plans.splice(first);
    for (const node of this.owned) for (const param of paramsOf(node)) param.cancelScheduledValues(from);
    for (const p of plans.toReversed()) for (const restore of p.undo.toReversed()) restore();
    return plans;
  }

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

  /** A repeating control signal in step with the song; `shape` gets 0..1 through the cycle. */
  cycle(shape: (x: number) => number): { node: AudioNode; tempo: Tempo } {
    const node = this.worklet('ol-cycle', { shape: Float32Array.from({ length: 2048 }, (_, i) => shape(i / 2048)) }, 0);
    return { node, tempo: this.tempo(node) };
  }

  /**
   * Drives a processor whose place in its cycle is context time * `rate` + `offset`. Being worked
   * out from the time, it can't drift, and a jump needs nothing but another offset.
   */
  tempo(node: AudioWorkletNode): Tempo {
    let rate = 1;
    let late = 0;
    let turn = 0;
    const undoable = () => {
      const was = [rate, late, turn] as const;
      this.onUndo(() => { [rate, late, turn] = was; });
    };
    const place = (at: number) => {
      // One with a clock knows where the song is.
      const cycles = (node.parameters.has('song') ? 0 : this.origin * rate) + turn - late;
      for (const [name, value] of [['rate', rate], ['offset', cycles - Math.floor(cycles)]] as const) {
        const param = audioParam(node, name);
        if (at < 0) param.value = value;
        else param.setValueAtTime(value, at);
      }
    };
    this.restarts.push((at) => { undoable(); turn = 0; place(at); });
    return (hz, at, free = false, delay = 0) => {
      undoable();
      // As exact as the processor sees it, or the two would drift apart.
      const next = Math.fround(hz);
      turn = free && at >= 0 ? turn + (this.origin + at) * (rate - next) : 0;
      rate = next;
      late = delay;
      place(at);
    };
  }

  /** Song second `songTime` sounds at context time `at`, and reaches what moves `delay` seconds later. */
  sync(at: number, songTime: number, delay = 0): void {
    if (!Number.isFinite(at) || !Number.isFinite(songTime)) return;
    const { sampleRate } = this.ctx;
    const ahead = Math.round(songTime * sampleRate) - Math.round(at * sampleRate);
    // Processors read settings once per block. This is for the one that `at` is in.
    if (this.clocks.length) this.plan((from) => this.clocks.forEach((set) => set(ahead, from)), at, at - 127.5 / sampleRate);
    // What moves glides to its new place, so be early to be there on time.
    if (this.restarts.length) this.plan((from) => {
      const was = this.origin;
      this.onUndo(() => { this.origin = was; });
      this.origin = songTime - at - delay;
      this.restarts.forEach((restart) => restart(from));
    }, at, at + delay - ARRIVE - 128 / sampleRate);
  }

  /** A control signal that stays the same. */
  constant(value = 0): ConstantSourceNode {
    const node = this.own(this.ctx.createConstantSource());
    node.offset.value = value;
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
    const node = this.own(new AudioWorkletNode(this.ctx, name, {
      numberOfInputs: inputs, numberOfOutputs: 1, outputChannelCount: [2], processorOptions,
    }));
    if (node.parameters.has('song')) {
      this.clocks.push((ahead, at) => {
        const song = Math.fround(ahead);
        for (const [name, value] of [['song', song], ['fine', ahead - song]] as const) {
          const param = audioParam(node, name);
          if (at < 0) param.value = value;
          else param.setValueAtTime(value, at);
        }
      });
    }
    return node;
  }

  slot(): Slot {
    const input = this.gain();
    const output = this.gain();
    type Loaded = { node: AudioNode; fade: GainNode; drop?: () => void };
    let current: Loaded | undefined;
    const letGo = (it: Loaded) => { input.disconnect(it.node); it.drop?.(); this.release(it.node); this.release(it.fade); };
    return {
      input,
      output,
      load: (node, at, drop) => {
        const old = current;
        const fade = this.gain(old && at >= 0 ? 0 : 1);
        input.connect(node).connect(fade).connect(output);
        const next = current = { node, fade, drop };
        if (!old) return;
        glide(fade.gain, 1, at);
        glide(old.fade.gain, 0, at);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const wait = () => {
          timer = setTimeout(() => {
            if (!this.owned.has(old.node)) return;
            // The context's time stands still while it is suspended.
            if (this.ctx.currentTime < at + 0.1) wait();
            else letGo(old);
          }, Math.max(0, at - this.ctx.currentTime) * 1000 + 200);
        };
        if (at < 0) letGo(old);
        // Offline time doesn't follow the clock, and an offline graph is short-lived anyway.
        else if (!('startRendering' in this.ctx)) wait();
        this.onUndo(() => { clearTimeout(timer); letGo(next); current = old; });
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

/** A dry path beside a wet one. `mix(0)` and `round(0)` are all dry, 1 is all wet; `dryDelay` lines the two up. */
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
    /** Along a quarter circle, so the middle is as loud as the ends. */
    round(amount: number, at: number) {
      glide(dry.gain, Math.cos((amount * Math.PI) / 2), at);
      glide(wetGain.gain, Math.sin((amount * Math.PI) / 2), at);
    },
  };
}

/** Hz. Chromium rounds what a filter feeds back to 32 bits; far below this, loud sound drifts away. */
const LOWEST = 20;
/** Cents, more than all movement together. */
const FAR = 48000;

/** Adds up `movers`, in cents, but never lowers a filter at `rest(frequency)` below `LOWEST`. */
function movement(g: Graph, movers: AudioNode[]) {
  const room = g.constant();
  const sum = g.gain(1 / FAR);
  const output = g.gain();
  for (const node of [...movers, room]) node.connect(sum);
  // Counted from the lowest place, so a curve that is flat up to 0 cuts off what goes below it.
  series(sum, g.shaper([0, 0, 1]), g.gain(FAR), output);
  series(room, g.gain(-1), output);
  return { output, rest: (frequency: number, at: number) => glide(room.offset, 1200 * Math.log2(Math.max(1, frequency / LOWEST)), at) };
}

/**
 * A filter whose type can change without a click; type `null` lets everything through. `movers` shift its frequency, in
 * cents, down to 20 Hz at most.
 */
export function morphFilter(g: Graph, movers: AudioNode[] = []) {
  const slot = g.slot();
  const moved = movers.length ? movement(g, movers) : undefined;
  let filter: BiquadFilterNode | undefined;
  return {
    input: slot.input,
    output: slot.output,
    load(type: BiquadFilterType | null, frequency: number, q: number, gain: number, at: number) {
      const next = type ? g.biquad(type, frequency, q, gain) : undefined;
      const was = filter;
      g.onUndo(() => { filter = was; });
      filter = next;
      moved?.rest(frequency, at);
      if (next) moved?.output.connect(next.detune);
      slot.load(next ?? g.gain(), at, next && (() => moved?.output.disconnect(next.detune)));
    },
    set(frequency: number, q: number, gain: number, at: number) {
      if (!filter) return;
      moved?.rest(frequency, at);
      glide(filter.frequency, frequency, at);
      glide(filter.Q, q, at);
      glide(filter.gain, gain, at);
    },
  };
}

/** The level of a signal as a control signal, about 0..0.6 for full-scale sound. */
export function follower(g: Graph, source: AudioNode, releaseSeconds: number) {
  const node = g.worklet('ol-level', { damping: -6 });
  const frequency = audioParam(node, 'frequency');
  frequency.value = 0.35 / releaseSeconds;
  source.connect(node);
  return { node, frequency };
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
          g.plan((from) => {
            const was = g.values[key]!;
            g.onUndo(() => { g.values[key] = was; });
            g.values[key] = resolveValue(param, value);
            handlers.get(key)?.(from);
          }, at);
        },
        // Whatever moves sits behind the effect's own delay.
        sync: (at, songTime) => g.sync(at, songTime, built.latency),
        cancel: (at) => g.cancel(at),
        dispose: () => g.dispose(),
      };
    },
  };
}

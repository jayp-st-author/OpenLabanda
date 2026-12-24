/**
 * As much of Web Audio as our mixer uses offline, for Web Workers, which have none. It follows the specification
 * (https://webaudio.github.io/web-audio-api/) and leaves out what we don't use. This file has what all nodes share.
 */
import type { OfflineAudioContext } from './context.ts';

/** Frames worked out at a time. */
export const BLOCK = 128;
const ZERO = new Float32Array(BLOCK);

/** One block of sound on its way between nodes. Its channels may belong to another node, so only who made it writes to it. */
export class Bus {
  /** Channels in use; `ch` may hold more. */
  count = 1;
  /** All zero, so whoever gets it can save the work. */
  silent = true;
  ch: Float32Array[] = [];

  /** Make it ready to be written. */
  use(count: number): this {
    while (this.ch.length < count) this.ch.push(new Float32Array(BLOCK));
    this.count = count;
    this.silent = false;
    return this;
  }
}

const silences: Bus[] = [];
/** Shared silence. */
export function silence(count: number): Bus {
  return silences[count] ??= Object.assign(new Bus(), { count, ch: Array.from({ length: count }, () => ZERO) });
}

/** What a node puts out, for others to read once it has run. */
export class Output {
  readonly node: AudioNode;
  readonly to = new Set<Input | AudioParam>();
  bus = silence(1);
  constructor(node: AudioNode) { this.node = node; }
}

const add = (out: Float32Array, x: Float32Array): void => { for (let i = 0; i < BLOCK; i++) out[i]! += x[i]!; };

export class Input {
  readonly from: Output[] = [];
  private readonly node: AudioNode;
  private readonly mix = new Bus();
  private readonly half = new Float32Array(BLOCK);
  constructor(node: AudioNode) { this.node = node; }

  /** Everything connected here added up, in as many channels as the node asks for. Only to be read. */
  pull(): Bus {
    const { from, node: { channelCountMode: mode, channelCount, channelInterpretation } } = this;
    let count = 1;
    let loud = 0;
    let only: Bus | undefined;
    for (let i = 0; i < from.length; i++) {
      const { bus } = from[i]!;
      if (bus.count > count) count = bus.count;
      if (!bus.silent) { loud++; only = bus; }
    }
    if (mode === 'explicit') count = channelCount;
    else if (mode === 'clamped-max') count = Math.min(count, channelCount);
    if (!only) return silence(count);
    if (loud === 1 && only.count === count) return only;
    const speakers = channelInterpretation === 'speakers';
    const out = this.mix.use(count);
    let first = true;
    for (let i = 0; i < from.length; i++) {
      const { bus } = from[i]!;
      if (bus.silent) continue;
      for (let c = 0; c < count; c++) {
        // Layouts of more than two speakers only ever meet their equals here.
        const x = speakers && bus.count === 2 && count === 1 ? this.fold(bus) : speakers && bus.count === 1 && count === 2 ? bus.ch[0]! : c < bus.count ? bus.ch[c]! : ZERO;
        if (first) out.ch[c]!.set(x);
        else add(out.ch[c]!, x);
      }
      first = false;
    }
    return out;
  }

  private fold({ ch }: Bus): Float32Array {
    const { half } = this, l = ch[0]!, r = ch[1]!;
    for (let i = 0; i < BLOCK; i++) half[i] = 0.5 * (l[i]! + r[i]!);
    return half;
  }
}

/** Something that has its turn in every block. */
export interface Step { process(): void }

export interface NodeOptions { channelCount?: number; channelCountMode?: ChannelCountMode; channelInterpretation?: ChannelInterpretation }

export class AudioNode implements Step {
  readonly context: OfflineAudioContext;
  readonly inputs: Input[];
  readonly outputs: Output[];
  /** Lets nothing through, so what comes before it needn't run. */
  get shut(): boolean { return false; }
  /** All of its settings, for the order in which nodes run. */
  readonly params: AudioParam[] = [];
  channelCount: number;
  channelCountMode: ChannelCountMode;
  channelInterpretation: ChannelInterpretation;
  protected readonly own = new Bus();

  constructor(context: OfflineAudioContext, options: NodeOptions = {}, inputs = 1, outputs = 1) {
    this.context = context;
    this.inputs = Array.from({ length: inputs }, () => new Input(this));
    this.outputs = Array.from({ length: outputs }, () => new Output(this));
    this.channelCount = options.channelCount ?? 2;
    this.channelCountMode = options.channelCountMode ?? 'max';
    this.channelInterpretation = options.channelInterpretation ?? 'speakers';
  }

  get numberOfInputs(): number { return this.inputs.length; }
  get numberOfOutputs(): number { return this.outputs.length; }

  protected param(value: number, min = -Infinity, max = Infinity, kRate = false): AudioParam {
    const param = new AudioParam(this.context, value, min, max, kRate);
    this.params.push(param);
    return param;
  }

  connect<T extends AudioNode | AudioParam>(to: T, output = 0, input = 0): T {
    const from = this.outputs[output]!;
    const into = to instanceof AudioNode ? to.inputs[input]! : to as AudioParam;
    if (!from.to.has(into)) {
      from.to.add(into);
      into.from.push(from);
      this.context.changed = true;
    }
    return to;
  }

  disconnect(to?: AudioNode | AudioParam): void {
    for (const from of this.outputs) {
      for (const into of from.to) {
        if (to && into !== to && !(to instanceof AudioNode && to.inputs.includes(into as Input))) continue;
        from.to.delete(into);
        into.from.splice(into.from.indexOf(from), 1);
      }
    }
    this.context.changed = true;
  }

  process(): void {}

  /** For loops, which read this in the next block: by then, sound that was only passed on would have been written over. */
  keep(): void {
    for (const out of this.outputs) {
      const { bus } = out;
      if (bus.silent || bus === this.own) continue;
      out.bus = new Bus().use(bus.count);
      for (let c = 0; c < bus.count; c++) out.bus.ch[c]!.set(bus.ch[c]!);
    }
  }
}

/** Reach `value` at `time`: at once, in a straight line from the event before, or ever closer from then on. */
interface Event { kind: 'set' | 'ramp' | 'target'; value: number; time: number; tau: number; /** The first one at or after `time`. */ frame: number }

/** Closer to its target than this, a value has arrived. */
const ARRIVED = 1e-9;

export class AudioParam {
  readonly from: Output[] = [];
  /** After `tick`, a value for each frame if they differ, or else the first one stands for all. */
  readonly data = new Float32Array(BLOCK);
  /** That first one by itself, as processors get it. */
  readonly one = this.data.subarray(0, 1);
  readonly defaultValue: number;
  readonly minValue: number;
  readonly maxValue: number;
  private readonly context: OfflineAudioContext;
  private readonly kRate: boolean;
  private readonly limited: boolean;
  /** What it is without anything connected. */
  private now: number;
  /** What has begun: a value that stays, unless `tau` is over 0 and it goes on from `start` towards it. */
  private current = { value: 0, start: 0, time: 0, tau: 0 };
  private begun = false;
  /** Still to come, in order. */
  private events: Event[] = [];
  /** Given up at zero, see `settled` of the context. */
  off = false;

  constructor(context: OfflineAudioContext, value: number, min: number, max: number, kRate: boolean) {
    this.context = context;
    this.defaultValue = this.now = this.data[0] = Math.fround(value);
    this.minValue = min;
    this.maxValue = max;
    this.kRate = kRate;
    this.limited = min > -Infinity || max < Infinity;
  }

  /** Zero, with nothing planned that would change it. */
  get zero(): boolean {
    const { begun, current: { value, tau } } = this;
    return !this.from.length && !this.events.length && (begun ? !value && !tau : !this.now);
  }

  get value(): number { return this.now; }
  set value(value: number) {
    if (this.off && value) throw new Error('Something was turned up that had been left out.');
    if (this.begun || this.events.length) this.setValueAtTime(value, this.context.currentTime);
    else this.now = this.data[0] = Math.fround(value);
  }

  setValueAtTime(value: number, time: number): this { return this.plan('set', value, time); }
  linearRampToValueAtTime(value: number, time: number): this {
    if (!this.begun && !this.events.length) this.plan('set', this.now, this.context.currentTime);
    return this.plan('ramp', value, time);
  }
  setTargetAtTime(value: number, time: number, tau: number): this { return this.plan(tau > 0 ? 'target' : 'set', value, time, tau); }
  cancelScheduledValues(time: number): this {
    this.events = this.events.filter((e) => e.time < time);
    return this;
  }

  private plan(kind: Event['kind'], value: number, time: number, tau = 0): this {
    if (this.off && value) throw new Error('Something was turned up that had been left out.');
    const { sampleRate } = this.context;
    let frame = Math.ceil(time * sampleRate);
    // The product may be rounded to the wrong side of a whole frame.
    if ((frame - 1) / sampleRate >= time) frame--;
    else if (frame / sampleRate < time) frame++;
    const { events } = this;
    let at = events.length;
    while (at > 0 && events[at - 1]!.time > time) at--;
    events.splice(at, 0, { kind, value: Math.fround(value), time, tau, frame });
    return this;
  }

  private valueAt(time: number): number {
    const { value, start, time: since, tau } = this.current;
    return tau ? value + (start - value) * Math.exp((since - time) / tau) : value;
  }

  private begin({ kind, value, time, tau }: Event): void {
    const start = this.begun ? this.valueAt(time) : this.now;
    this.current = { value, start, time, tau: kind === 'target' ? tau : 0 };
    this.begun = true;
  }

  /** Work out the coming block. Whether the values differ. */
  tick(): boolean {
    if (!this.begun && !this.events.length && !this.from.length) return false;
    let moving = (this.begun || this.events.length > 0) && this.follow();
    if (!moving) this.data[0] = this.now;
    if (this.from.length) moving = this.modulate(moving);
    if (this.limited) {
      const { data, minValue, maxValue } = this;
      for (let i = moving ? BLOCK - 1 : 0; i >= 0; i--) { const v = data[i]!; data[i] = v < minValue ? minValue : v > maxValue ? maxValue : v; }
    }
    return moving;
  }

  private follow(): boolean {
    const { data, events, context: { frame, sampleRate } } = this;
    const end = frame + (this.kRate ? 1 : BLOCK);
    let moving = false;
    for (let at = frame; at < end;) {
      while (events.length && events[0]!.frame <= at) this.begin(events.shift()!);
      const next = events[0];
      const { current } = this;
      const stop = next && next.frame < end ? next.frame : end;
      if (this.begun && next?.kind === 'ramp') {
        const from = current.tau ? this.valueAt(at / sampleRate) : current.value;
        // Towards a line, a curve stops where it is.
        if (current.tau) this.current = { value: from, start: from, time: at / sampleRate, tau: 0 };
        const since = this.current.time;
        const slope = (next.value - from) / (next.time - since);
        if (slope) moving = true;
        for (let f = at; f < stop; f++) data[f - frame] = from + slope * (f / sampleRate - since);
        this.now = data[stop - 1 - frame]!;
      } else if (current.tau) {
        const { value, start, time, tau } = current;
        let off = (start - value) * Math.exp((time - at / sampleRate) / tau);
        if (Math.abs(off) <= ARRIVED * Math.max(1, Math.abs(value))) {
          current.tau = 0;
          continue;
        }
        const fall = Math.exp(-1 / (tau * sampleRate));
        moving = true;
        for (let f = at; f < stop; f++) { data[f - frame] = value + off; off *= fall; }
        this.now = data[stop - 1 - frame]!;
      } else {
        if (this.begun) this.now = current.value;
        // A block that begins with this and ends with it needs no more than one value.
        if (at > frame || stop < end) {
          data.fill(this.now, at - frame, stop - frame);
          moving = true;
        }
      }
      at = stop;
    }
    if (!this.kRate) return moving;
    if (moving) this.now = data[0]!;
    return false;
  }

  /** Add what is connected. */
  private modulate(moving: boolean): boolean {
    const { data, from } = this;
    for (let n = 0; n < from.length; n++) {
      const { bus } = from[n]!;
      if (bus.silent) continue;
      if (this.kRate) {
        data[0]! += bus.count === 1 ? bus.ch[0]![0]! : 0.5 * (bus.ch[0]![0]! + bus.ch[1]![0]!);
        continue;
      }
      if (!moving) data.fill(data[0]!);
      moving = true;
      const l = bus.ch[0]!;
      if (bus.count === 1) add(data, l);
      else {
        const r = bus.ch[1]!;
        for (let i = 0; i < BLOCK; i++) data[i]! += 0.5 * (l[i]! + r[i]!);
      }
    }
    return moving;
  }
}

export class AudioBuffer {
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  private channels: Float32Array<ArrayBuffer>[] | undefined;

  /** With `channels`, it takes these as they are. */
  constructor({ length, numberOfChannels = 1, sampleRate }: AudioBufferOptions, channels?: Float32Array<ArrayBuffer>[]) {
    this.length = length;
    this.numberOfChannels = numberOfChannels;
    this.sampleRate = sampleRate;
    this.channels = channels;
  }

  get duration(): number { return this.length / this.sampleRate; }
  getChannelData(c: number): Float32Array<ArrayBuffer> {
    this.channels ??= Array.from({ length: this.numberOfChannels }, () => new Float32Array(this.length));
    return this.channels[c]!;
  }
  copyToChannel(from: Float32Array, c: number, at = 0): void {
    this.getChannelData(c).set(from.subarray(0, Math.max(0, this.length - at)), at);
  }
  copyFromChannel(to: Float32Array, c: number, at = 0): void {
    to.set(this.getChannelData(c).subarray(at, at + to.length));
  }
}

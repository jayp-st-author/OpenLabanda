/** The simple nodes. What each does is in the specification; comments here are about how. */
import { AudioNode, type AudioBuffer, BLOCK, Bus, silence, type NodeOptions } from './core.ts';
import type { OfflineAudioContext } from './context.ts';

type Context = OfflineAudioContext;

/** Below this (-400 dB), what rings on has rung out. Going on towards zero would end in numbers that processors are very slow with. */
const RUNG_OUT = 1e-20;

export class GainNode extends AudioNode {
  readonly gain = this.param(1);
  constructor(ctx: Context, options: NodeOptions & { gain?: number } = {}) {
    super(ctx, options);
    if (options.gain !== undefined) this.gain.value = options.gain;
  }

  override get shut(): boolean {
    const { gain, context } = this;
    if (context.settled && context.frame === 0 && gain.zero) gain.off = true;
    return gain.off;
  }

  override process(): void {
    const { gain, outputs } = this;
    if (gain.off) { outputs[0]!.bus = silence(1); return; }
    const x = this.inputs[0]!.pull();
    const moving = gain.tick();
    const level = gain.data[0]!;
    if (x.silent || (!moving && level === 1)) { outputs[0]!.bus = x; return; }
    if (!moving && level === 0) { outputs[0]!.bus = silence(x.count); return; }
    const out = this.own.use(x.count);
    for (let c = 0; c < x.count; c++) {
      const from = x.ch[c]!, to = out.ch[c]!;
      if (moving) { const g = gain.data; for (let i = 0; i < BLOCK; i++) to[i] = from[i]! * g[i]!; }
      else for (let i = 0; i < BLOCK; i++) to[i] = from[i]! * level;
    }
    outputs[0]!.bus = out;
  }
}

export class DelayNode extends AudioNode {
  readonly delayTime;
  private readonly size: number;
  private readonly rings: Float32Array[] = [];
  /** Frames since the last sound came in. */
  private idle = Infinity;
  /** The frame `at` of the context lies at `at & (size - 1)`. */
  constructor(ctx: Context, options: NodeOptions & { delayTime?: number; maxDelayTime?: number } = {}) {
    super(ctx, options);
    const max = options.maxDelayTime ?? 1;
    this.delayTime = this.param(0, 0, max);
    if (options.delayTime) this.delayTime.value = options.delayTime;
    this.size = 2 ** Math.ceil(Math.log2(max * ctx.sampleRate + 2 * BLOCK + 2));
  }

  override process(): void {
    this.write();
    this.read();
  }

  private write(): void {
    let x = this.inputs[0]!.pull();
    const { rings, size } = this;
    // Loops would go on for ever.
    if (!x.silent && !x.ch.some((data, c) => c < x.count && data.some((v) => v > RUNG_OUT || v < -RUNG_OUT))) x = silence(x.count);
    this.idle = x.silent ? this.idle + BLOCK : 0;
    if (this.idle > size) return;
    while (rings.length < x.count) rings.push(rings.length ? rings[0]!.slice() : new Float32Array(size));
    // Blocks never lie across the end.
    const at = this.context.frame & (size - 1);
    for (let c = 0; c < rings.length; c++) rings[c]!.set(x.ch[c] ?? x.ch[0]!, at);
  }

  private read(): void {
    const { rings, size, delayTime, idle, context: { frame, sampleRate } } = this;
    const moving = delayTime.tick();
    const d = delayTime.data;
    const still = d[0]! * sampleRate;
    if (idle > size || (!moving && idle - BLOCK > still + 1)) { this.outputs[0]!.bus = silence(rings.length || 1); return; }
    const mask = size - 1;
    const out = this.own.use(rings.length);
    for (let c = 0; c < rings.length; c++) {
      const ring = rings[c]!, to = out.ch[c]!;
      if (moving) {
        for (let i = 0; i < BLOCK; i++) {
          const at = i - d[i]! * sampleRate, whole = Math.floor(at), f = at - whole, p = frame + whole;
          to[i] = ring[p & mask]! * (1 - f) + ring[(p + 1) & mask]! * f;
        }
      } else {
        const whole = Math.floor(-still), f = -still - whole, p = frame + whole;
        if (f === 0) for (let i = 0; i < BLOCK; i++) to[i] = ring[(p + i) & mask]!;
        else for (let i = 0; i < BLOCK; i++) to[i] = ring[(p + i) & mask]! * (1 - f) + ring[(p + i + 1) & mask]! * f;
      }
    }
    this.outputs[0]!.bus = out;
  }
}

export class BiquadFilterNode extends AudioNode {
  /** Off only where tests compare with their library, which feeds back in 64 bits. */
  static rounds = true;
  type: BiquadFilterType = 'lowpass';
  readonly frequency = this.param(350, 0, this.context.sampleRate / 2);
  readonly detune = this.param(0, -153600, 153600);
  readonly Q = this.param(1);
  readonly gain = this.param(0);
  /** b0, b1, b2, a1, a2 */
  private readonly k = new Float64Array(5);
  /** What they were worked out for. */
  private readonly known = [NaN, NaN, NaN, NaN];
  private knownType = '';
  /** For both channels: the last two samples in and out. */
  private readonly s = new Float64Array(8);
  private count = 1;

  constructor(ctx: Context, options: NodeOptions & { type?: BiquadFilterType; frequency?: number; detune?: number; Q?: number; gain?: number } = {}) {
    super(ctx, options);
    if (options.type) this.type = options.type;
    for (const key of ['frequency', 'detune', 'Q', 'gain'] as const) if (options[key] !== undefined) this[key].value = options[key];
  }

  private tune(frequency: number, detune: number, q: number, gain: number): void {
    const { known, type } = this;
    if (known[0] === frequency && known[1] === detune && known[2] === q && known[3] === gain && this.knownType === type) return;
    known[0] = frequency; known[1] = detune; known[2] = q; known[3] = gain; this.knownType = type;
    coefficients(this.k, type, (2 * (detune ? frequency * 2 ** (detune / 1200) : frequency)) / this.context.sampleRate, q, gain);
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    const { frequency, detune, Q, gain, s, k } = this;
    // All of them, so that none falls behind.
    const f = frequency.tick(), d = detune.tick(), q = Q.tick(), g = gain.tick();
    const moving = f || d || q || g;
    if (x.silent) {
      let ringing = false;
      for (let i = 0; i < 8; i++) if (s[i]! > RUNG_OUT || s[i]! < -RUNG_OUT) ringing = true;
      if (!ringing) { s.fill(0); this.outputs[0]!.bus = x; return; }
    } else {
      if (x.count === 2 && this.count === 1) s.copyWithin(4, 0, 4);
      this.count = Math.min(2, x.count);
    }
    const l = x.ch[0]!, r = this.count === 2 ? x.ch[1] ?? l : l, stereo = this.count === 2;
    if (!moving) {
      this.tune(frequency.data[0]!, detune.data[0]!, Q.data[0]!, gain.data[0]!);
      // A knob in the middle: what goes in comes out.
      if (k[0] === 1 && k[1] === k[3] && k[2] === k[4] && this.settled()) {
        s[0] = s[2] = l[BLOCK - 1]!; s[1] = s[3] = l[BLOCK - 2]!; s[4] = s[6] = r[BLOCK - 1]!; s[5] = s[7] = r[BLOCK - 2]!;
        this.outputs[0]!.bus = x;
        return;
      }
    }
    const out = this.own.use(this.count);
    if (moving) {
      const [fs, ds, qs, gs] = [frequency.data, detune.data, Q.data, gain.data];
      for (let i = 0; i < BLOCK; i++) {
        this.tune(fs[f ? i : 0]!, ds[d ? i : 0]!, qs[q ? i : 0]!, gs[g ? i : 0]!);
        run(k, s, l, r, out.ch[0]!, out.ch[1]!, i, i + 1, stereo);
      }
    } else run(k, s, l, r, out.ch[0]!, out.ch[1]!, 0, BLOCK, stereo);
    this.outputs[0]!.bus = out;
  }

  /** Whether what it remembers of the output is what it remembers of the input. */
  private settled(): boolean {
    const { s } = this;
    return Math.abs(s[0]! - s[2]!) + Math.abs(s[1]! - s[3]!) + Math.abs(s[4]! - s[6]!) + Math.abs(s[5]! - s[7]!) < 1e-9;
  }
}

/**
 * Both channels in one loop, because each sample has to wait for the one before and there is time for another meanwhile.
 * What comes out is rounded before it goes back in, as in Chromium: at 5 Hz that changes the level by 6 %.
 */
function run(
  k: Float64Array, s: Float64Array, l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, from: number, to: number, stereo: boolean,
): void {
  const { fround } = Math, { rounds } = BiquadFilterNode;
  const b0 = k[0]!, b1 = k[1]!, b2 = k[2]!, a1 = k[3]!, a2 = k[4]!;
  let x1 = s[0]!, x2 = s[1]!, y1 = s[2]!, y2 = s[3]!;
  if (stereo) {
    let u1 = s[4]!, u2 = s[5]!, v1 = s[6]!, v2 = s[7]!;
    for (let i = from; i < to; i++) {
      const x = l[i]!, u = r[i]!;
      let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2, v = b0 * u + b1 * u1 + b2 * u2 - a1 * v1 - a2 * v2;
      if (rounds) { y = fround(y); v = fround(v); }
      x2 = x1; x1 = x; y2 = y1; y1 = y; u2 = u1; u1 = u; v2 = v1; v1 = v;
      outL[i] = y; outR[i] = v;
    }
    s[4] = u1; s[5] = u2; s[6] = v1; s[7] = v2;
  } else {
    for (let i = from; i < to; i++) {
      const x = l[i]!;
      let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      if (rounds) y = fround(y);
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      outL[i] = y;
    }
  }
  s[0] = x1; s[1] = x2; s[2] = y1; s[3] = y2;
}

/** `f` is 1 at half the sample rate. At both ends the formulas divide nothing by nothing, so there it is what they come close to. */
export function coefficients(k: Float64Array, type: BiquadFilterType, f: number, q: number, gain: number): void {
  const A = 10 ** (gain / 40);
  if (f <= 0 || f >= 1) {
    const low = f <= 0;
    k.fill(0);
    k[0] = type === 'lowpass' ? +!low : type === 'highpass' ? +low : type === 'bandpass' ? 0
      : (type === 'lowshelf' && !low) || (type === 'highshelf' && low) ? A * A : 1;
    return;
  }
  const w = Math.PI * f, cos = Math.cos(w), sin = Math.sin(w);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'lowpass' || type === 'highpass') {
    const alpha = sin / (2 * 10 ** (q / 20)), side = type === 'lowpass' ? 1 - cos : -1 - cos;
    b0 = b2 = Math.abs(side) / 2; b1 = side;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === 'lowshelf' || type === 'highshelf') {
    const up = type === 'lowshelf' ? 1 : -1, c = up * cos, slope = 2 * (sin / 2) * Math.SQRT2 * Math.sqrt(A);
    b0 = A * (A + 1 - (A - 1) * c + slope); b1 = up * 2 * A * (A - 1 - (A + 1) * c); b2 = A * (A + 1 - (A - 1) * c - slope);
    a0 = A + 1 + (A - 1) * c + slope; a1 = up * -2 * (A - 1 + (A + 1) * c); a2 = A + 1 + (A - 1) * c - slope;
  } else {
    const alpha = sin / (2 * q);
    b1 = a1 = -2 * cos;
    a0 = 1 + alpha; a2 = 1 - alpha;
    if (type === 'bandpass') { b0 = alpha; b1 = 0; b2 = -alpha; }
    else if (type === 'notch') b0 = b2 = 1;
    else if (type === 'allpass') { b0 = 1 - alpha; b2 = 1 + alpha; }
    else { b0 = 1 + alpha * A; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a2 = 1 - alpha / A; }
  }
  k[0] = b0 / a0; k[1] = b1 / a0; k[2] = b2 / a0; k[3] = a1 / a0; k[4] = a2 / a0;
}

export class WaveShaperNode extends AudioNode {
  private points: Float32Array | null = null;
  /** Input up to here either way comes out as nothing. */
  private nothing = 0;
  constructor(ctx: Context, options: NodeOptions = {}) { super(ctx, options); }

  set oversample(times: OverSampleType) { if (times !== 'none') throw new Error('Shapers can\'t oversample here.'); }
  get curve(): Float32Array | null { return this.points; }
  set curve(curve: Float32Array | null) {
    this.points = curve && curve.slice();
    const middle = curve ? (curve.length - 1) / 2 : 0;
    let zeros = 0;
    if (curve && Number.isInteger(middle)) while (zeros <= middle && !curve[middle - zeros] && !curve[middle + zeros]) zeros++;
    // -1 when even silence comes out as something.
    this.nothing = zeros ? (zeros - 1) / middle : -1;
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    const { points, nothing } = this;
    if (!points) { this.outputs[0]!.bus = x; return; }
    let sound = nothing < 0;
    for (let c = 0; c < x.count && !sound && !x.silent; c++) {
      const from = x.ch[c]!;
      for (let i = 0; i < BLOCK; i++) if (from[i]! > nothing || from[i]! < -nothing) { sound = true; break; }
    }
    if (!sound) { this.outputs[0]!.bus = silence(x.count); return; }
    const out = this.own.use(x.count), last = points.length - 1;
    for (let c = 0; c < x.count; c++) {
      const from = x.ch[c]!, to = out.ch[c]!;
      for (let i = 0; i < BLOCK; i++) {
        const v = (last / 2) * (from[i]! + 1);
        if (v <= 0) to[i] = points[0]!;
        else if (v >= last) to[i] = points[last]!;
        else { const n = Math.floor(v), f = v - n; to[i] = (1 - f) * points[n]! + f * points[n + 1]!; }
      }
    }
    this.outputs[0]!.bus = out;
  }
}

export class StereoPannerNode extends AudioNode {
  readonly pan = this.param(0, -1, 1);
  constructor(ctx: Context, options: NodeOptions & { pan?: number } = {}) {
    super(ctx, { channelCountMode: 'clamped-max', ...options });
    if (options.pan !== undefined) this.pan.value = options.pan;
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    const moving = this.pan.tick();
    if (x.silent) { this.outputs[0]!.bus = silence(2); return; }
    const out = this.own.use(2), pan = this.pan.data, mono = x.count === 1;
    const l = x.ch[0]!, r = mono ? l : x.ch[1]!, outL = out.ch[0]!, outR = out.ch[1]!;
    let last = NaN, left = 0, right = 0;
    for (let i = 0; i < BLOCK; i++) {
      const p = pan[moving ? i : 0]!;
      if (p !== last) {
        const angle = ((mono ? (p + 1) / 2 : p <= 0 ? p + 1 : p) * Math.PI) / 2;
        left = Math.cos(angle); right = Math.sin(angle); last = p;
      }
      const a = l[i]!, b = r[i]!;
      if (mono) { outL[i] = a * left; outR[i] = a * right; }
      else if (p <= 0) { outL[i] = a + b * left; outR[i] = b * right; }
      else { outL[i] = a * left; outR[i] = b + a * right; }
    }
    this.outputs[0]!.bus = out;
  }
}

export class ChannelSplitterNode extends AudioNode {
  private readonly buses: Bus[];
  constructor(ctx: Context, { numberOfOutputs = 6 }: { numberOfOutputs?: number } = {}) {
    super(ctx, { channelCount: numberOfOutputs, channelCountMode: 'explicit', channelInterpretation: 'discrete' }, 1, numberOfOutputs);
    this.buses = this.outputs.map(() => new Bus());
  }

  override process(): void {
    const x = this.inputs[0]!.pull();
    for (let c = 0; c < this.buses.length; c++) {
      const bus = this.buses[c]!;
      bus.ch[0] = x.ch[c]!;
      bus.silent = false;
      this.outputs[c]!.bus = x.silent ? silence(1) : bus;
    }
  }
}

export class ChannelMergerNode extends AudioNode {
  constructor(ctx: Context, { numberOfInputs = 6 }: { numberOfInputs?: number } = {}) {
    super(ctx, { channelCount: 1, channelCountMode: 'explicit' }, numberOfInputs);
  }

  override process(): void {
    const { own, inputs } = this;
    own.count = inputs.length;
    own.silent = true;
    for (let c = 0; c < inputs.length; c++) {
      const x = inputs[c]!.pull();
      own.ch[c] = x.ch[0]!;
      if (!x.silent) own.silent = false;
    }
    this.outputs[0]!.bus = own;
  }
}

/** What starts and stops. */
abstract class Source extends AudioNode {
  /** First frame, and the one after the last. */
  protected from = Infinity;
  protected to = Infinity;
  onended: (() => void) | null = null;
  constructor(ctx: Context) { super(ctx, {}, 0); }
  start(when = 0): void { this.from = Math.max(this.context.frame, Math.round(when * this.context.sampleRate)); }
  stop(when = 0): void { this.to = Math.max(this.context.frame, Math.round(when * this.context.sampleRate)); }

  override process(): void {
    const { from, to, context: { frame } } = this;
    const a = Math.max(0, from - frame), b = Math.min(BLOCK, to - frame);
    this.outputs[0]!.bus = b > a && this.fill(a, b) ? this.own : silence(1);
    if (to <= frame + BLOCK && this.onended) {
      const { onended } = this;
      this.onended = null;
      // Others may still need what this block holds.
      this.context.later.push(onended);
    }
  }

  /** Write these frames of the block into `own`; false when they are silent. */
  protected abstract fill(a: number, b: number): boolean;
}

export class ConstantSourceNode extends Source {
  readonly offset = this.param(1);
  constructor(ctx: Context, options: { offset?: number } = {}) {
    super(ctx);
    if (options.offset !== undefined) this.offset.value = options.offset;
  }

  protected fill(a: number, b: number): boolean {
    const moving = this.offset.tick(), { data } = this.offset, out = this.own.use(1).ch[0]!;
    out.fill(0);
    for (let i = a; i < b; i++) out[i] = data[moving ? i : 0]!;
    return true;
  }
}

/** Plays a buffer from its start, on a whole frame and at its own speed: `regions.ts` has done all else. */
export class AudioBufferSourceNode extends Source {
  readonly buffer: AudioBuffer;
  constructor(ctx: Context, { buffer }: { buffer: AudioBuffer }) {
    super(ctx);
    this.buffer = buffer;
  }

  set loop(on: boolean) { if (on) throw new Error('Sounds can\'t loop here.'); }

  override start(when = 0, ...more: unknown[]): void {
    if (more.length) throw new Error('Sounds only play as a whole here.');
    super.start(when);
    this.to = Math.min(this.to, this.from + this.buffer.length);
  }

  protected fill(a: number, b: number): boolean {
    const { buffer, from, own, context: { frame } } = this;
    const at = frame - from;
    let loud = false;
    own.use(buffer.numberOfChannels);
    for (let c = 0; c < own.count; c++) {
      const data = buffer.getChannelData(c), out = own.ch[c]!;
      if (b - a < BLOCK) out.fill(0);
      for (let i = a; i < b; i++) {
        const v = data[at + i]!;
        out[i] = v;
        if (v !== 0) loud = true;
      }
    }
    return loud;
  }
}

/** One harmonic: all that our movements are made of. */
export class PeriodicWave {
  readonly cos: number;
  readonly sin: number;
  constructor(real: Float32Array, imag: Float32Array) {
    if (real.length !== 2) throw new Error('Waves with more than one harmonic are not supported here.');
    this.cos = real[1]!;
    this.sin = imag[1]!;
  }
}

/** A sine, or one that begins elsewhere in its cycle. */
export class OscillatorNode extends Source {
  readonly frequency = this.param(440, -this.context.sampleRate / 2, this.context.sampleRate / 2);
  readonly detune = this.param(0, -153600, 153600);
  private phase = 0;
  private wave = { cos: 0, sin: 1 };
  constructor(ctx: Context, ...more: unknown[]) {
    super(ctx);
    if (more.length) throw new Error('Oscillators take no options here.');
  }

  set type(type: OscillatorType) { if (type !== 'sine') throw new Error(`There is no "${type}" oscillator here.`); }

  setPeriodicWave(wave: PeriodicWave): void { this.wave = wave; }

  protected fill(a: number, b: number): boolean {
    const { frequency, detune, wave, context: { sampleRate } } = this;
    const f = frequency.tick(), d = detune.tick(), out = this.own.use(1).ch[0]!;
    out.fill(0);
    let { phase } = this;
    const speed = (i: number) => (frequency.data[f ? i : 0]! * 2 ** (detune.data[d ? i : 0]! / 1200)) / sampleRate;
    const still = 2 * Math.PI * speed(0);
    if (!f && !d) {
      // Turned on step by step, which is quicker than a sine for each.
      const cos = Math.cos(still), sin = Math.sin(still);
      let x = Math.cos(2 * Math.PI * phase), y = Math.sin(2 * Math.PI * phase);
      for (let i = a; i < b; i++) {
        out[i] = wave.cos * x + wave.sin * y;
        const next = x * cos - y * sin;
        y = y * cos + x * sin;
        x = next;
      }
      phase += speed(0) * (b - a);
    } else {
      for (let i = a; i < b; i++) {
        out[i] = wave.cos * Math.cos(2 * Math.PI * phase) + wave.sin * Math.sin(2 * Math.PI * phase);
        phase += speed(i);
      }
    }
    this.phase = phase - Math.floor(phase);
    return true;
  }
}

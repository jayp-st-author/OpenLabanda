/** Our own processors, the same ones that run in AudioWorklets, called directly. */
import { AudioNode, AudioParam, BLOCK, Bus, silence } from './core.ts';
import type { OfflineAudioContext } from './context.ts';

/** One end of a line whose messages arrive at once. */
class Port {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  other!: Port;
  postMessage(data: unknown): void { this.other.onmessage?.({ data }); }
}

interface Processor {
  port: Port;
  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean;
}
interface ProcessorClass {
  new (options: object): Processor;
  parameterDescriptors?: { name: string; defaultValue?: number; minValue?: number; maxValue?: number; automationRate?: string }[];
}

const classes = new Map<string, ProcessorClass>();
/** Modules that have run, with the sample rate they ran at, which they may have built into their tables. */
const loaded = new Map<string, Map<string, ProcessorClass>>();
/** The line of the processor being made. */
let line: Port;
class AudioWorkletProcessor { readonly port = line; }

export async function addModule(url: string, sampleRate: number): Promise<void> {
  const code = await (await fetch(url)).text();
  const key = `${sampleRate} ${code}`;
  let made = loaded.get(key);
  if (!made) {
    loaded.set(key, made = new Map());
    const register = (name: string, processor: ProcessorClass) => made!.set(name, processor);
    // Not as a module, which Node can't load from there. `currentFrame` is looked up outside each time, because it changes.
    new Function('registerProcessor', 'AudioWorkletProcessor', 'sampleRate', `'use strict';\n${code}`)(register, AudioWorkletProcessor, sampleRate);
  }
  for (const [name, processor] of made) classes.set(name, processor);
}

export interface WorkletOptions {
  numberOfInputs?: number;
  numberOfOutputs?: number;
  outputChannelCount?: number[];
  processorOptions?: object;
  parameterData?: Record<string, number>;
}

/** With one output, as all of ours have. */
export class AudioWorkletNode extends AudioNode {
  readonly parameters = new Map<string, AudioParam>();
  readonly port = new Port();
  private readonly processor: Processor;
  private readonly values: Record<string, Float32Array> = {};
  private readonly names: string[] = [];
  private readonly given: Float32Array[][];
  private readonly out = new Bus();
  private readonly results: Float32Array[][];
  private alive = true;

  constructor(ctx: OfflineAudioContext, name: string, options: WorkletOptions = {}) {
    super(ctx, {}, options.numberOfInputs ?? 1);
    const Processor = classes.get(name);
    if (!Processor) throw new Error(`There is no audio processor called "${name}".`);
    for (const d of Processor.parameterDescriptors ?? []) {
      const param = this.param(options.parameterData?.[d.name] ?? d.defaultValue ?? 0, d.minValue, d.maxValue, d.automationRate === 'k-rate');
      this.parameters.set(d.name, param);
      this.names.push(d.name);
      this.values[d.name] = param.one;
    }
    const inside = new Port();
    inside.other = this.port;
    this.port.other = inside;
    line = inside;
    this.processor = new Processor({ numberOfInputs: 1, numberOfOutputs: 1, ...options });
    this.given = this.inputs.map(() => []);
    const count = options.outputChannelCount?.[0] ?? 1;
    this.out.use(count);
    this.results = [this.out.ch.slice(0, count)];
  }

  override process(): void {
    if (!this.alive) return;
    const { inputs, params, names, values, given, out } = this;
    for (let i = 0; i < inputs.length; i++) {
      const x = inputs[i]!.pull(), channels = given[i]!;
      // Like a browser without active sound: no channels at all.
      channels.length = x.silent ? 0 : x.count;
      for (let c = 0; c < channels.length; c++) channels[c] = x.ch[c]!;
    }
    for (let i = 0; i < params.length; i++) {
      const param = params[i]!, value = param.tick() ? param.data : param.one;
      if (values[names[i]!] !== value) values[names[i]!] = value;
    }
    for (let c = 0; c < out.count; c++) out.ch[c]!.fill(0);
    this.alive = this.processor.process(given, this.results, values);
    let silent = true;
    for (let c = 0; c < out.count && silent; c++) {
      const data = out.ch[c]!;
      for (let i = 0; i < BLOCK; i++) if (data[i] !== 0) { silent = false; break; }
    }
    this.outputs[0]!.bus = silent || !this.alive ? silence(out.count) : out;
  }
}

/** The context that runs the nodes, and everything under the names Web Audio has for it. */
import { AudioBuffer, AudioNode, AudioParam, BLOCK, type Step } from './core.ts';
import { DynamicsCompressorNode } from './compressor.ts';
import { ConvolverNode } from './convolver.ts';
import {
  AudioBufferSourceNode, BiquadFilterNode, ChannelMergerNode, ChannelSplitterNode, ConstantSourceNode, DelayNode, GainNode, OscillatorNode,
  PeriodicWave, StereoPannerNode, WaveShaperNode,
} from './nodes.ts';
import { addModule, AudioWorkletNode } from './processors.ts';

export class OfflineAudioContext {
  readonly length: number;
  readonly sampleRate: number;
  readonly destination: AudioNode;
  readonly audioWorklet = { addModule: (url: string) => addModule(url, this.sampleRate) };
  /** First frame of the block that is being worked out, or comes next. */
  frame = 0;
  /** Set when nodes have been connected or taken apart. */
  changed = true;
  /** Promises that no gain that begins at zero with nothing planned will be turned up later, so what feeds it is left out. */
  settled = false;
  /** What nodes want done once the block is finished. */
  readonly later: (() => void)[] = [];
  private steps: Step[] = [];

  constructor(channels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.destination = new AudioNode(this, { channelCount: channels, channelCountMode: 'explicit' }, 1, 0);
  }

  get currentTime(): number { return this.frame / this.sampleRate; }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer { return new AudioBuffer({ numberOfChannels, length, sampleRate }); }
  createGain(): GainNode { return new GainNode(this); }
  createDelay(maxDelayTime = 1): DelayNode { return new DelayNode(this, { maxDelayTime }); }
  createBiquadFilter(): BiquadFilterNode { return new BiquadFilterNode(this); }
  createWaveShaper(): WaveShaperNode { return new WaveShaperNode(this); }
  createConvolver(): ConvolverNode { return new ConvolverNode(this); }
  createStereoPanner(): StereoPannerNode { return new StereoPannerNode(this); }
  createDynamicsCompressor(): DynamicsCompressorNode { return new DynamicsCompressorNode(this); }
  createOscillator(): OscillatorNode { return new OscillatorNode(this); }
  createPeriodicWave(real: Float32Array, imag: Float32Array): PeriodicWave { return new PeriodicWave(real, imag); }
  createChannelSplitter(numberOfOutputs?: number): ChannelSplitterNode { return new ChannelSplitterNode(this, { numberOfOutputs }); }
  createChannelMerger(numberOfInputs?: number): ChannelMergerNode { return new ChannelMergerNode(this, { numberOfInputs }); }

  /** Work out the next frames, as many as fit into `out`: whole blocks, except at the end. False when all are silent. */
  render(out: Float32Array[]): boolean {
    const { length } = out[0]!;
    let sound = false;
    for (let at = 0; at < length; at += BLOCK) {
      if (this.changed) this.steps = order(this.destination);
      this.changed = false;
      // Processors know this name.
      (globalThis as { currentFrame?: number }).currentFrame = this.frame;
      const { steps } = this;
      for (let i = 0; i < steps.length; i++) steps[i]!.process();
      const bus = this.destination.inputs[0]!.pull();
      if (!bus.silent) {
        sound = true;
        for (let c = 0; c < out.length; c++) out[c]!.set(length - at < BLOCK ? bus.ch[c]!.subarray(0, length - at) : bus.ch[c]!, at);
      }
      this.frame += BLOCK;
      for (const run of this.later.splice(0)) run();
    }
    return sound;
  }

  async startRendering(): Promise<AudioBuffer> {
    const { length, sampleRate, destination: { channelCount } } = this;
    const out = Array.from({ length: channelCount }, () => new Float32Array(length));
    this.render(out);
    return new AudioBuffer({ length, numberOfChannels: channelCount, sampleRate }, out);
  }
}

/**
 * All that `last` can hear, everything after what it needs. Loops are cut at their delays, which read before
 * anything else in the loop and write after it. This is Tarjan's search for strongly connected parts.
 */
function order(last: AudioNode): Step[] {
  const steps: Step[] = [];
  const seen = new Map<AudioNode, { at: number; low: number; open: boolean }>();
  const open: AudioNode[] = [];
  const needs = (n: AudioNode): AudioNode[] => (n.shut ? [] : [...n.inputs, ...n.params]).flatMap(({ from }) => from.map((o) => o.node));

  const loop = (nodes: AudioNode[]): void => {
    const delays = nodes.filter((n) => n.early);
    const left = new Set(nodes.filter((n) => !n.early));
    const run = (n: AudioNode): void => {
      if (!left.delete(n)) return;
      needs(n).forEach(run);
      steps.push(n);
    };
    for (const d of delays) {
      d.looped = true;
      steps.push(d.early!);
    }
    nodes.forEach(run);
    steps.push(...delays);
  };
  const visit = (n: AudioNode): { at: number; low: number; open: boolean } => {
    const me = { at: seen.size, low: seen.size, open: true };
    seen.set(n, me);
    open.push(n);
    const all = needs(n);
    for (const other of all) {
      const it = seen.get(other);
      if (!it) me.low = Math.min(me.low, visit(other).low);
      else if (it.open) me.low = Math.min(me.low, it.at);
    }
    if (me.low === me.at) {
      const nodes = open.splice(open.indexOf(n));
      for (const x of nodes) seen.get(x)!.open = false;
      if (nodes.length > 1 || all.includes(n)) loop(nodes);
      else {
        n.looped = false;
        steps.push(n);
      }
    }
    return me;
  };
  visit(last);
  return steps;
}

/** What code that uses Web Audio expects to find. */
export const names = {
  OfflineAudioContext, AudioBuffer, AudioNode, AudioParam, GainNode, DelayNode, BiquadFilterNode, WaveShaperNode, StereoPannerNode, ConvolverNode,
  DynamicsCompressorNode, ChannelSplitterNode, ChannelMergerNode, ConstantSourceNode, AudioBufferSourceNode, OscillatorNode, PeriodicWave, AudioWorkletNode,
};

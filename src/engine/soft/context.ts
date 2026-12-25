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
  createConstantSource(): ConstantSourceNode { return new ConstantSourceNode(this); }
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
 * All that `last` can hear, everything after what it needs. In a loop someone asks a node that is itself still waiting,
 * and gets its block before this one. That is what Chromium does, so a round takes a block longer than its delays; the
 * specification has no such block. Songs have to sound the same in a file as in the app. Where a loop starts matters,
 * so it may be heard in one place only: test/effects-loops.test.ts.
 */
function order(last: AudioNode): Step[] {
  const steps: Step[] = [];
  /** Whether a node has had its turn, once it has been asked. */
  const done = new Map<AudioNode, boolean>();
  const loops = new Set<AudioNode>();
  const visit = (n: AudioNode): void => {
    done.set(n, false);
    for (const { from } of n.shut ? [] : [...n.inputs, ...n.params]) {
      for (const { node } of from) {
        const state = done.get(node);
        if (state === undefined) visit(node);
        else if (!state) loops.add(node);
      }
    }
    steps.push(n);
    if (loops.has(n)) steps.push({ process: () => n.keep() });
    done.set(n, true);
  };
  visit(last);
  return steps;
}

/** What code that uses Web Audio expects to find. */
export const names = {
  OfflineAudioContext, AudioBuffer, AudioNode, AudioParam, GainNode, DelayNode, BiquadFilterNode, WaveShaperNode, StereoPannerNode, ConvolverNode,
  DynamicsCompressorNode, ChannelSplitterNode, ChannelMergerNode, ConstantSourceNode, AudioBufferSourceNode, OscillatorNode, PeriodicWave, AudioWorkletNode,
};

/** Recording a microphone or instrument, without anything a browser would do to "improve" a call. */
import type { Level } from './graph.ts';
import { defineWorklet, prepareWorklets } from './worklet.ts';

// Sends what comes in as numbered blocks, so nothing is lost, compressed or shifted.
defineWorklet('capture', `
registerProcessor('capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.fill = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'start') { this.on = true; return; }
      this.flush();
      this.on = false;
      this.port.postMessage('done');
    };
  }
  flush() {
    if (this.fill) this.port.postMessage({ frame: this.frame, data: this.block.map((c) => c.slice(0, this.fill)) });
    this.fill = 0;
  }
  process([input]) {
    if (!this.on) return true;
    const channels = Math.max(1, input.length);
    if (this.fill && this.block.length !== channels) this.flush();
    if (!this.fill) {
      this.frame = currentFrame;
      this.block = Array.from({ length: channels }, () => new Float32Array(4096));
    }
    const size = input[0] ? input[0].length : 128;
    input.forEach((data, c) => this.block[c].set(data, this.fill));
    this.fill += size;
    if (this.fill + size > 4096) this.flush();
    return true;
  }
});`);

/** Sound as it came in: one array per channel, from this frame of the context's clock on. */
export interface Block { frame: number; data: Float32Array<ArrayBuffer>[] }

/** Some of the channels of a recording, counted from 0. One that isn't there is the first one instead: silence helps nobody. */
export const pickBlock = ({ frame, data }: Block, channels: readonly number[]): Block => ({ frame, data: channels.map((c) => data[c] ?? data[0]!) });
export function pickAudio(audio: AudioBuffer, channels: readonly number[]): AudioBuffer {
  if (channels.length === audio.numberOfChannels && channels.every((c, i) => c === i)) return audio;
  const out = new AudioBuffer({ length: audio.length, numberOfChannels: channels.length, sampleRate: audio.sampleRate });
  channels.forEach((c, i) => out.copyToChannel(audio.getChannelData(c < audio.numberOfChannels ? c : 0), i));
  return out;
}

/** Seconds of sound handed out at a time for safe keeping, which is about what a crash can cost. */
const PIECE = 2;
/** Seconds that a recording goes on after its end has come in, so that its clip can fade into the next one. */
const TAIL = 0.01;

/** Put blocks together. They carry their position, so a gap stays a gap and never shifts what follows. */
export function joinBlocks(ctx: BaseAudioContext, blocks: readonly Block[]): { audio: AudioBuffer; startedAt: number } | null {
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!first || !last) return null;
  const channels = Math.max(...blocks.map((b) => b.data.length));
  const audio = ctx.createBuffer(channels, last.frame + last.data[0]!.length - first.frame, ctx.sampleRate);
  for (const b of blocks) for (let c = 0; c < channels; c++) audio.copyToChannel(b.data[c] ?? b.data[0]!, c, b.frame - first.frame);
  return { audio, startedAt: first.frame / ctx.sampleRate };
}

export interface Take {
  audio: AudioBuffer;
  /**
   * Context time of the first sample. `player.timeAt(startedAt)` is where the clip goes on the timeline.
   */
  startedAt: number;
  /**
   * How late the performance is, in seconds: the musician played to sound that took a while to reach
   * the ears, and it took a while to come back in. Use it as the `offset` of the new clip.
   */
  latency: number;
}

export interface InputDevice { id: string; name: string; /** How many inputs it has, when the browser says so. */ channels?: number }

export interface RecorderOptions {
  deviceId?: string;
  /** What to record, counted from 0: one channel for a microphone or guitar, two for a stereo source. */
  channels?: readonly number[];
}

function explain(error: unknown): Error {
  switch ((error as Error | undefined)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new Error('The browser isn\'t allowed to use the microphone. Allow it with the icon next to the address, then try again.');
    case 'NotFoundError':
      return new Error('No microphone was found. Plug one in and try again.');
    case 'OverconstrainedError':
      return new Error('The chosen input isn\'t connected any more. Plug it in or choose another one.');
    case 'NotReadableError':
    case 'AbortError':
      return new Error('The microphone is being used by another app, or has stopped responding. Close other audio apps and try again.');
    default:
      return new Error('The microphone could not be started. Unplug it, plug it back in and try again.', { cause: error });
  }
}

function mediaDevices(): MediaDevices {
  const devices = globalThis.navigator?.mediaDevices;
  if (!devices?.getUserMedia) throw new Error('This browser can\'t record here. Open the studio over https in a current browser.');
  return devices;
}

export class Recorder {
  /** Seconds to add to the measured latency, for equipment that doesn't report its own. */
  calibration = 0;
  /** What a recording holds when `start` isn't told, counted from 0. */
  channels: readonly number[] = [0];
  /** Called when the input disappears, for example because it was unplugged. */
  onLost: (() => void) | null = null;

  private readonly ctx: AudioContext;
  /**
   * Seconds that the context works out at once, when that is a lot. What comes in waits until so much is there, and no
   * browser counts that: `outputLatency` is only the way out, and the input's `latency` ends before it.
   */
  private readonly buffer: number;
  private stream: MediaStream | null = null;
  private source: AudioNode | null = null;
  private capture: AudioWorkletNode | null = null;
  /** Everything that came in, one output for each channel. */
  private split: ChannelSplitterNode | null = null;
  private meters: AnalyserNode[] = [];
  private readonly levels = new Float32Array(2048);
  private blocks: Block[] | null = null;
  /** What `stop` has not turned into a take yet. */
  private ended: { blocks: Block[]; latency: number } | null = null;
  private receive = (_: Block) => {};
  /** Hands out what has come in since the last time. */
  private keepRest = () => {};
  /** Counts `open` and `close`, so an input that is allowed too late can tell it is no longer wanted. */
  private request = 0;

  /** Use the player's context, so recordings and playback share a clock. */
  constructor(ctx: AudioContext, buffer = 0) {
    this.ctx = ctx;
    this.buffer = buffer;
  }

  /** Inputs to choose from. Browsers only tell their names once the microphone has been allowed. */
  async devices(): Promise<InputDevice[]> {
    const inputs = (await mediaDevices().enumerateDevices()).filter((d) => d.kind === 'audioinput');
    return inputs.map((d, i) => ({
      id: d.deviceId, name: d.label || `Input ${i + 1}`, channels: (d as Partial<InputDeviceInfo>).getCapabilities?.().channelCount?.max,
    }));
  }

  get isOpen(): boolean { return this.stream !== null; }
  get input(): AudioNode | null { return this.source; }
  /** How many channels can be told apart right now. */
  get width(): number { return this.meters.length; }
  get recording(): boolean { return this.blocks !== null; }
  /** A recording has ended and waits to be finished with `stop` or given up with `discard`. */
  get unfinished(): boolean { return this.ended !== null; }

  /**
   * Ask for the input and start measuring its level. When it is closed or another one is asked for in the
   * meantime, this lets go of the input again and leaves `isOpen` to the later call.
   */
  async open({ deviceId, channels = [0] }: RecorderOptions = {}): Promise<void> {
    if (this.recording) throw new Error('Stop recording before changing the input.');
    this.close();
    const { request } = this;
    const devices = mediaDevices();
    // Asked for one channel, a browser mixes both sides of an interface together. With two, they can be told apart.
    const needed = Math.max(2, ...channels.map((c) => c + 1));
    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: needed },
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
      });
    } catch (e) {
      if (request !== this.request) return;
      throw explain(e);
    }
    const { ctx } = this;
    const release = () => { for (const track of stream.getTracks()) track.stop(); };
    try {
      await prepareWorklets(ctx);
    } catch (e) {
      release();
      throw e;
    }
    if (request !== this.request) return release();
    const given = stream.getAudioTracks()[0]?.getSettings?.().channelCount;
    if (given !== undefined && given > 1 && given < Math.max(...channels) + 1) {
      release();
      throw new Error(`This input has only ${given} channels. Choose another channel for the track.`);
    }
    this.stream = stream;
    this.channels = channels;
    this.source = ctx.createMediaStreamSource(stream);
    // A microphone with one channel counts as both sides; several channels stay what they are.
    const all = new GainNode(ctx, {
      channelCount: Math.max(needed, given ?? 0), channelCountMode: 'explicit', channelInterpretation: given && given > 1 ? 'discrete' : 'speakers',
    });
    const apart = { channelCount: all.channelCount, channelCountMode: 'explicit', channelInterpretation: 'discrete' } as const;
    // Connected to the output only to keep it running; it plays nothing.
    this.capture = new AudioWorkletNode(ctx, 'capture', apart);
    this.split = new ChannelSplitterNode(ctx, { numberOfOutputs: all.channelCount });
    this.source.connect(all).connect(this.capture).connect(ctx.destination);
    all.connect(this.split);
    this.meters = Array.from({ length: all.channelCount }, (_, c) => {
      const meter = new AnalyserNode(ctx, { fftSize: this.levels.length });
      this.split!.connect(meter, c);
      return meter;
    });
    for (const track of stream.getAudioTracks()) track.onended = () => this.onLost?.();
  }

  /** The sound of some channels as it comes in, to listen to: one is heard in the middle. Null while closed. */
  tap(channels: readonly number[] = this.channels): AudioNode | null {
    const { split, ctx } = this;
    if (!split) return null;
    const from = (c: number) => (c < split.numberOfOutputs ? c : 0);
    if (channels.length === 1) {
      const one = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit' });
      split.connect(one, from(channels[0]!));
      return one;
    }
    const join = new ChannelMergerNode(ctx, { numberOfInputs: channels.length });
    channels.forEach((c, i) => split.connect(join, from(c), i));
    return join;
  }

  /** The loudest of some channels. */
  level(channels: readonly number[] = this.channels): Level {
    const { levels: data, meters } = this;
    const out = { peak: 0, rms: 0 };
    for (const c of meters.length ? channels : []) {
      (meters[c] ?? meters[0]!).getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) {
        out.peak = Math.max(out.peak, Math.abs(v));
        sum += v * v;
      }
      out.rms = Math.max(out.rms, Math.sqrt(sum / data.length));
    }
    return out;
  }

  /** Seconds from the mixer to the ears, and from the input back to here, as far as the equipment says. */
  get reported(): number {
    const settings = this.stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined;
    return (this.ctx.outputLatency || this.ctx.baseLatency || 0) + (settings?.latency ?? 0) + this.buffer;
  }
  /** The same with the correction, which is how much earlier recordings are moved. */
  get latency(): number { return Math.max(0, this.reported + this.calibration); }

  /**
   * `keep` gets the sound every two seconds and what is left at the end, for a copy that outlives a crash.
   * It is not waited for. The recording holds these channels, in this order.
   */
  start(keep?: (blocks: Block[]) => void, channels: readonly number[] = this.channels): void {
    if (this.unfinished) throw new Error('The last recording is still waiting. Finish it or discard it, then record again.');
    if (!this.capture) throw new Error('Choose an input before recording.');
    // Whoever asks second would otherwise walk off with the sound of the first.
    if (this.recording) throw new Error('This input is recording already. Stop that first, then record again.');
    const blocks: Block[] = this.blocks = [];
    let kept = 0;
    this.keepRest = () => {
      if (blocks.length > kept) keep?.(blocks.slice(kept));
      kept = blocks.length;
    };
    this.receive = (block) => { blocks.push(pickBlock(block, channels)); };
    this.capture.port.onmessage = ({ data }) => {
      this.receive(data);
      if (data.frame - blocks[kept]!.frame >= PIECE * this.ctx.sampleRate) this.keepRest();
    };
    this.capture.port.postMessage('start');
  }

  /**
   * Finish the recording, once what is being played at this moment has come in. If that fails for lack of memory
   * the sound is kept (`unfinished`), and calling it again tries again.
   */
  async stop(): Promise<Take> {
    const { capture, ctx, blocks: recorded } = this;
    if (capture && recorded) {
      const { latency } = this;
      this.ended = { blocks: recorded, latency };
      const until = ctx.currentTime + latency + TAIL;
      // A busy computer's sound clock falls behind the other one. Once it stands still for longer than one buffer, nothing more will come.
      for (let was = -1; ctx.currentTime < until && ctx.currentTime > was;) {
        was = ctx.currentTime;
        await new Promise((r) => setTimeout(r, Math.max(50, this.buffer * 1500, Math.ceil((until - was) * 1000))));
      }
      await new Promise<void>((resolve) => {
        capture.port.onmessage = ({ data }) => { if (data === 'done') resolve(); else this.receive(data); };
        capture.port.postMessage('stop');
        // An input that has vanished may never answer; what arrived is still worth keeping.
        setTimeout(resolve, 1000);
      });
      // Unless the input was closed meanwhile.
      if (this.blocks === recorded) this.blocks = null;
      if (this.ended?.blocks === recorded) this.keepRest();
    }
    if (!this.ended) throw new Error('Nothing is being recorded.');
    const { blocks, latency } = this.ended;
    let sound: ReturnType<typeof joinBlocks>;
    try {
      sound = joinBlocks(ctx, blocks);
    } catch (cause) {
      throw new Error('There isn\'t enough memory to finish this recording. It is still here: close other tabs and apps, then stop it again.', { cause });
    }
    this.ended = null;
    if (!sound) throw new Error('No sound arrived from the input. Check that it is connected and try again.');
    return { ...sound, latency };
  }

  /** Give up the recording that waits to be finished, and free its memory. */
  discard(): void { this.ended = null; }

  /** Let go of the input, so the browser stops showing it as in use. What it was recording waits for `stop` or `discard`. */
  close(): void {
    this.request++;
    if (this.blocks && !this.ended) {
      this.ended = { blocks: this.blocks, latency: this.latency };
      this.keepRest();
      // It would go on without an input, and put its silence into the next recording.
      this.capture!.port.onmessage = null;
      this.capture!.port.postMessage('stop');
    }
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    for (const node of [this.source, this.split, this.capture]) node?.disconnect();
    this.stream = this.source = this.split = this.capture = null;
    this.meters = [];
    this.blocks = null;
  }
}

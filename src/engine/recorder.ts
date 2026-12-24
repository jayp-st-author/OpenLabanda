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

interface Block { frame: number; data: Float32Array<ArrayBuffer>[] }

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

export interface InputDevice { id: string; name: string }

export interface RecorderOptions {
  deviceId?: string;
  /** 1 for a microphone or guitar, 2 for a stereo source. */
  channels?: 1 | 2;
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
  /** Called when the input disappears, for example because it was unplugged. */
  onLost: (() => void) | null = null;

  private readonly ctx: AudioContext;
  private stream: MediaStream | null = null;
  private source: AudioNode | null = null;
  private capture: AudioWorkletNode | null = null;
  private meter: AnalyserNode | null = null;
  private monitor: GainNode | null = null;
  private listening = false;
  private blocks: Block[] | null = null;
  /** What `stop` could not turn into a take yet. */
  private unfinished: { blocks: Block[]; latency: number } | null = null;
  /** Counts `open` and `close`, so an input that is allowed too late can tell it is no longer wanted. */
  private request = 0;

  /** Use the player's context, so recordings and playback share a clock. */
  constructor(ctx: AudioContext) {
    this.ctx = ctx;
  }

  /** Inputs to choose from. Browsers only tell their names once the microphone has been allowed. */
  async devices(): Promise<InputDevice[]> {
    const inputs = (await mediaDevices().enumerateDevices()).filter((d) => d.kind === 'audioinput');
    return inputs.map((d, i) => ({ id: d.deviceId, name: d.label || `Input ${i + 1}` }));
  }

  get isOpen(): boolean { return this.stream !== null; }
  get recording(): boolean { return this.blocks !== null; }

  /**
   * Ask for the input and start measuring its level. When it is closed or another one is asked for in the
   * meantime, this lets go of the input again and leaves `isOpen` to the later call.
   */
  async open({ deviceId, channels = 1 }: RecorderOptions = {}): Promise<void> {
    if (this.recording) throw new Error('Stop recording before changing the input.');
    this.close();
    const { request } = this;
    const devices = mediaDevices();
    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: channels },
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
    this.stream = stream;
    this.source = ctx.createMediaStreamSource(stream);
    this.meter = new AnalyserNode(ctx, { fftSize: 2048 });
    this.monitor = new GainNode(ctx, { gain: this.listening ? 1 : 0 });
    // Connected to the output only to keep it running; it plays nothing.
    this.capture = new AudioWorkletNode(ctx, 'capture', { channelCount: channels, channelCountMode: 'explicit' });
    this.source.connect(this.meter);
    this.source.connect(this.capture).connect(ctx.destination);
    this.source.connect(this.monitor).connect(ctx.destination);
    for (const track of stream.getAudioTracks()) track.onended = () => this.onLost?.();
  }

  /** Hear the input through the speakers. Use headphones, or it feeds back. */
  get monitoring(): boolean { return this.listening; }
  set monitoring(on: boolean) {
    this.listening = on;
    this.monitor?.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.01);
  }

  level(): Level {
    if (!this.meter) return { peak: 0, rms: 0 };
    const data = new Float32Array(this.meter.fftSize);
    this.meter.getFloatTimeDomainData(data);
    const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    return { peak, rms: Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length) };
  }

  /** Seconds from the mixer to the ears, and from the input back to here. */
  get latency(): number {
    const settings = this.stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined;
    return Math.max(0, (this.ctx.outputLatency || this.ctx.baseLatency || 0) + (settings?.latency ?? 0) + this.calibration);
  }

  start(): void {
    if (!this.capture) throw new Error('Choose an input before recording.');
    if (this.recording) return;
    const blocks: Block[] = this.blocks = [];
    this.unfinished = null;
    this.capture.port.onmessage = ({ data }) => { blocks.push(data); };
    this.capture.port.postMessage('start');
  }

  /** Finish the recording. If that fails for lack of memory the sound is kept, and calling it again tries again. */
  async stop(): Promise<Take> {
    const { capture, ctx, blocks: recorded } = this;
    if (capture && recorded) {
      this.unfinished = { blocks: recorded, latency: this.latency };
      await new Promise<void>((resolve) => {
        capture.port.onmessage = ({ data }) => { if (data === 'done') resolve(); else recorded.push(data); };
        capture.port.postMessage('stop');
        // An input that has vanished may never answer; what arrived is still worth keeping.
        setTimeout(resolve, 1000);
      });
      // Unless the input was closed meanwhile.
      if (this.blocks === recorded) this.blocks = null;
    }
    if (!this.unfinished) throw new Error('Nothing is being recorded.');
    const { blocks, latency } = this.unfinished;
    const first = blocks[0];
    const last = blocks.at(-1);
    if (!first || !last) {
      this.unfinished = null;
      throw new Error('No sound arrived from the input. Check that it is connected and try again.');
    }
    const channels = Math.max(...blocks.map((b) => b.data.length));
    let audio: AudioBuffer;
    try {
      audio = ctx.createBuffer(channels, last.frame + last.data[0]!.length - first.frame, ctx.sampleRate);
    } catch (cause) {
      throw new Error('There isn\'t enough memory to finish this recording. It is still here: close other tabs and apps, then stop it again.', { cause });
    }
    // Blocks carry their position, so a gap would stay a gap and never shift what follows.
    for (const b of blocks) for (let c = 0; c < channels; c++) audio.copyToChannel(b.data[c] ?? b.data[0]!, c, b.frame - first.frame);
    this.unfinished = null;
    return { audio, startedAt: first.frame / ctx.sampleRate, latency };
  }

  /** Let go of the input, so the browser stops showing it as in use. */
  close(): void {
    this.request++;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    for (const node of [this.source, this.meter, this.monitor, this.capture]) node?.disconnect();
    this.stream = this.source = this.meter = this.monitor = this.capture = null;
    this.blocks = null;
  }
}

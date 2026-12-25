/** Hearing yourself while you record, as the microphone hears you or through the effects of the track. */
import type { Id, Project } from '../model/types.ts';
import { effectById } from '../effects/registry.ts';
import { Graph, type GraphDeps } from './graph.ts';
import { defineWorklet } from './worklet.ts';

/** Seconds it takes to come up, so that a speaker near the microphone doesn't start with a bang. */
const RAMP = 0.2;
/** A feedback howl holds a level that singing and playing only touch. Input and output: loudness for 0.2 s. */
const HOWL = { input: 0.5, output: 0.7 };

// Stands between the monitored sound and the speakers. The second input is the microphone itself: howling
// shows there first when effects hold the output down.
defineWorklet('monitor-guard', `
registerProcessor('monitor-guard', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { ramp, limits } }) {
    super();
    this.up = 1 / (ramp * sampleRate);
    this.down = 1 / (0.005 * sampleRate);
    this.limits = limits;
    this.gain = 0;
    this.off = false;
    this.sums = [0, 0];
    this.count = 0;
    this.loud = 0;
    this.port.onmessage = () => { this.off = true; };
  }
  process(inputs, [output]) {
    const frames = output[0].length;
    for (let n = 0; n < 2; n++) {
      let most = 0;
      for (const data of inputs[n]) {
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        most = Math.max(most, sum);
      }
      this.sums[n] += most;
    }
    this.count += frames;
    if (this.count >= 0.05 * sampleRate) {
      const over = this.sums.some((sum, n) => !(Math.sqrt(sum / this.count) <= this.limits[n]));
      this.loud = over ? this.loud + 1 : 0;
      this.sums = [0, 0];
      this.count = 0;
      if (this.loud === 4 && !this.off) { this.off = true; this.port.postMessage('howl'); }
    }
    const sound = inputs[0];
    for (let i = 0; i < frames; i++) {
      this.gain = this.off ? Math.max(0, this.gain - this.down) : Math.min(1, this.gain + this.up);
      for (let c = 0; c < output.length; c++) output[c][i] = this.gain && sound.length ? sound[c < sound.length ? c : 0][i] * this.gain : 0;
    }
    return !this.off || this.gain > 0;
  }
});`);

/** The song with nothing in it but the sound of one track: no clips, sends or mastering, and never muted. */
function voiceOf(p: Project, id: Id): Project {
  return {
    ...p, exactMix: null, mastering: null, buses: [], groups: [],
    tracks: p.tracks.filter((t) => t.id === id).map((t) => ({
      ...t, kind: 'audio', regions: [], instrument: null, sends: [], automation: {}, playback: 'editable', exact: null, muted: false, solo: false,
    })),
  };
}

export class Monitor {
  /** Called when the sound ran away and was cut off. It stays silent; close it. */
  onHowl: (() => void) | null = null;
  private readonly guard: AudioWorkletNode;
  private readonly from: AudioNode;
  private readonly trackId: Id;
  /** A mixer with only this track, so the clips on it and the delay of other tracks stay out of it. */
  private readonly graph: Graph | null = null;
  private into: AudioNode | null = null;

  /** `from` is the input; with a `project` it goes through that track's tuning, effects, volume and pan. */
  constructor(ctx: AudioContext, from: AudioNode, trackId: Id, project: Project | null, deps?: GraphDeps) {
    this.from = from;
    this.trackId = trackId;
    this.guard = new AudioWorkletNode(ctx, 'monitor-guard', {
      numberOfInputs: 2, outputChannelCount: [2], processorOptions: { ramp: RAMP, limits: [HOWL.output, HOWL.input] },
    });
    this.guard.port.onmessage = () => this.onHowl?.();
    from.connect(this.guard, 0, 1);
    this.guard.connect(ctx.destination);
    if (project) {
      this.graph = new Graph(ctx, voiceOf(project, trackId), new Map(), { onlyTracks: [trackId], includeMaster: false, ...(deps && { deps }) });
      this.graph.master.disconnect();
      this.graph.master.connect(this.guard, 0, 0);
      this.plug();
    } else from.connect(this.guard, 0, 0);
  }

  /** The track gets new nodes when its effects change, and then the input has to follow. */
  private plug(): void {
    const next = this.graph!.strips.get(this.trackId)?.input ?? null;
    if (next === this.into) return;
    if (this.into) this.from.disconnect(this.into);
    this.into = next;
    if (next) this.from.connect(next);
  }

  /** Follow what is changed on the track. */
  update(project: Project): void {
    if (!this.graph) return;
    this.graph.update(voiceOf(project, this.trackId));
    this.plug();
  }

  /** Seconds that the effects hold the sound back. The mixer counts in whole blocks, which only clips wait for. */
  get latency(): number { return this.graph?.strips.get(this.trackId)?.latency ?? 0; }

  /** The effects behind that, the slowest first. */
  get causes(): { name: string; seconds: number }[] {
    const strip = this.graph?.strips.get(this.trackId);
    if (!strip) return [];
    return [
      { name: 'Vocal tuning', seconds: strip.autoPitch?.latency ?? 0 },
      ...strip.track.effects.map((e) => ({ name: effectById(e.type)?.name ?? e.type, seconds: strip.effect(e.id)?.latency ?? 0 })),
    ].filter((c) => c.seconds > 0).sort((a, b) => b.seconds - a.seconds);
  }

  close(): void {
    this.onHowl = null;
    this.guard.port.postMessage('off');
    // After it has faded out.
    setTimeout(() => {
      this.from.disconnect();
      this.guard.disconnect();
      this.graph?.dispose();
    }, 50);
  }
}

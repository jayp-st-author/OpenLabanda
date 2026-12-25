/** Small stand-ins and songs for the engine tests. */
import type { GraphDeps } from '../src/engine/graph.ts';
import { clipOf } from '../src/engine/regions.ts';
import type { Span } from '../src/engine/stretch.ts';
import type { InstrumentDef } from '../src/instruments/types.ts';
import type { AudioRegion, Effect, MidiRegion, Note, Project, Track } from '../src/model/types.ts';
import { newAudioRegion, newMidiRegion, newProject, newTrack } from '../src/model/ops.ts';

export const SR = 44100;

export function noise(frames: number, seed = 1): Float32Array<ArrayBuffer> {
  let s = seed * 0x9e3779b9;
  return new Float32Array(frames).map(() => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1;
  });
}

export function audio(...channels: Float32Array<ArrayBuffer>[]): AudioBuffer {
  const b = new AudioBuffer({ length: channels[0]!.length, numberOfChannels: channels.length, sampleRate: SR });
  channels.forEach((c, i) => b.copyToChannel(c, i));
  return b;
}

export interface Played { pitch: number; velocity: number; at: number; duration: number | null }

/** `gain` multiplies by its `gain`; `late` delays by `frames` and says so. */
export function standIns(): GraphDeps & { played: Played[]; sets: [string, unknown, number | undefined][]; syncs: [effects: string, at: number, songTime: number][]; cancels: [effects: string, at: number][]; stops: number } {
  const played: Played[] = [];
  const sets: [string, unknown, number | undefined][] = [];
  const syncs: [string, number, number][] = [];
  const cancels: [string, number][] = [];
  let context: BaseAudioContext | undefined;
  const instrument = {
    id: 'dc', name: 'DC', category: 'synth', params: [],
    create(ctx) {
      // A render may start over; only the last attempt counts.
      if (ctx !== context) played.length = 0;
      context = ctx;
      const output = ctx.createGain();
      return {
        output,
        play(pitch, velocity, at, duration) {
          played.push({ pitch, velocity, at, duration });
          const s = ctx.createConstantSource();
          s.offset.value = velocity;
          s.connect(output);
          s.start(at);
          if (duration !== null) s.stop(at + duration);
          return (t) => s.stop(t);
        },
        set(key, value) { sets.push([key, value, undefined]); },
        sync() {},
        stopAll() { all.stops++; },
        dispose() { output.disconnect(); },
      };
    },
  } satisfies InstrumentDef;
  const all = {
    played, sets, syncs, cancels, stops: 0,
    buildChain(ctx: BaseAudioContext, effects: Effect[], fxMix: number) {
      const [input, output, wet, dry] = [ctx.createGain(), ctx.createGain(), ctx.createGain(), ctx.createGain()];
      const nodes = new Map(effects.map((e) => {
        const latency = e.type === 'late' ? Number(e.params.frames) / SR : 0;
        // Where its input falls silent, the audio library of the tests would make one channel of what is still in the line.
        const node = latency ? new DelayNode(ctx, { maxDelayTime: 1, channelCount: 2, channelCountMode: 'explicit' }) : ctx.createGain();
        if (node instanceof DelayNode) node.delayTime.value = latency;
        else node.gain.value = Number(e.params.gain ?? 1);
        const set = (key: string, value: unknown, at?: number) => {
          sets.push([key, value, at]);
          if (node instanceof GainNode) node.gain.setValueAtTime(Number(value), at ?? ctx.currentTime);
        };
        return [e.id, { input: node, output: node, latency, set, dispose() {} }] as const;
      }));
      const latency = [...nodes.values()].reduce((n, x) => n + x.latency, 0);
      let last: AudioNode = input;
      for (const n of nodes.values()) last = last.connect(n.input);
      last.connect(wet).connect(output);
      input.connect(dry).connect(output);
      const setMix = (v: number, at = 0) => { wet.gain.setValueAtTime(v, at); dry.gain.setValueAtTime(1 - v, at); };
      setMix(fxMix);
      const sync = (at: number, songTime: number) => { syncs.push([effects.map((e) => e.id).join(), at, songTime]); };
      const cancel = (at: number) => {
        cancels.push([effects.map((e) => e.id).join(), at]);
        for (const n of nodes.values()) if (n.input instanceof GainNode) n.input.gain.cancelScheduledValues(at);
      };
      return { input, output, setMix, sync, cancel, latency, node: (id: string) => nodes.get(id), dispose() {} };
    },
    createAutoPitch(ctx: BaseAudioContext) {
      const node = ctx.createGain();
      return { input: node, output: node, latency: 0, set() {}, update() {}, dispose() {} };
    },
    instrumentById: () => instrument,
    fallbackInstrument: () => instrument,
    // Tells stretched audio from the original without the real thing.
    stretched: async (source: AudioBuffer, { rate }: Span) => clipOf(audio(new Float32Array(Math.round(source.length / rate)).fill(rate))),
  };
  return all;
}

export const audioTrack = (id: string, regions: Partial<AudioRegion>[] = [], extra: Partial<Track> = {}): Track => ({
  ...newTrack('audio', id), id, regions: regions.map((r) => ({ ...newAudioRegion('a', 0, 1, id), ...r })), ...extra,
});

export const midiTrack = (id: string, notes: Note[], region: Partial<MidiRegion> = {}, extra: Partial<Track> = {}): Track => ({
  ...newTrack('instrument', id), id, regions: [{ ...newMidiRegion(0, 4, notes), ...region }], ...extra,
});

export const song = (...tracks: Track[]): Project => ({ ...newProject('Test'), id: 'song', tracks });

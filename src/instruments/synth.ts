/** The main-thread half of the synth worklet: turns `play` calls into sample-accurate param events. */
import type { ParamValue, SamplerPad } from '../model/types.ts';
import type { ParamDef } from '../effects/types.ts';
import type { InstrumentNode } from './types.ts';
import { LANES } from './synth-worklet.ts';

/** A lane needs a moment of zero between notes, or the release would hide the next start. */
const GAP = 0.0005;

/** Audio as the worklet keeps it. */
export interface Clip {
  rate: number;
  channels: Float32Array[];
}
export const clipOf = (buffer: AudioBuffer): Clip => ({
  rate: buffer.sampleRate,
  channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c).slice()),
});

export interface SynthOptions {
  /** Fixed settings of the sound; macros of the same name override them. */
  preset: object;
  defs: ParamDef[];
  /** How many of `defs` are the preset's own knobs; the rest change nothing until they are turned. All, when left out. */
  own?: number;
  params: Record<string, ParamValue>;
  pads?: SamplerPad[];
  audio?: Record<string, Clip>;
  /** Pitch to play instead of this whole one, or null for silence. Runs just before each note. */
  map?(pitch: number, node: AudioWorkletNode): number | null;
  /** Notes that ignore how long the key is held. */
  oneShot?(pitch: number): boolean;
}

const number = (def: ParamDef, value: ParamValue | undefined): number => {
  if (def.type === 'number') {
    const n = typeof value === 'number' && Number.isFinite(value) ? value : def.default;
    return Math.min(def.max, Math.max(def.min, n));
  }
  if (def.type === 'switch') {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number' && Number.isFinite(value)) return value >= 0.5 ? 1 : 0;
    return def.default ? 1 : 0;
  }
  return Math.max(0, def.options.findIndex((o) => o.value === (value ?? def.default)));
};

export function createSynth(ctx: BaseAudioContext, options: SynthOptions): InstrumentNode {
  const { preset, defs, own, params, pads, audio, map, oneShot } = options;
  const node = new AudioWorkletNode(ctx, 'openlabanda-synth', {
    numberOfInputs: 0,
    outputChannelCount: [2],
    processorOptions: { preset, keys: defs.map((d) => d.key), own, pads, audio },
    parameterData: Object.fromEntries(defs.map((d, i) => [`m${i}`, number(d, params[d.key])])),
  });
  const param = (name: string) => node.parameters.get(name)!;
  const lanes = Array.from({ length: LANES }, (_, i) => ({ param: param(`l${i}`), count: 0, notes: [] as { from: number; to: number }[] }));
  let kills = 0;
  // On the nearest frame, a hair early: rounding would make a note a frame late or not depending on where playing started.
  // The same goes for those halfway between two, like every other sixteenth at 120.
  const onFrame = (time: number) => Math.max(0, Math.round(time * ctx.sampleRate - 0.01) - 0.25) / ctx.sampleRate;

  return {
    output: node,
    play(pitch, velocity, at, duration) {
      const key = Math.round(pitch), target = map ? map(key, node) : key;
      if (target === null || !(target >= 0 && target <= 127 && velocity > 0) || !Number.isFinite(at) || Number.isNaN(duration)) return () => {};
      const from = Math.max(onFrame(at), ctx.currentTime);
      const single = oneShot?.(target) ?? false;
      const note = { from, to: single ? from + 0.005 : duration === null ? Infinity : Math.max(onFrame(at + duration), from + 0.003) };
      for (const l of lanes) if (l.notes[0] && l.notes[0].to < ctx.currentTime) l.notes = l.notes.filter((n) => n.to >= ctx.currentTime);
      const before = (a: typeof note, b: typeof note) => a.to + GAP <= b.from;
      let lane = lanes.find((l) => l.notes.every((n) => before(n, note) || before(note, n)));
      if (!lane) {
        // ponytail: past 24 held keys a lane is cut, along with notes queued later on it: one whose
        // note is just ending if there is any, else the longest-held.
        const start = (l: (typeof lanes)[number]) => l.notes.find((n) => n.to >= from + GAP && !before(note, n))?.from ?? -1;
        lane = lanes.reduce((a, b) => (start(b) < start(a) ? b : a));
        lane.param.cancelScheduledValues(from);
        lane.notes = lane.notes.filter((n) => before(n, note));
      }
      const { param: gate } = lane;
      lane.notes.push(note);
      lane.count = (lane.count + 1) & 15;
      gate.setValueAtTime(1 + Math.round(Math.min(1, velocity) * 4095) + target * 4096 + lane.count * 524288, from);
      if (note.to < Infinity) gate.setValueAtTime(0, note.to);
      return (time) => {
        if (single || !lane.notes.includes(note)) return;
        const end = Math.max(time || 0, ctx.currentTime, from + 0.003);
        if (end >= note.to) return;
        gate.setValueAtTime(0, end);
        // A scheduled note keeps its lane until its own end, which is still in the timeline.
        if (note.to === Infinity) note.to = end;
      };
    },
    set(key, value) {
      // `bend` (semitones) works on every instrument, for pitch wheels; it is not a stored param.
      const i = defs.findIndex((d) => d.key === key);
      if (i >= 0) param(`m${i}`).setValueAtTime(number(defs[i]!, value), ctx.currentTime);
      else if (key === 'bend' && Number.isFinite(Number(value))) param('bend').setValueAtTime(Number(value), ctx.currentTime);
    },
    sync(at, songTime) {
      // A little early: it is read once a block, and a note may begin in the middle of one.
      const ahead = songTime - at, song = Math.fround(ahead), from = Math.max(at - 0.01, ctx.currentTime);
      param('song').setValueAtTime(song, from);
      // What a parameter's 24 bits leave out: after minutes in an open player that is more than a frame.
      param('fine').setValueAtTime(ahead - song, from);
    },
    cut(at) {
      const end = Math.max(onFrame(at), ctx.currentTime);
      for (const lane of lanes) {
        if (!lane.notes.some((n) => n.to >= end)) continue;
        lane.param.cancelScheduledValues(end);
        lane.notes = lane.notes.filter((n) => n.from < end);
        const held = lane.notes.find((n) => n.to >= end);
        if (!held) continue;
        held.to = Math.max(end, held.from + 0.003);
        lane.param.setValueAtTime(0, held.to);
      }
    },
    stopAll() {
      const now = ctx.currentTime;
      for (const lane of lanes) {
        if (!lane.notes.length) continue;
        lane.param.cancelScheduledValues(0);
        lane.param.setValueAtTime(0, now);
        lane.notes = [];
      }
      param('kill').setValueAtTime(++kills, now);
    },
    dispose() {
      node.port.postMessage({ dispose: true });
      node.disconnect();
    },
  };
}

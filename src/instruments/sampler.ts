/** Plays the user's own sounds: one per pad, or one across the whole keyboard. */
import type { SamplerPad } from '../model/types.ts';
import type { ParamDef } from '../effects/types.ts';
import type { InstrumentDef } from './types.ts';
import { createSynth, type Clip } from './synth.ts';
import { knobs } from './presets.ts';

const defs: ParamDef[] = [
  { type: 'choice', key: 'mode', label: 'Play', options: [{ value: 'pads', label: 'Pads' }, { value: 'keys', label: 'One pad across the keys' }], default: 'pads' },
  { type: 'number', key: 'pad', label: 'Pad for the keys (its note is the root)', min: 0, max: 127, default: 0, unit: '' },
  { type: 'number', key: 'tune', label: 'Tune', min: -24, max: 24, default: 0, unit: 'st' },
  { type: 'number', key: 'tone', label: 'Tone', min: 200, max: 20000, default: 20000, unit: 'Hz', curve: 'log' },
  { ...knobs.attack!, default: 0.001 },
  { ...knobs.release!, default: 0.05 },
];

// Hits start on their first sample unless the attack is turned up.
const preset = { kind: 'sample', gain: 1, mode: 0, pad: 0, tune: 0, tone: 20000, attack: 0.001, release: 0.05 };

export const sampler: InstrumentDef = {
  id: 'sampler',
  name: 'Sampler',
  category: 'sampler',
  params: defs,
  create(ctx, params, { pads, getAudio }) {
    const sent = new Set<string>();
    /** Audio the worklet doesn't have yet. */
    const load = (wanted: SamplerPad[]): Record<string, Clip> => {
      const clips: Record<string, Clip> = {};
      for (const { assetId } of wanted) {
        const buffer = sent.has(assetId) ? undefined : getAudio(assetId);
        if (!buffer) continue;
        sent.add(assetId);
        clips[assetId] = {
          rate: buffer.sampleRate,
          channels: Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c).slice()),
        };
      }
      return clips;
    };
    let keys = params.mode === 'keys';
    const synth = createSynth(ctx, {
      preset,
      defs,
      params,
      pads,
      audio: load(pads),
      map(pitch, node) {
        if (!keys && !pads.some((p) => p.pitch === pitch)) return null;
        if (sent.size < pads.length) {
          const audio = load(pads);
          if (Object.keys(audio).length) node.port.postMessage({ audio });
        }
        return pitch;
      },
      oneShot: (pitch) => !keys && (pads.find((p) => p.pitch === pitch)?.oneShot ?? false),
    });
    return {
      ...synth,
      set(key, value) {
        if (key === 'mode') keys = value === 'keys';
        synth.set(key, value);
      },
    };
  },
};

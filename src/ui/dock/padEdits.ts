/** Sampler pads as data: sixteen notes from C2 up, each holding one stretch of one sound. */
import type { Asset, Id, Project, SamplerPad } from '../../model/types.ts';
import { clamp, editTrack } from '../../model/ops.ts';

export const FIRST_PAD = 36;
export const PADS = Array.from({ length: 16 }, (_, i) => FIRST_PAD + i);

export const newPad = (pitch: number, assetId: string, name: string): SamplerPad => (
  { pitch, name, assetId, gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true }
);

export const setPad = (pads: readonly SamplerPad[], pad: SamplerPad): SamplerPad[] => (
  [...pads.filter((p) => p.pitch !== pad.pitch), pad].sort((a, b) => a.pitch - b.pitch)
);
export const clearPad = (pads: readonly SamplerPad[], pitch: number): SamplerPad[] => pads.filter((p) => p.pitch !== pitch);

/** Change settings of one pad. One that is set to undefined goes away, so that the pad equals one that never had it. */
export const changePad = (pads: readonly SamplerPad[], pitch: number, to: { [K in keyof SamplerPad]?: SamplerPad[K] | undefined }): SamplerPad[] => (
  pads.map((p) => (p.pitch === pitch ? Object.fromEntries(Object.entries({ ...p, ...to }).filter(([, v]) => v !== undefined)) as unknown as SamplerPad : p))
);

/** The first pad without a sound, or undefined when all sixteen have one. */
export const freePad = (pads: readonly SamplerPad[]): number | undefined => PADS.find((pitch) => !pads.some((p) => p.pitch === pitch));

/** Put a sound on a pad of a sampler. A pad that had another one keeps its settings, but for the part. */
export const fillPad = (p: Project, trackId: Id, pitch: number, asset: Asset): Project => (
  editTrack({ ...p, assets: { ...p.assets, [asset.id]: asset } }, trackId, (t) => {
    if (!t.instrument) return t;
    const pads = t.instrument.pads ?? [];
    const old = pads.find((x) => x.pitch === pitch);
    const pad = old ? { ...old, assetId: asset.id, name: asset.name, offset: 0, length: 0 } : newPad(pitch, asset.id, asset.name);
    return { ...t, instrument: { ...t.instrument, pads: setPad(pads, pad) } };
  })
);

/** Where the pad's part of the sound starts and ends, in seconds. */
export const padPart = (pad: SamplerPad, duration: number): [number, number] => (
  [pad.offset, pad.length > 0 ? Math.min(duration, pad.offset + pad.length) : duration]
);

/** Move an edge of the part. Reaching the end of the sound means "to the end". */
export function setPadEdge(pad: SamplerPad, edge: 'start' | 'end', to: number, duration: number): SamplerPad {
  const [start, end] = padPart(pad, duration);
  const from = edge === 'start' ? clamp(to, 0, end - 0.005) : start;
  const until = edge === 'end' ? clamp(to, start + 0.005, duration) : end;
  return { ...pad, offset: from, length: until >= duration - 1e-4 ? 0 : until - from };
}

/**
 * Spread one pad's part over pads, a slice each, from the first pad up. `cuts` are seconds into the sound,
 * the first being where the part starts. Pads beyond the last slice keep what they had, except the source.
 */
export function slicePads(pads: readonly SamplerPad[], source: SamplerPad, cuts: readonly number[], duration: number): SamplerPad[] {
  const [, end] = padPart(source, duration);
  const slices = cuts.slice(0, PADS.length).map((from, i): SamplerPad => {
    const next = cuts[i + 1] ?? end;
    return { ...source, pitch: PADS[i]!, name: `${source.name} ${i + 1}`, offset: from, length: next >= duration - 1e-4 ? 0 : next - from };
  });
  return slices.reduce(setPad, clearPad(pads, source.pitch));
}

/** Which takes are unfolded under their track, which one is heard by itself, and what the buttons there do. */
import { create } from 'zustand';
import type { AudioRegion, Id, Project, Track } from '../model/types.ts';
import { newAudioRegion, newId, newTrack } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { renderProject } from '../engine/offline.ts';
import { edit, song } from './actions.ts';
import { audio, instead, syncPlayer, toast, useTransportState } from './session.ts';
import { storeSound } from './sounds.ts';
import { chooseTake, type Comp, type CompKey, compOf, deleteTake, findComp, flattenComp, onlyTake, type Take } from './takes.ts';

interface TakesView {
  /** One comp for each track that has its takes open. */
  open: Readonly<Record<Id, CompKey>>;
  /** Heard in place of what was put together, until it is switched off. Never exported. */
  only: { key: CompKey; assetId: Id } | null;
}
const closed: TakesView = { open: {}, only: null };
export const useTakes = create<TakesView>(() => closed);

const keyOf = ({ trackId, family, zero }: Comp): CompKey => ({ trackId, family, zero });
export function openComp(p: Project, trackId: Id, open = useTakes.getState().open): Comp | null {
  const key = open[trackId];
  return key ? findComp(p, key) : null;
}
/** How many takes each track shows under it. */
export const laneCounts = (p: Project, open = useTakes.getState().open): Record<Id, number> => (
  Object.fromEntries(Object.keys(open).map((id) => [id, openComp(p, id, open)?.takes.length ?? 0]))
);

export function closeTakes(trackId: Id): void {
  const { open: { [trackId]: _, ...open }, only } = useTakes.getState();
  useTakes.setState({ open });
  if (only?.key.trackId === trackId) hearOnly(null);
}
/** Unfold the takes of a clip, or fold them when they are open. False when it has none that can be put together. */
export function toggleTakes(trackId: Id, regionId: Id): boolean {
  const comp = compOf(song(), trackId, regionId);
  if (!comp) return false;
  if (openComp(song(), trackId)?.clips.some((r) => r.id === regionId)) closeTakes(trackId);
  else {
    closeTakes(trackId);
    useTakes.setState((s) => ({ open: { ...s.open, [trackId]: keyOf(comp) } }));
  }
  return true;
}

/** Hear one take by itself in the song, or with null what was put together. */
function hearOnly(only: TakesView['only']): void {
  if (only === useTakes.getState().only) return;
  useTakes.setState({ only });
  void syncPlayer();
}
export function toggleOnly(comp: Comp, take: Take): void {
  hearOnly(useTakes.getState().only?.assetId === take.assetId ? null : { key: keyOf(comp), assetId: take.assetId });
}
instead.play = (p) => {
  const { only } = useTakes.getState();
  const comp = only && findComp(p, only.key);
  return comp?.takes.some((t) => t.assetId === only!.assetId) ? onlyTake(p, comp, only!.assetId) : p;
};
useStudio.subscribe((s, old) => { if (s.project.id !== old.project.id) useTakes.setState(closed); });
// What was put together is what the new take goes over.
useTransportState.subscribe((s, old) => { if (s.recording && !old.recording) hearOnly(null); });

/** Change a comp in one step, wherever it is by now. */
const change = (label: string, key: CompKey, to: (p: Project, comp: Comp) => Project): void => edit(label, (p) => {
  const comp = findComp(p, key);
  return comp ? to(p, comp) : p;
});
export const pickTake = (comp: Comp, { assetId, number }: Take): void => change(`Choose take ${number}`, comp, (p, c) => chooseTake(p, c, assetId));

export function removeTake(comp: Comp, { assetId, number }: Take): void {
  change(`Delete take ${number}`, comp, (p, c) => deleteTake(p, c, assetId));
  if (song().assets[assetId]) toast({ text: `Take ${number} stays, because another clip plays it.` });
}

/** Make one clip of what is heard and let go of the takes. */
export async function flatten(comp: Comp): Promise<void> {
  const before = song();
  const [clip] = comp.clips;
  if (!clip) return;
  if (comp.clips.length === 1) {
    change('Flatten takes', comp, (p, c) => flattenComp(p, c, c.clips[0]!));
    return;
  }
  const { start, end } = comp;
  await Promise.all([...new Set(comp.clips.map((r) => r.assetId))].map((id) => audio.load(id)));
  const bare: Track = { ...newTrack('audio', clip.name), id: comp.trackId, regions: comp.clips };
  const sound = await renderProject({ ...before, tracks: [bare], groups: [], buses: [], exactMix: null, mastering: null, masterVolume: 1 }, audio, { start, end, tail: 0, includeMaster: false });
  // `takeAt`, so that recording over it makes a new take of it.
  const asset = { ...await storeSound(newId(), clip.name, sound), takeAt: 0 };
  if (song() !== before) { toast({ text: 'The song changed while the takes were being joined. Flatten them again.' }); return; }
  const region: AudioRegion = newAudioRegion(asset.id, start, end - start, clip.name);
  change('Flatten takes', comp, (p, c) => flattenComp(p, c, region, asset));
  useStudio.getState().selectRegions([region.id], comp.trackId);
}

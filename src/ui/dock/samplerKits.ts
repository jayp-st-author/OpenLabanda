/** Whole kits for the sampler: the user's own, kept in this browser for all songs, and starter kits made on the spot. */
import { create } from 'zustand';
import type { Asset, Id, InstrumentRef, SamplerPad } from '../../model/types.ts';
import { editTrack, findTrack, newId } from '../../model/ops.ts';
import { defaultInstrumentParams } from '../../instruments/registry.ts';
import { sampler } from '../../instruments/sampler.ts';
import type { MyKit } from '../../storage/db.ts';
import { edit, song } from '../actions.ts';
import { db, toast, useView } from '../session.ts';
import { keepFile, soundFile, storeSound } from '../sounds.ts';
import { dropUnused } from '../takes.ts';
import { inBackground } from '../toast.ts';
import { PADS } from './padEdits.ts';
import { renderPad, type StarterKit } from './starterKits.ts';
import { freeName } from './userPresets.ts';

export const useMyKits = create<{ kits: MyKit[] }>(() => ({ kits: [] }));
export const readKits = async (): Promise<void> => { useMyKits.setState({ kits: await db.kits() }); };

/** Keep all pads of a sampler with their sounds. Resolves with the name it got: a second kit of a name gets a number. */
export async function saveKit(trackId: Id, wanted: string): Promise<string> {
  const { assets, tracks } = song();
  const { pads = [], params = {} } = tracks.find((t) => t.id === trackId)?.instrument ?? {};
  const sounds = await Promise.all([...new Set(pads.map((p) => p.assetId))].map(async (id) => {
    const [file, asset] = [await soundFile(id), assets[id]];
    if (!file || !asset) throw new Error(`The sound of ${pads.find((p) => p.assetId === id)!.name} is missing, so the kit was not saved. Load that sound again or clear the pad.`);
    // Only what the sound itself needs: what else is noted belongs to clips of this song.
    const { name, kind, ext, duration } = asset;
    return { file, asset: { id, name, kind, ext, ...(duration !== undefined && { duration }) } };
  }));
  const name = freeName(wanted.slice(0, 80), await db.kits());
  await db.saveKit({ id: newId(), name, params, pads, sounds });
  await readKits();
  return name;
}
export async function renameKit(kit: MyKit, wanted: string): Promise<void> {
  await db.renameKit(kit.id, freeName(wanted.slice(0, 80), (await db.kits()).filter((k) => k.id !== kit.id)));
  await readKits();
}
export async function deleteKit(kit: MyKit): Promise<void> {
  await db.deleteKit(kit.id);
  await readKits();
}

/** Give a track the sampler with these pads, in one step. Sounds that only its old pads played leave the song; undo brings them back. */
function putKit(trackId: Id, name: string, params: InstrumentRef['params'], pads: SamplerPad[], assets: Asset[]): void {
  edit(`Load kit ${name}`, (p) => {
    const old = findTrack(p, trackId)?.instrument?.pads ?? [];
    const next = editTrack({ ...p, assets: { ...p.assets, ...Object.fromEntries(assets.map((a) => [a.id, a])) } }, trackId, (t) => ({ ...t, instrument: { id: sampler.id, params, pads } }));
    return dropUnused(next, old.map((x) => x.assetId));
  });
  useView.setState({ sampler: { trackId, pitch: pads[0]?.pitch ?? PADS[0]! } });
}

export function loadMyKit(trackId: Id, { name, params, pads, sounds }: MyKit): void {
  for (const { asset, file } of sounds) if (!song().assets[asset.id]) keepFile(asset.id, file);
  putKit(trackId, name, params, pads, sounds.map((s) => s.asset));
}

/** Play every sound of a starter kit once on our own instruments and put what comes out on the pads. */
export async function loadStarterKit(trackId: Id, kit: StarterKit): Promise<void> {
  const { id } = song();
  const made = await inBackground(`Making ${kit.name}`, async (signal, tell) => {
    let done = 0;
    return Promise.all(kit.pads.map(async (spec) => {
      const sound = await renderPad(spec);
      signal.throwIfAborted();
      tell(++done / kit.pads.length);
      return { spec, sound };
    }));
  });
  if (!made) return;
  if (song().id !== id || !findTrack(song(), trackId)) { toast({ text: `The track is no longer there, so ${kit.name} was not loaded.` }); return; }
  const filled = await Promise.all(made.map(async ({ spec, sound }) => ({ spec, asset: await storeSound(newId(), spec.name, sound) })));
  putKit(trackId, kit.name, defaultInstrumentParams(sampler), filled.map(({ spec, asset }) => ({
    name: spec.name, gain: 1, pan: 0, tune: 0, offset: 0, length: 0, chokeGroup: 0, oneShot: true, ...spec.pad, pitch: spec.pitch, assetId: asset.id,
  })), filled.map((f) => f.asset));
}

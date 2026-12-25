/** The menu behind a drum's name: another sound for that drum alone. */
import type { Asset, Id, SamplerPad, Track } from '../../model/types.ts';
import { editTrack, findTrack } from '../../model/ops.ts';
import { drumSound, SOUND, soundsFor } from '../../instruments/kits.ts';
import type { MenuItem } from '../controls.tsx';
import { chooseFiles } from '../files.ts';
import { syncPlayer, toastError } from '../session.ts';
import { readSound } from '../sounds.ts';
import { clearPad, newPad } from './padEdits.ts';
import { type PadInfo, edit, hear, instrumentOf } from './shared.tsx';

/** Where a drum's sound comes from when it isn't the kit's own, else ''. Null when the track has no kit, so its drums can't change. */
export function changedSound(track: Track, pitch: number): string | null {
  if (instrumentOf(track).category !== 'drums') return null;
  const file = track.instrument?.pads?.find((p) => p.pitch === pitch);
  const sound = drumSound(track.instrument?.params[SOUND + pitch]);
  return file?.name ?? (sound ? `${sound.kit.name}${sound.pitch === pitch ? '' : `: ${sound.name}`}` : '');
}

/** A sound of a kit, one from a file, or null for the kit's own. */
export function setSound(trackId: Id, pad: PadInfo, name: string, to: string | SamplerPad | null, asset?: Asset): void {
  edit(`${pad.name}: ${name}`, (p) => {
    if (!findTrack(p, trackId)) return p;
    const next = editTrack(p, trackId, (t) => {
      const { pads, ...ref } = t.instrument ?? { id: instrumentOf(t).id, params: {} };
      const { [SOUND + pad.pitch]: _, ...params } = ref.params;
      if (typeof to === 'string') params[SOUND + pad.pitch] = to;
      const files = [...clearPad(pads ?? [], pad.pitch), ...(to && typeof to === 'object' ? [to] : [])];
      return { ...t, instrument: { ...ref, params, ...(files.length > 0 && { pads: files }) } };
    });
    return asset ? { ...next, assets: { ...next.assets, [asset.id]: asset } } : next;
  });
  void syncPlayer();
  // The sound travels to the audio thread by another way than the note, which must not get there first.
  setTimeout(() => hear(trackId, pad.pitch), 60);
}

async function load(trackId: Id, pad: PadInfo): Promise<void> {
  const [file] = await chooseFiles('audio/*', false);
  if (!file) return;
  try {
    const asset = await readSound(file);
    setSound(trackId, pad, asset.name, newPad(pad.pitch, asset.id, asset.name), asset);
  } catch (e) { toastError(e); }
}

export function soundMenu(track: Track, pad: PadInfo): MenuItem[] {
  const now = track.instrument?.pads?.some((p) => p.pitch === pad.pitch) ? null : track.instrument?.params[SOUND + pad.pitch];
  return [
    { heading: 'Sound' },
    { label: 'Load a sound from this computer', icon: 'folder', run: () => void load(track.id, pad) },
    { label: 'Back to the kit\'s own', icon: 'undo', disabled: !changedSound(track, pad.pitch), run: () => setSound(track.id, pad, 'the kit\'s own', null) },
    ...soundsFor(instrumentOf(track).id, pad.pitch).flatMap(({ drum, sounds }): MenuItem[] => [
      'line', { heading: drum },
      ...sounds.map(({ value, label }) => ({ label, checked: value === now, run: () => setSound(track.id, pad, label, value) })),
    ]),
  ];
}

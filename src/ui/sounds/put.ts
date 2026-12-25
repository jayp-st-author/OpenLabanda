/** Putting a sound into the song: on the timeline, on a pad of the sampler, or in place of a drum. Each is one undo step. */
import type { Asset, Id, Project, Region, Track } from '../../model/types.ts';
import { addRegion, barLength, editTrack, findTrack, newId, newMidiRegion, regionEnd, setTempo } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { defaultInstrumentParams, instrumentById } from '../../instruments/registry.ts';
import { LOOP_VOLUME, loopLength, loopNotes, recordingClip, settingFor, singleNote } from '../../sounds/fit.ts';
import type { Recording, Single, Sound } from '../../sounds/types.ts';
import { createTrack, currentTrack, edit, inOneStep, song } from '../actions.ts';
import { setSound } from '../dock/drumSounds.ts';
import { fillPad, newPad } from '../dock/padEdits.ts';
import { instrumentOf, padsOf } from '../dock/shared.tsx';
import { renderPad } from '../dock/starterKits.ts';
import type { DropPlace } from '../files.ts';
import { useInput } from '../inputs.ts';
import { syncPlayer, transport, useTransportState, useView } from '../session.ts';
import { keepFile, storeSound } from '../sounds.ts';
import { stopListening } from './listen.ts';
import { usedSound } from './state.ts';

export function clipFrom(sound: Sound, start: number, p: Project): Region {
  if (sound.type === 'audio') return recordingClip(sound, start, p.bpm, p.key);
  if (sound.type === 'loop') return newMidiRegion(start, loopLength(sound, p.bpm), loopNotes(sound, p.key, p.bpm), sound.name);
  const note = singleNote(sound, p.key, p.bpm);
  return newMidiRegion(start, instrumentById(sound.on)!.pads ? note.duration : barLength(p), [note], sound.name);
}

const assetFor = ({ id, name, ext, seconds }: Recording): Asset => ({ id, name, kind: 'audio', ext, duration: seconds });
/** The file goes to the song, which from then on doesn't need the one in the panel. Null when another song is open by then. */
async function bring(sound: Recording): Promise<Asset | null> {
  const was = song().id;
  const file = await sound.file();
  if (song().id !== was) return null;
  if (!song().assets[sound.id]) keepFile(sound.id, file);
  return assetFor(sound);
}
const withAsset = (p: Project, asset: Asset | null): Project => (asset ? { ...p, assets: { ...p.assets, [asset.id]: asset } } : p);

const plays = (t: Track, sound: Sound): boolean => (sound.type === 'audio' ? t.kind === 'audio' : t.kind !== 'audio' && instrumentOf(t).id === sound.on);
/** Nothing on it that another instrument would change or lose. */
const isEmpty = (t: Track): boolean => !t.regions.length && !t.exact && !t.sparePatterns?.length && !t.instrument?.pads?.length;
/** Something is being recorded onto it: another instrument would replace the one that is played. */
const isTaken = (t: Track): boolean => {
  const { recording, padTake } = useTransportState.getState();
  return (recording && useInput.getState().armed.includes(t.id)) || (!!padTake && t.instrument?.id === 'sampler');
};
const hasRoom = (t: Track, clip: Region): boolean => !t.regions.some((r) => r.start < regionEnd(clip) - 1e-6 && regionEnd(r) > clip.start + 1e-6);

/** Where it was dropped, or in the bar of the playhead, on the chosen track if it fits there. Returns the clip, or null when another song is open by then. */
export async function addSound(sound: Sound, place?: DropPlace): Promise<Region | null> {
  stopListening();
  // Before the file is read: the playhead may move on.
  const at = place?.time ?? Math.floor(transport.position() / barLength(song()) + 1e-6) * barLength(song());
  const asset = sound.type === 'audio' ? await bring(sound) : null;
  if (sound.type === 'audio' && !asset) return null;
  const p = song(), label = `Add ${sound.name}`;
  // A tempo change would move the song under what is being recorded.
  const { bpm, key } = useTransportState.getState().recording ? p : settingFor(sound, p);
  // Everything stays in its bar.
  const k = p.bpm / bpm, playhead = transport.position() * k;
  const tuned = (x: Project): Project => (k === 1 && key === x.key ? x : { ...setTempo(x, bpm, useView.getState().stretchWithTempo), key });
  const clip = clipFrom(sound, at * k, { ...p, bpm, key });
  const def = sound.type === 'audio' ? null : instrumentById(sound.on)!;
  const kind = !def ? 'audio' : def.pads ? 'drums' : 'instrument';
  const instrument = def && { id: def.id, params: defaultInstrumentParams(def) };
  const track = place ? findTrack(p, place.trackId ?? '') : currentTrack();
  let to: Id;
  if (track && ((plays(track, sound) && (place || hasRoom(track, clip))) || (track.kind === kind && isEmpty(track) && !isTaken(track)))) {
    to = track.id;
    edit(label, (x) => addRegion(plays(track, sound) ? withAsset(tuned(x), asset) : editTrack(tuned(x), to, (t) => ({ ...t, instrument })), to, clip));
  } else {
    to = '';
    inOneStep(() => {
      edit(label, (x) => withAsset(tuned(x), asset));
      to = createTrack(kind, def?.name ?? sound.name, { regions: [clip], instrument, ...(sound.type === 'loop' && { volume: LOOP_VOLUME }) }, label);
    });
  }
  if (k !== 1) transport.seek(playhead);
  useStudio.getState().selectRegions([clip.id], to);
  usedSound(sound.id);
  return clip;
}

/** Pads hold sound, so a note of an instrument is played into one, in the key of the song. Null when another song is open by then. */
async function asFile(sound: Single | Recording): Promise<Asset | null> {
  if (sound.type === 'audio') return bring(sound);
  const { pitch } = singleNote(sound, song().key, song().bpm);
  const was = song().id;
  const made = await renderPad({ on: sound.on, keys: [pitch], hold: instrumentById(sound.on)!.pads ? 0.3 : 1 });
  return song().id === was ? storeSound(newId(), sound.name, made) : null;
}

export async function soundToPad(sound: Single | Recording, trackId: Id, pitch: number): Promise<void> {
  stopListening();
  const asset = await asFile(sound);
  if (!asset) return;
  edit(`Pad: ${sound.name}`, (p) => fillPad(p, trackId, pitch, asset));
  usedSound(sound.id);
  void syncPlayer();
}

/** In place of one drum of a kit. The drum of another kit stays a setting and needs no file. */
export async function soundToDrum(sound: Single | Recording, trackId: Id, pitch: number): Promise<void> {
  const track = findTrack(song(), trackId);
  const pad = track && padsOf(track).find((p) => p.pitch === pitch);
  if (!track || !pad) return;
  if (instrumentOf(track).category !== 'drums') return soundToPad(sound, trackId, pitch);
  stopListening();
  if (sound.type === 'single' && instrumentById(sound.on)?.pads) setSound(trackId, pad, sound.name, `${sound.on}/${sound.pitch}`);
  else {
    const asset = await asFile(sound);
    if (!asset) return;
    setSound(trackId, pad, sound.name, newPad(pitch, asset.id, asset.name), asset);
  }
  usedSound(sound.id);
}

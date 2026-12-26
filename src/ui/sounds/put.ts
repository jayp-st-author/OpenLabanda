/** Putting a sound into the song: on the timeline, on a pad of the sampler, or in place of a drum. Each is one undo step. */
import type { Asset, Id, Project, Region, Track, TrackKind } from '../../model/types.ts';
import { addRegion, barLength, editTrack, findTrack, newId, newMidiRegion, newProject, newTrack, regionEnd, setTempo } from '../../model/ops.ts';
import { useStudio } from '../../model/store.ts';
import { renderProject } from '../../engine/offline.ts';
import { defaultInstrumentParams, instrumentById } from '../../instruments/registry.ts';
import { keyBrought, LOOP_VOLUME, loopLength, loopNotes, recordingClip, settingFor, singleNote, wholeBeats } from '../../sounds/fit.ts';
import type { Loop, Recording, Single, Sound } from '../../sounds/types.ts';
import { createTrack, currentTrack, edit, inOneStep, song } from '../actions.ts';
import { setSound } from '../dock/drumSounds.ts';
import { fillPad, newPad } from '../dock/padEdits.ts';
import { instrumentOf, padsOf } from '../dock/shared.tsx';
import { renderPad } from '../dock/starterKits.ts';
import type { DropPlace } from '../files.ts';
import { useInput } from '../inputs.ts';
import { audio, syncPlayer, transport, useTransportState, useView } from '../session.ts';
import { keepFile, storeSound } from '../sounds.ts';
import { showClip } from '../timeline/Timeline.tsx';
import { stopListening } from './listen.ts';
import { usedSound } from './state.ts';

export function clipFrom(sound: Sound, start: number, p: Project): Region {
  if (sound.type === 'audio') return recordingClip(sound, start, p.bpm, p.key);
  if (sound.type === 'loop') return newMidiRegion(start, loopLength(sound, p.bpm), loopNotes(sound, p.key, p.bpm), sound.name);
  const note = singleNote(sound, p.key, p.bpm);
  return newMidiRegion(start, instrumentById(sound.on)!.pads ? note.duration : barLength(p), [note], sound.name);
}

/** Seconds over which a recording that is cut off in the middle fades, so that it doesn't click. */
export const CUT_FADE = 0.005;
/** One round of a loop. A recording without a tempo gets whole bars. */
export function roundFrom(sound: Loop | Recording, p: Project): Region {
  const clip = clipFrom(sound, 0, p), bar = barLength(p);
  if (clip.type === 'midi') return { ...clip, loopLength: clip.duration };
  const length = sound.bpm ? wholeBeats(clip.duration, p.bpm) : Math.max(1, Math.ceil(clip.duration / bar - 1e-6)) * bar;
  return { ...clip, duration: length, loopLength: length, fadeOut: CUT_FADE };
}
/** How loud a new track for it is. */
export const volumeOf = (sound: Sound): number => (sound.type === 'loop' ? LOOP_VOLUME : 1);

/** Rounds from `start` on as one clip. If the first had begun before, what is left of it is a clip by itself. */
export function roundsOf(round: Region, { start, duration, into }: { start: number; duration: number; into: number }): Region[] {
  const length = round.loopLength, left = length - into;
  if (!into) return [{ ...round, id: newId(), start, duration, loopLength: duration > length + 1e-6 ? length : 0 }];
  const goesOn = duration > left + 1e-6;
  const rest: Region = {
    ...round, id: newId(), start, duration: Math.min(duration, left), loopLength: 0, offset: into * (round.type === 'audio' ? round.playbackRate : 1),
    fadeOut: goesOn ? 0 : round.fadeOut,
  };
  return goesOn ? [rest, ...roundsOf(round, { start: start + left, duration: duration - left, into: 0 })] : [rest];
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

/** The song at another tempo and in another key, with everything in its bar. */
const inSetting = (p: Project, { bpm, key }: Pick<Project, 'bpm' | 'key'>): Project => (
  p.bpm === bpm && p.key === key ? p : { ...setTempo(p, bpm, useView.getState().stretchWithTempo), key }
);
const kindFor = (sound: Sound): TrackKind => (sound.type === 'audio' ? 'audio' : instrumentById(sound.on)!.pads ? 'drums' : 'instrument');
/** A new track that plays clips of one sound. */
function trackFor(sound: Sound, regions: Region[], label: string, made: Partial<Track> = {}): Id {
  const def = sound.type === 'audio' ? null : instrumentById(sound.on)!;
  const instrument = def && { id: def.id, params: defaultInstrumentParams(def) };
  return createTrack(kindFor(sound), def?.name ?? sound.name, { regions, instrument, ...made }, label);
}

const plays = (t: Track, sound: Sound): boolean => (sound.type === 'audio' ? t.kind === 'audio' : t.kind !== 'audio' && instrumentOf(t).id === sound.on);
/** Nothing on it that another instrument would change or lose. */
const isEmpty = (t: Track): boolean => !t.regions.length && !t.exact && !t.sparePatterns?.length && !t.instrument?.pads?.length;
/** Something is being recorded onto it: another instrument would replace the one that is played. */
const isTaken = (t: Track): boolean => {
  const { recording, padTake } = useTransportState.getState();
  return (recording && useInput.getState().armed.includes(t.id)) || (!!padTake && t.instrument?.id === 'sampler');
};
const hasRoom = (t: Track, clip: Region): boolean => !t.regions.some((r) => r.start < regionEnd(clip) - 1e-6 && regionEnd(r) > clip.start + 1e-6);
/** The track a sound goes on: the one it is dropped on, or else the chosen one, if it fits there. Nothing means a new track. */
export function trackForSound(p: Project, sound: Sound, clip: Region, place?: DropPlace): Track | undefined {
  const track = place ? findTrack(p, place.trackId ?? '') : currentTrack();
  if (!track) return undefined;
  const fits = (plays(track, sound) && (place || hasRoom(track, clip))) || (track.kind === kindFor(sound) && isEmpty(track) && !isTaken(track));
  return fits ? track : undefined;
}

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
  const k = p.bpm / bpm;
  const tuned = (x: Project): Project => inSetting(x, { bpm, key });
  const clip = clipFrom(sound, at * k, { ...p, bpm, key });
  const def = sound.type === 'audio' ? null : instrumentById(sound.on)!;
  const instrument = def && { id: def.id, params: defaultInstrumentParams(def) };
  const track = trackForSound(p, sound, clip, place);
  let to: Id;
  if (track) {
    to = track.id;
    edit(label, (x) => addRegion(plays(track, sound) ? withAsset(tuned(x), asset) : editTrack(tuned(x), to, (t) => ({ ...t, instrument })), to, clip));
  } else {
    to = '';
    inOneStep(() => {
      edit(label, (x) => withAsset(tuned(x), asset));
      to = trackFor(sound, [clip], label, { volume: volumeOf(sound) });
    });
  }
  useStudio.getState().selectRegions([clip.id], to);
  showClip(to, clip);
  usedSound(sound.id);
  return clip;
}

/** A loop that was played, the clips it made, and its file if it is a recording. */
export interface Played { sound: Loop | Recording; clips: Region[]; file: Blob | null }
/** Everything that was played together, each on a new track, as one step. The song gets the tempo and key it was played in, like from a first loop. `more` is what else each track gets. */
export function addPlayed(all: readonly Played[], played: Pick<Project, 'bpm' | 'key'>, volume: number, more: () => Partial<Track>): void {
  const p = song(), label = 'Record the Looper';
  const hasKey = all.some(({ sound }) => keyBrought(sound));
  const setting = { bpm: played.bpm, key: p.key ?? (hasKey ? played.key : null) };
  inOneStep(() => {
    edit(label, (x) => inSetting(x, setting));
    for (const { sound, clips, file } of all) {
      if (sound.type === 'audio') {
        if (file && !song().assets[sound.id]) keepFile(sound.id, file);
        edit(label, (x) => withAsset(x, assetFor(sound)));
      }
      trackFor(sound, clips, label, { volume: volumeOf(sound) * volume, ...more() });
      usedSound(sound.id);
    }
  });
  useStudio.getState().selectRegions(all.flatMap(({ clips }) => clips.map((r) => r.id)));
}

/** Pads hold sound, so a note of an instrument or a loop is played into one, in the key and tempo of the song. Null when another song is open by then. */
async function asFile(sound: Sound): Promise<Asset | null> {
  if (sound.type === 'audio') return bring(sound);
  const { id: was, key, bpm } = song(), def = instrumentById(sound.on)!;
  let made: AudioBuffer;
  if (sound.type === 'loop') {
    const clip = clipFrom(sound, 0, song());
    const track = { ...newTrack(kindFor(sound), sound.name), volume: volumeOf(sound), instrument: { id: def.id, params: defaultInstrumentParams(def) }, regions: [clip] };
    made = await renderProject({ ...newProject(), bpm, tracks: [track] }, audio, { start: 0, end: clip.duration, tail: 0, includeMaster: false });
  } else made = await renderPad({ on: sound.on, keys: [singleNote(sound, key, bpm).pitch], hold: def.pads ? 0.3 : 1 });
  return song().id === was ? storeSound(newId(), sound.name, made) : null;
}

export async function soundToPad(sound: Sound, trackId: Id, pitch: number): Promise<void> {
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

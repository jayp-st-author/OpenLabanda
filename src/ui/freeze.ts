/** Freezing a track: its sound is rendered once and played as a finished recording, until it is unfrozen or edited. */
import { neededAssets } from '../engine/audio-store.ts';
import { isWhole } from '../engine/kept.ts';
import { projectEnd, renderProject } from '../engine/offline.ts';
import { addedTo, alone, findTrack, fingerprint, isOn, newId, thaw, updateTrack } from '../model/ops.ts';
import type { Id, Track } from '../model/types.ts';
import { edit, song } from './actions.ts';
import { audio, toast } from './session.ts';
import { storeSound } from './sounds.ts';
import { inBackground } from './toast.ts';

/**
 * Seconds that effects get to ring out. Few need the longer time, so it is only rendered when the shorter one isn't enough.
 * ponytail: an echo that hardly gets quieter is cut off after that; go on in rounds if anyone ever hears it.
 */
const RINGS = [8, 60];
/** Silence that shows it is over, and not only the gap before the next echo. */
const QUIET = 3;
/** -120 dB, so that nothing is missing from quiet tracks either. What stays below it at the end is left out. */
const SILENT = 1e-6;

/** What freezing does to a track, or why it can't be frozen. */
export const aboutFreezing = (t: Track): string => (
  t.playback === 'editable' ? 'Saves computing power'
    : isWhole(t) && !addedTo(t).some(isOn) ? 'Not needed: BandLab\'s own sound already costs almost no computing power' : 'Switch it to Editable first, then all of it can be frozen'
);
/** Whether it has anything to freeze. */
export const canFreeze = (t: Track): boolean => (
  t.playback === 'editable' && t.regions.some((r) => !r.muted && (r.type === 'audio' || r.notes.length > 0))
);

/** Without the silence at the end, but at least `least` frames long. */
function withoutSilence(sound: AudioBuffer, least: number): AudioBuffer {
  const { numberOfChannels, sampleRate } = sound;
  const channels = Array.from({ length: numberOfChannels }, (_, c) => sound.getChannelData(c));
  let length = sound.length;
  while (length > least && channels.every((data) => Math.abs(data[length - 1]!) < SILENT)) length--;
  const out = new AudioBuffer({ length, numberOfChannels, sampleRate });
  channels.forEach((data, c) => out.copyToChannel(data.subarray(0, length), c));
  return out;
}

let freezing = false;
export async function freezeTrack(id: Id): Promise<void> {
  const was = song();
  const track = findTrack(was, id);
  if (!track || !canFreeze(track)) return;
  if (freezing) { toast({ text: 'Another track is being frozen. Freeze this one when that is done.' }); return; }
  freezing = true;
  try {
    const part = alone(was, track);
    const of = fingerprint(was, track);
    const sound = await inBackground(`Freezing ${track.name}`, async (signal, onProgress) => {
      // Held here, because the song lets go of the sounds of clips that are deleted meanwhile.
      const sounds = new Map<Id, AudioBuffer>();
      for (const asset of neededAssets(part)) {
        sounds.set(asset, await audio.load(asset));
        signal.throwIfAborted();
      }
      const end = projectEnd(part);
      let out!: AudioBuffer;
      for (const tail of RINGS) {
        const all = await renderProject(part, sounds, { start: 0, end, tail, includeMaster: false, signal, onProgress });
        out = withoutSilence(all, Math.round(end * all.sampleRate));
        if (out.duration <= end + tail - QUIET) break;
      }
      return out;
    });
    if (!sound) return;
    const now = findTrack(song(), id);
    // Moving its fader meanwhile is fine.
    if (song().id !== was.id || !now || fingerprint(song(), now) !== of) {
      toast({ text: `${track.name} changed while it was being frozen, so it stays as it is. Try it again.` });
      return;
    }
    const asset = await storeSound(newId(), track.name, sound);
    edit('Freeze track', (p) => updateTrack({ ...p, assets: { ...p.assets, [asset.id]: asset } }, id, (t) => (
      { ...t, playback: 'exact', exact: { ...t.exact, assetId: asset.id, before: t.exact?.assetId ?? null, of } }
    )));
  } finally { freezing = false; }
}

export const unfreezeTrack = (id: Id): void => edit('Unfreeze track', (p) => thaw(p, (t) => t.id === id));

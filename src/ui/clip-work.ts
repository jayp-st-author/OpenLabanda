/** Longer work on clips, done while the studio stays in use: noise removal, files, and sound into notes. */
import { type BeatNote, findDrums, findNotes, soundsLikeDrums } from '../analysis/index.ts';
import { renderProject } from '../engine/offline.ts';
import { addRegionAudio, clipOf, needsStretch } from '../engine/regions.ts';
import { spanOf, stretched } from '../engine/stretch.ts';
import { bareSong, exportClips, zipClips } from '../export/clip.ts';
import { exportMidi } from '../export/midi.ts';
import { defaultInstrumentParams, fallbackInstrument } from '../instruments/registry.ts';
import { addTrack, mapRegions, newAudioRegion, newId, newMidiRegion, newTrack, TRACK_COLORS } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import type { Asset, AudioRegion, Id, Note, Project, Region, Track } from '../model/types.ts';
import { edit, selectedRegions, song } from './actions.ts';
import { keyName } from './dock/music.ts';
import { usedContent } from './edits.ts';
import { plural } from './format.ts';
import { audio, toast } from './session.ts';
import { download, fileName } from './song.ts';
import { storeSound } from './sounds.ts';
import { inBackground } from './toast.ts';

const isAudio = (r: Region): r is AudioRegion => r.type === 'audio';

// --- Noise ----------------------------------------------------------------------------------

export const STRENGTHS = {
  Light: { amount: 8, sensitivity: 0.4 },
  Medium: { amount: 16, sensitivity: 0.5 },
  Strong: { amount: 28, sensitivity: 0.65 },
} as const;
export type Strength = keyof typeof STRENGTHS;

/** Seconds that are enough to learn a noise from. */
const LEARN = 0.5;

/** Where the quietest half second between two frames begins. Digital silence teaches nothing, so it doesn't count. */
export function quietest(sound: AudioBuffer, from: number, to: number): { at: number; frames: number } {
  const step = Math.round(sound.sampleRate * LEARN / 10);
  const frames = Math.min(to - from, step * 10);
  const steps = Math.floor((to - from) / step);
  const power = new Float64Array(steps);
  for (let c = 0; c < sound.numberOfChannels; c++) {
    const data = sound.getChannelData(c);
    for (let s = 0; s < steps; s++) for (let i = from + s * step, end = i + step; i < end; i++) power[s]! += data[i]! ** 2;
  }
  let best = { at: from, power: Infinity };
  for (let s = 0; s + 10 <= steps; s++) {
    const part = power.subarray(s, s + 10);
    const sum = part.reduce((a, b) => a + b, 0);
    if (sum < best.power && part.every((v) => v > 1e-12 * step)) best = { at: from + s * step, power: sum };
  }
  return { at: best.at, frames };
}

/** The part of a sound between two frames without its noise, exactly as long. `heard` is what the clip plays of it, where the noise is learned. */
export async function withoutNoise(
  sound: AudioBuffer, [from, to]: [number, number], heard: [number, number], strength: Strength, signal?: AbortSignal, onProgress?: (fraction: number) => void,
): Promise<AudioBuffer> {
  const { sampleRate, numberOfChannels } = sound;
  const quiet = quietest(sound, ...heard);
  const seconds = (frames: number) => frames / sampleRate;
  const piece = (start: number, at: number, frames: number) => ({ ...newAudioRegion('sound', seconds(start), seconds(frames), ''), offset: seconds(at) });
  // The effect learns from what it hears first. So it hears the quiet part, which is then cut off.
  const before = quiet.frames;
  const project = bareSong([piece(0, quiet.at, before), piece(before, from, to - from)], {
    effects: [{ id: newId(), type: 'noise-removal', bypass: false, params: { release: 55, ...STRENGTHS[strength] } }],
  });
  const all = await renderProject(project, new Map([['sound', sound]]), {
    sampleRate, start: 0, end: seconds(before + to - from), tail: 0, includeMaster: false, signal, onProgress,
  });
  const out = new AudioBuffer({ length: to - from, numberOfChannels, sampleRate });
  for (let c = 0; c < numberOfChannels; c++) out.copyToChannel(all.getChannelData(c).subarray(before, before + to - from), c);
  return out;
}

/** The clip playing a part of its sound that begins `at` seconds in and leaves `after` seconds out at the end, or with minus signs the whole again. */
function movedTo(r: AudioRegion, assetId: Id, at: number, after: number): AudioRegion {
  return {
    ...r, assetId, offset: r.offset - (r.reversed ? after : at),
    ...(r.pitchEdits && { pitchEdits: r.pitchEdits.map((e) => ({ ...e, start: e.start - at, end: e.end - at })) }),
  };
}

/** Frames of a clip's sound that it plays, counted forwards. */
function heardFrames(r: AudioRegion, { length, sampleRate }: { length: number; sampleRate: number }): [number, number] {
  const [a, b] = usedContent(r).map((t) => Math.round(t * sampleRate)) as [number, number];
  const [from, to] = r.reversed ? [length - b, length - a] : [a, b];
  return [Math.max(0, from), Math.min(length, to)];
}

/** Take the noise out of the chosen clips. Their sound is copied, so the original stays with the song. */
export async function removeNoise(strength: Strength): Promise<void> {
  const chosen = selectedRegions().filter(isAudio);
  if (!chosen.length) return;
  const { id: songId } = song();
  const made = await inBackground(chosen.length > 1 ? `Removing noise from ${plural(chosen.length, 'clip')}` : `Removing noise from ${chosen[0]!.name}`, async (signal, tell) => {
    const out = new Map<Id, { from: AudioRegion; asset: Asset; sound: AudioBuffer; at: number; after: number }>();
    for (const [i, r] of chosen.entries()) {
      const sound = await audio.load(r.assetId);
      const { length, sampleRate, duration } = sound;
      const heard = heardFrames(r, sound);
      if (heard[1] - heard[0] < 1) continue;
      // Half a second more on either side: a change of speed or pitch listens that far, and so does a small trim later.
      let part: [number, number] = [Math.max(0, heard[0] - Math.round(sampleRate / 2)), Math.min(length, heard[1] + Math.round(sampleRate / 2))];
      // Note edits stay whole.
      for (const e of r.pitchEdits ?? []) part = [Math.min(part[0], Math.floor(e.start * sampleRate)), Math.max(part[1], Math.min(length, Math.ceil(e.end * sampleRate)))];
      const clean = await withoutNoise(sound, part, heard, strength, signal, (f) => tell((i + f) / chosen.length));
      const at = part[0] / sampleRate;
      const known = song().assets[r.assetId];
      // Cleaned once more, it still goes back to the very first one.
      const cleaned = known?.cleaned ? { assetId: known.cleaned.assetId, at: known.cleaned.at + at } : { assetId: r.assetId, at };
      const asset: Asset = { id: newId(), name: r.name, kind: 'audio', ext: 'wav', duration: clean.duration, cleaned };
      out.set(r.id, { from: r, asset, sound: clean, at, after: duration - at - clean.duration });
    }
    return out;
  });
  if (!made) return;
  if (!made.size) { toast({ text: 'This clip is silent, so there is no noise to remove.' }); return; }
  // Moving a clip meanwhile is fine; playing other sound in it is not.
  const same = (r: Region | undefined, was: AudioRegion): boolean => (
    !!r && isAudio(r) && r.assetId === was.assetId && r.reversed === was.reversed && r.pitchEdits === was.pitchEdits && usedContent(r).every((t, i) => t === usedContent(was)[i])
  );
  const now = new Map(song().tracks.flatMap((t) => t.regions.map((r) => [r.id, r])));
  if (song().id !== songId || [...made].some(([id, m]) => !same(now.get(id), m.from))) {
    toast({ text: 'The clip changed while its noise was being removed. Try it again.' });
    return;
  }
  for (const { asset, sound } of made.values()) await storeSound(asset.id, asset.name, sound);
  edit('Remove noise', (p) => mapRegions(
    { ...p, assets: { ...p.assets, ...Object.fromEntries([...made.values()].map(({ asset }) => [asset.id, asset])) } }, new Set(made.keys()),
    (r) => { const m = made.get(r.id)!; return isAudio(r) ? movedTo(r, m.asset.id, m.at, m.after) : r; },
  ));
}

/** The sound a clip had before its noise was removed, while the song still has it. */
export function originalOf(p: Project, r: Region): { assetId: Id; at: number } | null {
  const cleaned = isAudio(r) ? p.assets[r.assetId]?.cleaned : undefined;
  return cleaned && p.assets[cleaned.assetId] ? cleaned : null;
}

/** Give the chosen clips back the sound they had with the noise in it. Everything else about them stays. */
export async function backToOriginal(): Promise<void> {
  const lengths = new Map<Id, number>();
  for (const r of selectedRegions()) {
    const was = originalOf(song(), r);
    if (was) for (const id of [was.assetId, (r as AudioRegion).assetId]) lengths.set(id, (await audio.load(id)).duration);
  }
  if (!lengths.size) return;
  const ids = new Set(selectedRegions().map((r) => r.id));
  edit('Back to the original', (p) => mapRegions(p, ids, (r) => {
    const was = originalOf(p, r);
    const [whole, part] = was ? [lengths.get(was.assetId), lengths.get((r as AudioRegion).assetId)] : [];
    return was && whole !== undefined && part !== undefined ? movedTo(r as AudioRegion, was.assetId, -was.at, -(whole - was.at - part)) : r;
  }));
}

// --- Files ----------------------------------------------------------------------------------

export async function exportSelection(): Promise<void> {
  const chosen = selectedRegions();
  if (!chosen.length) return;
  const p = song();
  const files = await inBackground(chosen.length > 1 ? `Exporting ${plural(chosen.length, 'clip')}` : `Exporting ${chosen[0]!.name}`, async (signal, onProgress) => {
    for (const r of chosen) if (isAudio(r)) await audio.load(r.assetId);
    return exportClips(p, chosen, audio, { signal, onProgress });
  });
  if (!files) return;
  const [only] = files;
  if (files.length > 1) download(await zipClips(files, fileName), fileName(`${p.name} clips`, 'zip'));
  else download(only!.data, fileName(only!.name, only!.ext));
}

export const exportTrackMidi = (t: Track): void => download(exportMidi({ ...song(), tracks: [t] }), fileName(`${song().name} ${t.name}`, 'mid'));

// --- Sound into notes -----------------------------------------------------------------------

/** What a clip sounds like before the track's effects, from the same samples as playback. */
export async function clipSamples(clip: AudioRegion, signal: AbortSignal) {
  const buffer = await audio.load(clip.assetId);
  signal.throwIfAborted();
  const { sampleRate } = buffer;
  const span = needsStretch(clip) && spanOf(clip, buffer);
  const source = span ? await stretched(buffer, span) : clipOf(buffer);
  signal.throwIfAborted();
  const length = Math.round(clip.duration * sampleRate);
  const channels = source.channels.map(() => new Float32Array(length));
  const region = { ...clip, start: 0 };
  // Give Cancel a turn even when unrolling a long loop or resampling a recording.
  const block = sampleRate * 5;
  for (let from = 0; from < length; from += block) {
    if (from) await new Promise((done) => setTimeout(done, 0));
    signal.throwIfAborted();
    addRegionAudio({ from, sampleRate, channels: channels.map((c) => c.subarray(from, from + block)) }, region, source);
  }
  return { channels, sampleRate };
}

export type NoteKind = 'melody' | 'drums';
export const NOTHING_FOUND: Record<NoteKind, string> = {
  melody: 'No notes were found. Try a single voice or instrument playing one note at a time.',
  drums: 'No drums were found. Try a recording of drums or a beat without other instruments.',
};

/** Whether what a clip plays is probably drums. False while its sound isn't loaded. */
export function guessDrums(clip: AudioRegion): boolean {
  const sound = audio.clip(clip.assetId);
  if (!sound) return false;
  // Silences aren't stored, so a time in the sound is somewhere earlier in the samples.
  const [from, to] = heardFrames(clip, sound).map((frame) => {
    const part = sound.segments.findLast((s) => s.at <= frame);
    return part ? part.from + Math.min(part.frames, frame - part.at) : 0;
  });
  return soundsLikeDrums(sound.channels.map((c) => c.subarray(from, to)), sound.sampleRate);
}

/** Listen to a clip and put the notes on a new track below it. False when there were none. `clip` must still be in the song. */
export async function turnIntoNotes(kind: NoteKind, clip: AudioRegion, signal: AbortSignal, { minNote, heard }: { minNote?: number; heard?(): void } = {}): Promise<boolean> {
  const { channels, sampleRate } = await clipSamples(clip, signal);
  heard?.();
  const { bpm, key } = song();
  const inSeconds = ({ start, length, pitch, velocity }: BeatNote): Note => ({ start: start * 60 / bpm, duration: length * 60 / bpm, pitch, velocity });
  const notes = kind === 'drums' ? await findDrums(channels, sampleRate, signal)
    : (await findNotes(channels, sampleRate, { bpm, minNote, key: key && keyName(key).replace('♭', 'b') }, signal)).map(inSeconds);
  signal.throwIfAborted();
  if (notes.length) placeNotes(kind, clip, notes);
  return notes.length > 0;
}

function placeNotes(kind: NoteKind, clip: AudioRegion, notes: Note[]): void {
  const index = song().tracks.findIndex((t) => t.regions.includes(clip));
  const track = song().tracks[index];
  if (!track) { toast({ text: 'The clip changed while it was being turned into notes. Try it again.' }); return; }
  const name = clip.name || track.name;
  const region = newMidiRegion(clip.start, clip.duration, notes, name);
  const trackKind = kind === 'drums' ? 'drums' : 'instrument';
  const added = newTrack(trackKind, name, TRACK_COLORS[song().tracks.length % TRACK_COLORS.length]);
  const def = fallbackInstrument(trackKind);
  added.instrument = { id: def.id, params: defaultInstrumentParams(def) };
  added.groupId = track.groupId;
  added.regions = [region];
  edit(kind === 'drums' ? 'Turn into drums' : 'Turn into notes', (p) => addTrack(p, added, index + 1));
  useStudio.getState().selectRegions([region.id], added.id);
}

/** From the menu, where there is no panel to show how it goes. */
export async function clipIntoNotes(kind: NoteKind, clip: AudioRegion): Promise<void> {
  const found = await inBackground(`Listening to ${clip.name}`, (signal) => turnIntoNotes(kind, clip, signal));
  if (found === false) toast({ text: NOTHING_FOUND[kind] });
}

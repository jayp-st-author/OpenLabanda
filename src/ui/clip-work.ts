/** Longer work on clips, done while the studio stays in use: noise removal, files, and sound into notes. */
import { type BeatNote, findChords, findDrums, findNotes, soundsLikeDrums } from '../analysis/index.ts';
import { renderProject } from '../engine/offline.ts';
import { addRegionAudio, clipOf, needsStretch, stored } from '../engine/regions.ts';
import { spanOf, stretched } from '../engine/stretch.ts';
import { bareSong, exportClips, zipClips } from '../export/clip.ts';
import { exportMidi } from '../export/midi.ts';
import { defaultInstrumentParams } from '../instruments/registry.ts';
import { sampler } from '../instruments/sampler.ts';
import { findTrack, mapRegions, newAudioRegion, newId, newMidiRegion } from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import type { Asset, AudioRegion, Id, Note, Project, Region, Track } from '../model/types.ts';
import { createDrums, createTrack, edit, endGesture, inOneStep, selectedRegions, song } from './actions.ts';
import { chordNames, keyName, noteName } from './dock/music.ts';
import { fillPad, freePad, newPad, PADS } from './dock/padEdits.ts';
import { originalId, originalOf, usedContent } from './edits.ts';
import { plural } from './format.ts';
import { audio, showDock, toast, useView } from './session.ts';
import { download, fileName } from './song.ts';
import { storeSound } from './sounds.ts';
import { dropUnused } from './takes.ts';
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
/** How many times weaker than the rest the quietest moment must be: 10 dB. Otherwise it is probably part of the sound that is wanted. */
const QUIETER = 10;

/** Where the quietest half second between two frames begins, or null when none is clearly quieter than the rest. Digital silence teaches nothing, so it doesn't count. */
async function quietest(sound: AudioBuffer, [from, to]: [number, number], signal?: AbortSignal): Promise<{ at: number; frames: number } | null> {
  const step = Math.round(sound.sampleRate * LEARN / 10);
  const { channels } = clipOf(sound);
  const power = new Float64Array(Math.max(0, Math.floor((to - from) / step)));
  for (let s = 0; s < power.length; s++) {
    // Give the page a turn now and then.
    if (s % 1000 === 999) { await new Promise((done) => setTimeout(done, 0)); signal?.throwIfAborted(); }
    for (const data of channels) for (let i = from + s * step, end = i + step; i < end; i++) power[s]! += data[i]! ** 2;
  }
  const sounds = (v: number) => v > 1e-12 * step;
  const sum = (all: Float64Array) => all.reduce((a, b) => a + b, 0);
  let best = { at: from, power: Infinity };
  for (let s = 0; s + 10 <= power.length; s++) {
    const part = power.subarray(s, s + 10);
    if (part.every(sounds) && sum(part) < best.power) best = { at: from + s * step, power: sum(part) };
  }
  const heard = power.filter(sounds);
  const rest = (sum(heard) - best.power) / (heard.length - 10);
  return best.power / 10 * QUIETER < rest ? { at: best.at, frames: step * 10 } : null;
}

/** Seconds each piece hears of what comes before it, to have settled when it begins. */
const WARM = 5;
/** Seconds in which one piece goes over into the next. */
const BLEND = 0.05;

/**
 * The part of a sound between two frames without its noise, exactly as long, with at most two channels as in playback.
 * `heard` is what the clip plays of it, where the noise is learned. Null when it has no quiet moment for that.
 * Rendered `piece` seconds at a time, so that a long clip isn't in memory once more than needed.
 */
export async function withoutNoise(
  sound: AudioBuffer, [from, to]: [number, number], heard: [number, number], strength: Strength, signal?: AbortSignal, onProgress?: (fraction: number) => void, piece = 60,
): Promise<AudioBuffer | null> {
  const { sampleRate } = sound;
  const quiet = await quietest(sound, heard, signal);
  if (!quiet) return null;
  const seconds = (frames: number) => frames / sampleRate;
  const clip = (start: number, at: number, frames: number) => ({ ...newAudioRegion('sound', seconds(start), seconds(frames), ''), offset: seconds(at) });
  const out = new AudioBuffer({ length: to - from, numberOfChannels: Math.min(2, sound.numberOfChannels), sampleRate });
  for (let start = from; start < to; start += piece * sampleRate) {
    const end = Math.min(to, start + piece * sampleRate);
    const warm = Math.max(from, start - WARM * sampleRate);
    const blend = start > from ? Math.round(BLEND * sampleRate) : 0;
    // The effect learns from what it hears first. So it hears the quiet part, which is then cut off.
    const project = bareSong([clip(0, quiet.at, quiet.frames), clip(quiet.frames, warm, end - warm)], {
      effects: [{ id: newId(), type: 'noise-removal', bypass: false, params: { release: 55, ...STRENGTHS[strength] } }],
    });
    const frames = quiet.frames + end - warm;
    const all = await renderProject(project, new Map([['sound', sound]]), {
      sampleRate, start: 0, end: seconds(frames), tail: 0, includeMaster: false, signal,
      onProgress: (f) => onProgress?.((start - from + f * (end - start)) / (to - from)),
    });
    for (let c = 0; c < out.numberOfChannels; c++) {
      const made = all.getChannelData(c).subarray(quiet.frames + start - blend - warm, frames);
      const before = out.getChannelData(c).subarray(start - blend - from, end - from);
      for (let i = 0; i < blend; i++) made[i] = before[i]! + (made[i]! - before[i]!) * i / blend;
      before.set(made);
    }
  }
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

/** The clip on the sound from before its noise was removed, which is `whole` seconds long. Everything else about it stays. */
export function withNoise(p: Project, r: AudioRegion, whole = p.assets[originalId(p, r.assetId)]?.duration ?? 0): AudioRegion {
  const was = originalOf(p, r.assetId);
  return was ? movedTo(r, was.assetId, -was.at, was.at + (p.assets[r.assetId]?.duration ?? 0) - whole) : r;
}

/** Take the noise out of the chosen clips, always out of the original, which stays with the song. */
export async function removeNoise(strength: Strength): Promise<void> {
  const chosen = selectedRegions().filter(isAudio);
  if (!chosen.length) return;
  const was = song();
  const made = await inBackground(chosen.length > 1 ? `Removing noise from ${plural(chosen.length, 'clip')}` : `Removing noise from ${chosen[0]!.name}`, async (signal, tell) => {
    const out = new Map<Id, { from: AudioRegion; to: AudioRegion; asset: Asset; sound: AudioBuffer }>();
    for (const [i, from] of chosen.entries()) {
      const assetId = originalId(was, from.assetId);
      const sound = await audio.load(assetId);
      const { length, sampleRate, duration } = sound;
      const r = withNoise(was, from, duration);
      const heard = heardFrames(r, sound);
      // Half a second more on either side: a change of speed or pitch listens that far, and so does a small trim later.
      let part: [number, number] = [Math.max(0, heard[0] - Math.round(sampleRate / 2)), Math.min(length, heard[1] + Math.round(sampleRate / 2))];
      // Note edits stay whole.
      for (const e of r.pitchEdits ?? []) part = [Math.min(part[0], Math.floor(e.start * sampleRate)), Math.max(part[1], Math.min(length, Math.ceil(e.end * sampleRate)))];
      const clean = await withoutNoise(sound, part, heard, strength, signal, (f) => tell((i + f) / chosen.length));
      if (!clean) continue;
      const at = part[0] / sampleRate;
      const asset: Asset = { id: newId(), name: from.name, kind: 'audio', ext: 'wav', duration: clean.duration, cleaned: { assetId, at } };
      out.set(from.id, { from, to: movedTo(r, asset.id, at, duration - at - clean.duration), asset, sound: clean });
    }
    return out;
  });
  if (!made) return;
  const left = chosen.length - made.size;
  if (left) toast({ text: `${chosen.length > 1 ? `${plural(left, 'clip')} stayed as before` : 'Nothing was changed'}: there is no quiet moment to learn the noise from.` });
  if (!made.size) return;
  // Moving a clip meanwhile is fine; playing other sound in it is not.
  const same = (r: Region | undefined, before: AudioRegion): boolean => (
    !!r && isAudio(r) && r.assetId === before.assetId && r.reversed === before.reversed && r.pitchEdits === before.pitchEdits && usedContent(r).every((t, i) => t === usedContent(before)[i])
  );
  const now = new Map(song().tracks.flatMap((t) => t.regions.map((r) => [r.id, r])));
  if (song().id !== was.id || [...made].some(([id, m]) => !same(now.get(id), m.from))) {
    toast({ text: 'The clip changed while its noise was being removed. Try it again.' });
    return;
  }
  for (const { asset, sound } of made.values()) await storeSound(asset.id, asset.name, sound);
  edit('Remove noise', (p) => dropUnused(mapRegions(
    { ...p, assets: { ...p.assets, ...Object.fromEntries([...made.values()].map(({ asset }) => [asset.id, asset])) } }, new Set(made.keys()),
    (r) => { const { assetId, offset, pitchEdits } = made.get(r.id)!.to; return isAudio(r) ? { ...r, assetId, offset, ...(pitchEdits && { pitchEdits }) } : r; },
  ), cleanedOnes(was, chosen)));
}

/** The sounds without noise that clips play. */
const cleanedOnes = (p: Project, regions: readonly Region[]): Id[] => regions.flatMap((r) => (isAudio(r) && originalOf(p, r.assetId) ? r.assetId : []));

/** Give the chosen clips back the sound they had with the noise in it. Everything else about them stays. */
export async function backToOriginal(): Promise<void> {
  const lengths = new Map<Id, number>();
  for (const id of cleanedOnes(song(), selectedRegions())) lengths.set(id, (await audio.load(originalId(song(), id))).duration);
  if (!lengths.size) return;
  const ids = new Set(selectedRegions().map((r) => r.id));
  edit('Back to the original', (p) => dropUnused(
    mapRegions(p, ids, (r) => (isAudio(r) && lengths.has(r.assetId) ? withNoise(p, r, lengths.get(r.assetId)) : r)), [...lengths.keys()],
  ));
}

// --- Files ----------------------------------------------------------------------------------

export async function exportSelection(): Promise<void> {
  const chosen = selectedRegions();
  if (!chosen.length) return;
  const p = song();
  const files = await inBackground(chosen.length > 1 ? `Exporting ${plural(chosen.length, 'clip')}` : `Exporting ${chosen[0]!.name}`, async (signal, onProgress) => {
    // Held here, because the song lets go of the sounds of clips that are deleted meanwhile.
    const sounds = new Map<Id, AudioBuffer>();
    for (const r of chosen) if (isAudio(r)) sounds.set(r.assetId, await audio.load(r.assetId));
    return exportClips(p, chosen, sounds, { signal, onProgress });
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

export type NoteKind = 'melody' | 'chords' | 'drums';
const NOTHING_FOUND: Record<NoteKind, string> = {
  melody: 'No notes were found. Try a single voice or instrument playing one note at a time.',
  chords: 'No notes were found. Try a recording of one instrument, such as a piano or a guitar.',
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
  return soundsLikeDrums(sound.channels.map((_, c) => stored(sound, c, from, to)), sound.sampleRate);
}

/** Below the first, what was heard is mostly wrong; below the second, a part of it. Measured in test/chords.test.ts. */
const [GUESSING, UNSURE] = [0.3, 0.6];

/** Listen to a clip and put the notes on a new track below it. True, or why there are none. `clip` must still be in the song. */
export async function turnIntoNotes(kind: NoteKind, clip: AudioRegion, signal: AbortSignal, { minNote, heard, tell }: {
  minNote?: number; heard?(): void;
  /** How far it is, 0..1. Only chords take long enough to say so. */
  tell?(fraction: number): void;
} = {}): Promise<true | string> {
  const { channels, sampleRate } = await clipSamples(clip, signal);
  heard?.();
  const { bpm, key } = song();
  const inSeconds = ({ start, length, pitch, velocity }: BeatNote): Note => ({ start: start * 60 / bpm, duration: length * 60 / bpm, pitch, velocity });
  let notes: Note[], confidence = 1;
  if (kind === 'chords') {
    ({ notes, confidence } = await findChords(channels, sampleRate, signal, tell));
    if (notes.length && confidence < GUESSING) return 'The notes in this recording are not clear enough to write down. Try one instrument by itself, without drums and with little reverb.';
    if (minNote) notes = notes.filter((n) => n.duration >= (0.75 * minNote * 60) / bpm);
  } else if (kind === 'drums') notes = await findDrums(channels, sampleRate, signal);
  else notes = (await findNotes(channels, sampleRate, { bpm, minNote, key: key && keyName(key).replace('♭', 'b') }, signal)).map(inSeconds);
  signal.throwIfAborted();
  if (!notes.length) return NOTHING_FOUND[kind];
  if (placeNotes(kind, clip, notes) && kind === 'chords') toast({ text: whatWasFound(notes, confidence) });
  return true;
}

function whatWasFound(notes: Note[], confidence: number): string {
  const names = chordNames(notes);
  return [
    `Found ${plural(notes.length, 'note')}.`,
    confidence < UNSURE ? 'Some of them may be wrong, so listen to them next to the recording.' : 'Most of them should be right.',
    ...(names.length > 1 ? [`The chords: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' and more' : ''}.`] : []),
  ].join(' ');
}

function placeNotes(kind: NoteKind, clip: AudioRegion, notes: Note[]): boolean {
  const index = song().tracks.findIndex((t) => t.regions.includes(clip));
  const track = song().tracks[index];
  if (!track) { toast({ text: 'The clip changed while it was being turned into notes. Try it again.' }); return false; }
  const name = clip.name || track.name;
  const region = newMidiRegion(clip.start, clip.duration, notes, name);
  const [trackKind, label] = kind === 'drums' ? ['drums', 'Turn into drums'] as const : ['instrument', 'Turn into notes'] as const;
  const id = createTrack(trackKind, name, { groupId: track.groupId, regions: [region] }, label, index + 1);
  useStudio.getState().selectRegions([region.id], id);
  return true;
}

/** From the menu, where there is no panel to show how it goes. */
export async function clipIntoNotes(kind: NoteKind, clip: AudioRegion): Promise<void> {
  const found = await inBackground(`Listening to ${clip.name}`, (signal, tell) => turnIntoNotes(kind, clip, signal, { tell }));
  if (typeof found === 'string') toast({ text: found });
}

// --- Sound onto a pad -----------------------------------------------------------------------

/**
 * Put what a clip plays on a sampler pad: only its cut, at its speed and pitch, with its fades and volume. Without `to`
 * it goes on the first free pad of the sampler that was open last, or of a new one.
 */
export async function clipToPad(clip: AudioRegion, to?: { trackId: Id; pitch: number }): Promise<void> {
  const find = () => {
    const track = findTrack(song(), to?.trackId ?? useView.getState().sampler?.trackId ?? '');
    const open = track?.instrument?.id === 'sampler' ? track : undefined;
    return { track: open, pitch: to?.pitch ?? (open ? freePad(open.instrument!.pads ?? []) : PADS[0]) };
  };
  const full = () => toast({ text: `All 16 pads of ${find().track!.name} have a sound. Clear one, or drag the clip onto the pad it should replace.` });
  if (find().pitch === undefined) { full(); return; }
  const was = song().id;
  const name = clip.name || 'Clip';
  const sound = await inBackground(`Putting ${name} on a pad`, async (signal) => {
    const { channels, sampleRate } = await clipSamples({ ...clip, muted: false }, signal);
    const out = new AudioBuffer({ length: Math.max(1, channels[0]!.length), numberOfChannels: channels.length, sampleRate });
    channels.forEach((data, c) => out.copyToChannel(data, c));
    return out;
  });
  if (!sound) return;
  const asset = await storeSound(newId(), name, sound);
  const { track, pitch } = find();
  if (song().id !== was || (to && !track)) { toast({ text: 'The sampler is no longer there, so the clip was not put on a pad.' }); return; }
  if (pitch === undefined) { full(); return; }
  let trackId = track?.id;
  if (trackId) edit('Put clip on pad', (p) => fillPad(p, trackId!, pitch, asset));
  else {
    inOneStep(`pad ${asset.id}`, () => {
      edit('Put clip on pad', (p) => ({ ...p, assets: { ...p.assets, [asset.id]: asset } }));
      trackId = createDrums('Sampler', { id: 'sampler', params: defaultInstrumentParams(sampler), pads: [newPad(pitch, asset.id, name)] });
    });
    endGesture();
  }
  useView.setState({ sampler: { trackId: trackId!, pitch } });
  useStudio.getState().selectTrack(trackId!);
  showDock('sound');
  toast({ text: `${name} is on pad ${noteName(pitch)} of ${findTrack(song(), trackId!)!.name}` });
}

/** What the studio can do to the selection. Buttons, menus and shortcuts all come here. */
import type { AudioRegion, Id, MidiRegion, Project, Region, Track, TrackKind } from '../model/types.ts';
import { lane } from '../model/types.ts';
import {
  addTrack, automationAt, barLength, clamp, duplicateRegions, duplicateTrack, findTrack, hasOwnSpeed, mapRegions, moveRegions, newAudioRegion, newId, newMidiRegion, newTrack,
  inRange, quantize, regionEnd, removeRegions, removeTracks, setAutomation, setTempo, snap, splitRegions, straightPoints, TRACK_COLORS, transpose, updateTrack,
} from '../model/ops.ts';
import { useStudio } from '../model/store.ts';
import { renderProject } from '../engine/offline.ts';
import { regionNotes } from '../engine/regions.ts';
import { defaultInstrumentParams, fallbackInstrument } from '../instruments/registry.ts';
import {
  allRegions, addMarker, type Clipboard, copyRegions, dropEmptyGroups, groupTracks, heardContent, loopAround, pasteRegions, replaceRegions, reverseRegion,
  trackOf, trimTogether,
} from './edits.ts';
import { plural } from './format.ts';
import { contentOrigin } from './dock/noteEdits.ts';
import { divisionSeconds } from './grid.ts';
import { lanesOf } from './lanes.ts';
import { audio, gridSeconds, toast, toastError, transport, useTransportState, useView } from './session.ts';
import { keepFile, soundFile, storeSound } from './sounds.ts';
import {
  canPastePoints, choosePoints, copyPoints, cutPoints, deletePoints, nudgePoints, pastePoints, selectAllPoints, usePoints,
} from './timeline/points.ts';

const studio = () => useStudio.getState();
let together: string | undefined;
export const edit = (label: string, change: (p: Project) => Project, mergeKey?: string): void => studio().edit(label, change, together ?? mergeKey);
/** Whatever `run` edits is one undo step, also when it is several things. Calls that give the same `mergeKey` go on with one step. */
export function inOneStep(run: () => void, mergeKey: string = newId()): void {
  together = mergeKey;
  try { run(); } finally { together = undefined; }
}
export const endGesture = (): void => studio().endGesture();
/** Undo history includes incoming edits even while a drag is in progress. */
export function gestureBase(key: string): Project {
  const { project, mergeKey, past } = studio();
  return mergeKey === key ? past.at(-1)?.project ?? project : project;
}
export const song = (): Project => studio().project;
export const selectedIds = (): ReadonlySet<Id> => studio().selection.regionIds;
export const selectedRegions = (): Region[] => allRegions(song()).filter((r) => selectedIds().has(r.id));

/** The chosen track, or the one holding the chosen clip. */
export function currentTrack(): Track | undefined {
  const { trackId, regionIds } = studio().selection;
  const [first] = regionIds;
  return (trackId && findTrack(song(), trackId)) || (first ? trackOf(song(), first) : undefined);
}

export const clips = (n: number, verb: string) => (n > 1 ? `${verb} ${plural(n, 'clip')}` : `${verb} clip`);

// --- Clips ----------------------------------------------------------------------------------

/** Split the chosen clips, or every clip under the playhead on the chosen track when none are. */
export function splitAt(time: number, ids: ReadonlySet<Id> = selectedIds()): void {
  const under = (r: Region) => r.start < time && regionEnd(r) > time;
  const pool = ids.size ? allRegions(song()).filter((r) => ids.has(r.id)) : currentTrack()?.regions ?? [];
  const hit = new Set(pool.filter(under).map((r) => r.id));
  if (!hit.size) { toast({ text: 'Move the playhead over a clip to split it.' }); return; }
  edit(clips(hit.size, 'Split'), (p) => splitRegions(p, hit, time));
}

export function deleteSelection(): void {
  if (deletePoints()) return;
  const ids = selectedIds();
  if (ids.size) edit(clips(ids.size, 'Delete'), (p) => removeRegions(p, ids));
}

/** Returns whether anything was chosen. */
export function clearSelection(): boolean {
  if (usePoints.getState().chosen) { choosePoints(null); return true; }
  if (!selectedIds().size) return false;
  studio().selectRegions([]);
  return true;
}

let clipboard: Clipboard = { items: [] };
/** The files of copied sounds, because the song they came from may be deleted before they are pasted. */
let copied = new Map<Id, Blob>();
let lastCopied: 'clips' | 'points' | null = null;
export const canPaste = (): boolean => clipboard.items.length > 0 || canPastePoints();
export function copy(): void {
  if (copyPoints()) { lastCopied = 'points'; return; }
  if (!selectedIds().size) return;
  clipboard = copyRegions(song(), selectedIds());
  lastCopied = 'clips';
  const files = copied = new Map();
  for (const { id } of clipboard.items.flatMap((i) => i.assets)) soundFile(id).then((file) => { if (file) files.set(id, file); }, console.error);
}
export function cut(): void {
  if (cutPoints()) { lastCopied = 'points'; return; }
  const ids = selectedIds();
  if (!ids.size) return;
  copy();
  edit(clips(ids.size, 'Cut'), (p) => removeRegions(p, ids));
}
export function paste(at = transport.position()): void {
  if (lastCopied === 'points' && canPastePoints()) { pastePoints(at); return; }
  if (clipboard.items.length) {
    const { project, ids } = pasteRegions(song(), clipboard, at, currentTrack()?.id ?? null);
    if (!ids.size) { toast({ text: 'There is no track here that can hold these clips.' }); return; }
    for (const id of Object.keys(project.assets)) {
      const file = copied.get(id);
      if (file && !song().assets[id]) keepFile(id, file);
    }
    edit(clips(ids.size, 'Paste'), () => project);
    studio().selectRegions(ids);
    return;
  }
  if (canPastePoints()) pastePoints(at);
}
export function duplicateSelection(): void {
  const { project, ids } = duplicateRegions(song(), selectedIds());
  if (!ids.size) return;
  edit(clips(ids.size, 'Duplicate'), () => project);
  studio().selectRegions(ids);
}
export const selectAll = (): void => {
  if (selectAllPoints()) return;
  studio().selectRegions(allRegions(song()).map((r) => r.id));
};

const change = (label: string, fn: (r: Region) => Region, mergeKey?: string): void => {
  const ids = selectedIds();
  if (ids.size) edit(label, (p) => mapRegions(p, ids, fn), mergeKey);
};

export function toggleClipMute(): void {
  const on = selectedRegions().some((r) => !r.muted);
  change(on ? 'Mute clip' : 'Unmute clip', (r) => ({ ...r, muted: on }));
}
export const renameClip = (id: Id, name: string): void => edit('Rename clip', (p) => mapRegions(p, new Set([id]), (r) => ({ ...r, name })));

const loadSounds = (regions: readonly Region[]) => (
  Promise.all(regions.map((r) => (r.type === 'audio' && !audio.has(r.assetId) ? audio.load(r.assetId) : null)))
);

export async function reverseSelection(): Promise<void> {
  const chosen = selectedRegions().filter((r) => r.type === 'audio');
  if (!chosen.length) return;
  await loadSounds(chosen);
  change('Reverse clip', (r) => (r.type === 'audio' ? reverseRegion(r, audio.clip(r.assetId)!.length / audio.clip(r.assetId)!.sampleRate) : r));
}

/** Raise or lower each clip so that the loudest moment that is heard of it just reaches 0 dB. */
export async function normaliseClips(chosen: readonly Region[]): Promise<void> {
  await loadSounds(chosen);
  const gains = new Map(chosen.flatMap((r) => {
    if (r.type !== 'audio') return [];
    const { channels, values, segments, sampleRate, length } = audio.clip(r.assetId)!;
    let peak = 0;
    for (const [from, to] of heardContent(r, length / sampleRate)) {
      for (const s of segments) {
        const a = Math.max(0, Math.floor(from * sampleRate + 1e-6) - s.at);
        const b = Math.min(s.frames, Math.ceil(to * sampleRate - 1e-6) - s.at);
        for (const data of channels) for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(values ? values[data[s.from + i]! + 32768]! : data[s.from + i]!));
      }
    }
    return peak > 0 ? [[r.id, 1 / peak] as const] : [];
  }));
  if (gains.size) edit('Normalise clip', (p) => mapRegions(p, new Set(gains.keys()), (r) => ({ ...r, gain: gains.get(r.id)! })));
  else if (chosen.some((r) => r.type === 'audio')) toast({ text: 'This part of the clip is silent, so there is nothing to normalise' });
}

/** Join the chosen clips of each track into one. Sound is rendered to a new recording; notes are gathered. */
export async function mergeSelection(): Promise<void> {
  const before = song();
  const ids = selectedIds();
  const parts = before.tracks.map((t) => ({ t, regions: t.regions.filter((r) => ids.has(r.id)) })).filter((x) => x.regions.length > 1);
  if (!parts.length) { toast({ text: 'Choose two or more clips on the same track to merge them.' }); return; }
  let next = before;
  const made: Id[] = [];
  for (const { t, regions } of parts) {
    const start = Math.min(...regions.map((r) => r.start));
    const duration = Math.max(...regions.map(regionEnd)) - start;
    const name = regions[0]!.name;
    let merged: AudioRegion | MidiRegion;
    if (t.kind === 'audio') {
      await loadSounds(regions);
      const bare: Track = { ...newTrack('audio', t.name), id: t.id, regions };
      const rendered = await renderProject({ ...before, tracks: [bare], groups: [], buses: [] }, audio, {
        start, end: start + duration, tail: 0, includeMaster: false,
      });
      const asset = await storeSound(newId(), name, rendered);
      next = { ...next, assets: { ...next.assets, [asset.id]: asset } };
      merged = newAudioRegion(asset.id, start, duration, name);
    } else {
      const notes = regions.filter((r) => !r.muted).flatMap((r) => (r.type === 'midi' ? regionNotes(r, { drums: t.kind === 'drums' }) : []));
      merged = newMidiRegion(start, duration, notes.map((n) => ({ ...n, start: n.start - start })), name);
    }
    next = replaceRegions(next, t.id, new Set(regions.map((r) => r.id)), merged);
    made.push(merged.id);
  }
  if (song() !== before) { toast({ text: 'The song changed while the clips were merging. Merge them again.' }); return; }
  edit('Merge clips', () => next);
  studio().selectRegions(made);
}

export function transposeSelection(semitones: number): void {
  if (nudgePoints(0, semitones > 0 ? (Math.abs(semitones) >= 12 ? 0.1 : 0.02) : (Math.abs(semitones) >= 12 ? -0.1 : -0.02))) return;
  const chosen = selectedRegions();
  if (!chosen.length) return;
  const tracks = new Set(chosen.map((r) => trackOf(song(), r.id)).filter((t) => t?.kind === 'drums').map((t) => t!.id));
  const fits = new Set(chosen.filter((r) => !tracks.has(trackOf(song(), r.id)!.id)).map((r) => r.id));
  if (fits.size) {
    edit('Transpose', (p) => mapRegions(p, fits, (r) => (
      r.type === 'midi' ? { ...r, notes: transpose(r.notes, semitones) } : { ...r, pitchShift: clamp(r.pitchShift + semitones, -24, 24) }
    )));
  }
}

export function quantizeSelection(): void {
  const { snap: division, pps } = useView.getState();
  const grid = divisionSeconds(song(), division === 'auto' ? '1/16' : division, pps);
  // The grid belongs to the song, so count from where the clip's content sits on the timeline.
  change('Quantize notes', (r) => {
    if (r.type !== 'midi') return r;
    const shift = contentOrigin(r);
    const notes = quantize(r.notes.map((n) => ({ ...n, start: n.start + shift })), grid);
    return { ...r, notes: notes.map((n) => ({ ...n, start: n.start - shift })) };
  });
}

/** Move the chosen clips or automation points one snap step, or clips one track. */
export function nudge(steps: number, tracks = 0): void {
  const seconds = steps * (gridSeconds(song()) || 0.01);
  if (tracks === 0 && nudgePoints(seconds, 0)) return;
  const ids = selectedIds();
  if (ids.size) edit('Move clip', (p) => moveRegions(p, ids, seconds, tracks), `nudge ${[...ids].join()}`);
}

/** Move the chosen clips or automation points by milliseconds, whatever the grid. Holding the key down goes on with the same undo step. */
export function nudgeMs(ms: number, held = false): void {
  if (nudgePoints(ms / 1000, 0, held)) return;
  const ids = selectedIds();
  if (!held) endGesture();
  if (ids.size) edit(clips(ids.size, 'Nudge'), (p) => moveRegions(p, ids, ms / 1000), 'nudge');
}

/** Seconds of sound behind a clip, when known. Notes have no such end. */
export function soundLength(r: Region): number | undefined {
  if (r.type !== 'audio') return undefined;
  const clip = audio.clip(r.assetId);
  return clip ? clip.length / clip.sampleRate : song().assets[r.assetId]?.duration;
}

/** Trim the chosen clips so that this one begins or ends at the playhead, and the others change by as much. */
export function trimToPlayhead(r: Region, edge: 'left' | 'right'): void {
  const at = transport.position();
  if (at <= r.start || at >= regionEnd(r)) { toast({ text: 'Move the playhead over the clip to trim it there.' }); return; }
  const ids = new Set([...selectedIds(), r.id]);
  edit(clips(ids.size, 'Trim'), (p) => trimTogether(p, ids, r.id, edge, at, soundLength));
}

/** Choose the next or previous clip on the track, for getting around without a mouse. */
export function stepClip(by: 1 | -1): void {
  const track = currentTrack() ?? song().tracks[0];
  if (!track) return;
  const order = [...track.regions].sort((a, b) => a.start - b.start);
  const i = order.findIndex((r) => selectedIds().has(r.id));
  const next = order[i < 0 ? (by > 0 ? 0 : order.length - 1) : clamp(i + by, 0, order.length - 1)];
  studio().selectRegions(next ? [next.id] : [], track.id);
}
export function stepTrack(by: 1 | -1): void {
  const { tracks } = song();
  const i = tracks.findIndex((t) => t.id === currentTrack()?.id);
  const next = tracks[clamp(i + by, 0, tracks.length - 1)];
  if (next) studio().selectTrack(next.id);
}

/** One empty bar on an instrument or drum track, at the bar under `time`. */
export function createClip(trackId: Id, time: number): void {
  const p = song();
  const bar = divisionSeconds(p, 'bar', 1);
  const region = newMidiRegion(Math.floor(time / bar + 1e-6) * bar, bar, [], findTrack(p, trackId)?.kind === 'drums' ? 'Beat' : 'Notes');
  edit('Add clip', (x) => replaceRegions(x, trackId, new Set(), region));
  studio().selectRegions([region.id], trackId);
  useView.setState({ dockTab: 'clip', dockOpen: true });
}

// --- Tracks ---------------------------------------------------------------------------------

const KIND_NAMES: Record<TrackKind, string> = { audio: 'Audio', instrument: 'Instrument', drums: 'Drums' };

/** `made` is what it has from the start. The second track of a name gets a number. Without `index` it goes last. */
export function createTrack(kind: TrackKind, name = KIND_NAMES[kind], made: Partial<Track> = {}, label = 'Add track', index?: number): Id {
  const p = song();
  const taken = new Set(p.tracks.map((t) => t.name));
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name} ${n}`;
  const track = { ...newTrack(kind, free, TRACK_COLORS[p.tracks.length % TRACK_COLORS.length]), ...made };
  if (kind !== 'audio' && !track.instrument) {
    const def = fallbackInstrument(kind);
    track.instrument = { id: def.id, params: defaultInstrumentParams(def) };
  }
  edit(label, (x) => addTrack(x, track, index));
  studio().selectTrack(track.id);
  return track.id;
}
/** A drum track with an empty beat at the playhead, chosen and ready to be filled. */
export function createDrums(name = 'Drums', instrument: Track['instrument'] = null): Id {
  const bar = barLength(song());
  const beat = newMidiRegion(Math.floor(transport.position() / bar + 1e-6) * bar, bar, [], 'Beat');
  const id = createTrack('drums', name, { regions: [beat], instrument });
  studio().selectRegions([beat.id], id);
  return id;
}
export function copyTrack(id = currentTrack()?.id): void {
  if (!id) return;
  edit('Duplicate track', (p) => duplicateTrack(p, id));
  const i = song().tracks.findIndex((t) => t.id === id);
  studio().selectTrack(song().tracks[i + 1]?.id ?? null);
}
export function deleteTrack(id = currentTrack()?.id): void {
  const track = id && findTrack(song(), id);
  if (!track) return;
  const before = song();
  const isLast = () => studio().past.at(-1)?.project === before;
  edit('Delete track', (p) => dropEmptyGroups(removeTracks(p, new Set([track.id]))));
  const { tracks } = song(), i = before.tracks.indexOf(track);
  if (!currentTrack()) studio().selectTrack((tracks[i] ?? tracks[i - 1])?.id ?? null);
  const dismiss = toast({ text: `Deleted ${track.name}.`, actions: [{ label: 'Undo', run: () => { if (isLast()) undo(); } }] });
  const off = useStudio.subscribe(() => { if (!isLast()) { off(); dismiss(); } });
}
export function changeTrack(label: string, id: Id, to: Partial<Track>, mergeKey?: string): void {
  edit(label, (p) => updateTrack(p, id, to), mergeKey);
}
export function toggleMute(id = currentTrack()?.id): void {
  const t = id && findTrack(song(), id);
  if (t) changeTrack(t.muted ? 'Unmute track' : 'Mute track', t.id, { muted: !t.muted });
}
export function toggleSolo(id = currentTrack()?.id): void {
  const t = id && findTrack(song(), id);
  if (t) changeTrack(t.solo ? 'Unsolo track' : 'Solo track', t.id, { solo: !t.solo });
}
export function createGroup(trackId: Id): void {
  const track = findTrack(song(), trackId);
  if (!track) return;
  edit('Group track', (p) => groupTracks(p, [trackId], { id: newId(), name: `Group ${p.groups.length + 1}`, color: track.color, collapsed: false }));
}

// --- Fader and pan, with their automation ---------------------------------------------------

/** Tracks whose fader and pan moves are written down while the song plays. */
const isArmed = (id: Id): boolean => useView.getState().armedAutomation.has(id);
export function toggleAutomationArm(id = currentTrack()?.id): void {
  const t = id && findTrack(song(), id);
  if (!t) return;
  const armed = new Set(useView.getState().armedAutomation);
  if (!armed.delete(t.id)) armed.add(t.id);
  useView.setState({ automation: armed.size > 0 || useView.getState().automation, armedAutomation: armed });
  toast({ text: armed.has(t.id) ? `Moves on ${t.name} are written as automation while the song plays.` : `Automation on ${t.name} is no longer armed.` });
}

const written = new Map<string, number>();
/** Write a control's move at the playhead, replacing what the lane held since the last one. True when it did. */
export function writeAutomation(trackId: Id, key: string, value: number, mergeKey: string): boolean {
  if (!isArmed(trackId) || !useTransportState.getState().playing) return false;
  const now = transport.position();
  const id = `${trackId} ${key}`;
  const last = written.get(id) ?? Infinity;
  const isGoingOn = now >= last && now - last < 1;
  // At most 20 points a second stay. In between, each move replaces the one before.
  if (!isGoingOn || now - last >= 0.05) written.set(id, now);
  edit('Write automation', (p) => {
    const track = findTrack(p, trackId);
    const points = track?.automation[key] ?? [];
    const kept = points.filter((pt) => (pt.time <= (isGoingOn ? last : now) && pt.time < now) || pt.time > now);
    if (!isGoingOn && track && now > 0.01) {
      // What was there before the move stays as it was, up to here.
      const time = now - 0.01;
      const before = automationAt(straightPoints(key, points), time) ?? lanesOf(p, track).find((l) => l.key === key)?.value;
      if (before !== undefined && !kept.some((pt) => pt.time > time && pt.time < now)) kept.push({ time, value: before });
    }
    return setAutomation(p, trackId, key, [...kept, { time: now, value }]);
  }, mergeKey);
  return true;
}
export function setVolume(id: Id, volume: number): void {
  writeAutomation(id, lane.volume, volume, `volume ${id}`);
  // Also while writing, so that the fader goes with the hand.
  changeTrack('Change volume', id, { volume }, `volume ${id}`);
}
export function setPan(id: Id, pan: number): void {
  writeAutomation(id, lane.pan, pan, `pan ${id}`);
  changeTrack('Change pan', id, { pan }, `pan ${id}`);
}

// --- Song -----------------------------------------------------------------------------------

/** Not while recording: taking back a tempo change would move the song under what is already recorded. */
const history = (step: 'undo' | 'redo') => (): void => {
  if (useTransportState.getState().recording) toast({ text: `You can ${step} when the recording is over.` });
  else studio()[step]();
};
export const undo = history('undo');
export const redo = history('redo');

/** A message with something to do about the last edit. It goes when the song changes again. */
export function offer(text: string, label: string, run: () => void): void {
  const after = song();
  const dismiss = toast({ text, actions: [{ label, run: () => { if (song() === after) run(); } }] });
  const off = useStudio.subscribe((s) => { if (s.project !== after) { off(); dismiss(); } });
}

/** A new tempo moves every clip, which would leave the one being recorded behind. */
export function changeTempo(to: number): void {
  const bpm = inRange(to);
  if (useTransportState.getState().recording) toast({ text: 'You can change the tempo when the recording is over.' });
  else {
    const from = gestureBase('tempo').bpm, stretch = useView.getState().stretchWithTempo;
    edit('Change tempo', (p) => setTempo(p, bpm, stretch), 'tempo');
    if (stretch || from === bpm || !hasOwnSpeed(song())) return;
    offer('Your recordings kept their speed.', 'Stretch them too', () => {
      // Goes on with the step of the new tempo.
      useStudio.setState({ mergeKey: 'tempo' });
      edit('Change tempo', () => setTempo(gestureBase('tempo'), bpm, 'own'), 'tempo');
      endGesture();
    });
  }
}
export function toggleLoop(): void {
  const p = song();
  if (!p.loop.enabled && selectedIds().size) edit('Loop clips', (x) => loopAround(x, selectedIds()));
  else edit(p.loop.enabled ? 'Turn loop off' : 'Turn loop on', (x) => ({ ...x, loop: { ...x.loop, enabled: !x.loop.enabled } }));
}
export function createMarker(time = transport.position()): Id {
  const id = newId();
  edit('Add marker', (p) => addMarker(p, { id, time: snap(time, gridSeconds(p)), name: `Marker ${p.markers.length + 1}` }));
  return id;
}

export const run = (job: Promise<unknown>): void => { job.catch(toastError); };

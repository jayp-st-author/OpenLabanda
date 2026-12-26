/** Edits the interface needs on top of `model/ops.ts`. Pure: a song in, a new song out. */
import type { Asset, AudioRegion, Id, Marker, Project, Region, Track, TrackGroup } from '../model/types.ts';
import {
  addRegion, clamp, editTrack, mapRegions, MIN_LENGTH, moveTrack, newId, phaseOf, regionEnd, renderToClips, trimEnd, trimStart, updateTrack, withFades, withLoop,
} from '../model/ops.ts';

// --- Clips ----------------------------------------------------------------------------------

export const allRegions = (p: Project): Region[] => p.tracks.flatMap((t) => t.regions);
export const trackOf = (p: Project, regionId: Id): Track | undefined => p.tracks.find((t) => t.regions.some((r) => r.id === regionId));

/** Seconds of its sound that a clip uses, before speed: [from, to]. */
export function usedContent(r: AudioRegion): [number, number] {
  return [r.offset, r.offset + (r.loopLength || r.duration) * r.playbackRate];
}

/** The stretches of its sound that are heard, in seconds of a sound of this length: less than `usedContent` when a clip is shorter than its repeat. */
export function heardContent(r: AudioRegion, contentLength: number): [number, number][] {
  const phase = phaseOf(r), end = phase + r.duration;
  const parts = !r.loopLength || end < r.loopLength + 1e-9 ? [[phase, end]]
    : r.duration >= r.loopLength ? [[0, r.loopLength]] : [[phase, r.loopLength], [0, end - r.loopLength]];
  return parts.map((part) => {
    const [a, b] = part.map((t) => r.offset + t * r.playbackRate) as [number, number];
    return r.reversed ? [contentLength - b, contentLength - a] : [a, b];
  });
}

/** Turn a clip's sound around in place, so the same stretch of sound is heard backwards. In a loop, each repeat is turned where it is. */
export function reverseRegion(r: Region, contentLength: number): Region {
  if (r.type !== 'audio') return r;
  const [, to] = usedContent(r);
  const phase = phaseOf(r), after = r.loopLength - phase - r.duration;
  const looped = withLoop(r, r.loopLength, after > 0 ? after : phase);
  return withFades({ ...looped, reversed: !r.reversed, offset: contentLength - to }, r.fadeOut, r.fadeIn, r.fadeOutCut, r.fadeInCut);
}

/** Trim an edge without running past the ends of the recording. Looped clips and notes have no such ends. At least `least` seconds stay, or what there was. */
export function trimWithin(r: Region, edge: 'left' | 'right', to: number, contentLength: number | undefined, least = 0): Region {
  const kept = Math.min(least, r.duration);
  const bounded = r.type === 'audio' && !r.loopLength && contentLength !== undefined;
  if (edge === 'left') {
    const earliest = bounded ? r.start - Math.max(0, r.offset) / r.playbackRate : 0;
    return trimStart(r, Math.max(Math.min(to, regionEnd(r) - kept), earliest));
  }
  const latest = bounded ? r.start + Math.max(r.duration, (contentLength - r.offset) / r.playbackRate) : Infinity;
  return trimEnd(r, Math.min(Math.max(to, r.start + kept), latest));
}

/** Trim an edge of one clip to `to`, and the same edge of all chosen clips by as much. Each stops at its own limit. */
export function trimTogether(p: Project, ids: ReadonlySet<Id>, id: Id, edge: 'left' | 'right', to: number, contentLength: (r: Region) => number | undefined, least = 0): Project {
  const led = allRegions(p).find((r) => r.id === id);
  if (!led) return p;
  const edgeOf = (r: Region) => (edge === 'left' ? r.start : regionEnd(r));
  const by = to - edgeOf(led);
  return mapRegions(p, ids, (r) => trimWithin(r, edge, r === led ? to : edgeOf(r) + by, contentLength(r), least));
}

/** Copied clips, with the sounds they need in a song that doesn't have them: their own, the one from before its noise was removed, and their other takes. */
export interface Clipboard { items: { region: Region; trackIndex: number; assets: Asset[] }[] }

export function copyRegions(p: Project, ids: ReadonlySet<Id>): Clipboard {
  const assetsOf = (r: Region) => (r.type === 'audio' ? [...new Set([r.assetId, originalId(p, r.assetId), ...takesOf(p, r).map((t) => t.assetId)])].flatMap((id) => p.assets[id] ?? []) : []);
  return {
    items: p.tracks.flatMap((t, trackIndex) => t.regions.filter((r) => ids.has(r.id)).map((region) => ({ region, trackIndex, assets: assetsOf(region) }))),
  };
}

const takes = (t: Track | undefined, r: Region): t is Track => !!t && (t.kind === 'audio') === (r.type === 'audio');

/** Paste with the first clip at `at`. The topmost copied track lands on the chosen track when every clip fits there. */
export function pasteRegions(p: Project, { items }: Clipboard, at: number, trackId: Id | null): { project: Project; ids: Set<Id> } {
  const ids = new Set<Id>();
  if (!items.length) return { project: p, ids };
  const first = Math.min(...items.map((i) => i.region.start));
  const top = Math.min(...items.map((i) => i.trackIndex));
  const chosen = p.tracks.findIndex((t) => t.id === trackId);
  const wanted = chosen < 0 ? 0 : chosen - top;
  const down = items.every((i) => takes(p.tracks[i.trackIndex + wanted], i.region)) ? wanted : 0;
  let project = p;
  for (const { region, trackIndex, assets } of items) {
    const track = p.tracks[trackIndex + down];
    if (!takes(track, region)) continue;
    const copy = { ...region, id: newId(), start: at + region.start - first };
    ids.add(copy.id);
    project = addRegion(project, track.id, copy);
    const missing = assets.filter((a) => !project.assets[a.id]);
    if (missing.length) project = { ...project, assets: { ...project.assets, ...Object.fromEntries(missing.map((a) => [a.id, a])) } };
  }
  return { project, ids };
}

/** Swap some clips of a track for one, such as their merged sound. */
export function replaceRegions(p: Project, trackId: Id, ids: ReadonlySet<Id>, region: Region): Project {
  return editTrack(p, trackId, (t) => ({ ...t, regions: [...t.regions.filter((r) => !ids.has(r.id)), region] }));
}

// --- Takes ----------------------------------------------------------------------------------
// Each take is its own sound, and the ids of takes that belong together share a stem, so the takes of a clip can
// always be found again. Rounds of a loop are `take-<recording>-<number>`. A recording made over an earlier one is
// `take-<earlier recording>-<number>-<recording>`, and the earlier one itself is the first take.
// What can be done with takes is in takes.ts.
// The sound of a take without its noise counts as that take, and isn't listed as another one.

const TAKE = /^take-([0-9a-f-]{36})-(\d+)(?:-[0-9a-f-]{36})?$/;
export const takeAssetId = (family: Id, number: number, recording?: Id): Id => `take-${family}-${number}${recording ? `-${recording}` : ''}`;

/** The sound that one without its noise was made from, and at which second of it that begins, while the song still has it. */
export function originalOf(p: Project, assetId: Id): { assetId: Id; at: number } | null {
  const cleaned = p.assets[assetId]?.cleaned;
  return cleaned && Object.hasOwn(p.assets, cleaned.assetId) ? cleaned : null;
}
/** The same for any sound: itself when it has its noise. */
export const originalId = (p: Project, assetId: Id): Id => originalOf(p, assetId)?.assetId ?? assetId;

/** The recording that a sound is a take of, and which one it is. Null for sounds that can't have takes. */
export function takeNumber(p: Project, assetId: Id): { family: Id; number: number } | null {
  assetId = originalId(p, assetId);
  const m = TAKE.exec(assetId);
  if (m) return { family: m[1]!, number: Number(m[2]) };
  return p.assets[assetId]?.takeAt === undefined ? null : { family: assetId, number: 1 };
}

/** All takes recorded so far, in order, when there are at least two. */
export function takesOf(p: Project, r: Region): { assetId: Id; number: number }[] {
  const family = r.type === 'audio' && takeNumber(p, r.assetId)?.family;
  if (!family) return [];
  const found = familyOf(p, family);
  return found.length > 1 ? found : [];
}
/** The takes of a recording, in order. */
export const familyOf = (p: Project, family: Id) => soundsOf(p, family).filter((t) => !originalOf(p, t.assetId));
/** The takes of a recording, and those of them without their noise. */
export function soundsOf(p: Project, family: Id): { assetId: Id; number: number }[] {
  return Object.keys(p.assets).flatMap((assetId) => {
    const take = takeNumber(p, assetId);
    return take?.family === family ? [{ assetId, number: take.number }] : [];
  }).sort((a, b) => a.number - b.number);
}

// --- Tracks and groups ----------------------------------------------------------------------

/** The tracks that an edit made leave Exact, as they were. */
export function switchedTracks(before: Project, after: Project): Track[] {
  return before.tracks.filter((t) => t.playback === 'exact' && after.tracks.some((x) => x.id === t.id && x.playback === 'editable'));
}

/** Put a track back as it was, or as ordinary clips of the original render. Everything else stays. */
export function restoreTrack(p: Project, before: Project, id: Id, as: 'exact' | 'clips'): Project {
  const source = as === 'clips' ? renderToClips(before, id) : before;
  const old = source.tracks.find((t) => t.id === id);
  return old ? updateTrack(p, id, () => old) : p;
}

export function groupTracks(p: Project, trackIds: readonly Id[], group: TrackGroup): Project {
  return { ...p, groups: [...p.groups, group], tracks: p.tracks.map((t) => (trackIds.includes(t.id) ? { ...t, groupId: group.id } : t)) };
}

export function setGroup(p: Project, trackId: Id, groupId: Id | null): Project {
  return dropEmptyGroups(updateTrack(p, trackId, { groupId }));
}

export const updateGroup = (p: Project, id: Id, change: Partial<TrackGroup>): Project => (
  { ...p, groups: p.groups.map((g) => (g.id === id ? { ...g, ...change } : g)) }
);

export const ungroup = (p: Project, id: Id): Project => (
  { ...p, groups: p.groups.filter((g) => g.id !== id), tracks: p.tracks.map((t) => (t.groupId === id ? { ...t, groupId: null } : t)) }
);

export function dropEmptyGroups(p: Project): Project {
  const groups = p.groups.filter((g) => p.tracks.some((t) => t.groupId === g.id));
  return groups.length === p.groups.length ? p : { ...p, groups };
}

/** A group has no fader of its own: it shows its loudest track, and moving it moves them all by the same amount of dB. */
export const groupVolume = (tracks: readonly Track[]): number => Math.max(0, ...tracks.map((t) => t.volume));

export function setGroupVolume(p: Project, groupId: Id, from: readonly Track[], volume: number): Project {
  const loudest = groupVolume(from);
  const start = new Map(from.map((t) => [t.id, t.volume]));
  return {
    ...p,
    tracks: p.tracks.map((t) => (t.groupId !== groupId ? t : {
      ...t, volume: clamp(loudest > 0 ? (start.get(t.id) ?? t.volume) * volume / loudest : volume, 0, 2),
    })),
  };
}

/** Drop a track before another one (or last), joining the group it lands in. */
export function dropTrack(p: Project, id: Id, beforeId: Id | null, groupId: Id | null): Project {
  const rest = p.tracks.filter((t) => t.id !== id);
  const index = beforeId === null ? rest.length : rest.findIndex((t) => t.id === beforeId);
  if (index < 0 || beforeId === id) return p;
  if (p.tracks[index]?.id === id && p.tracks[index].groupId === groupId) return p;
  return setGroup(moveTrack(p, id, index), id, groupId);
}

// --- Song -----------------------------------------------------------------------------------

export const addMarker = (p: Project, marker: Marker): Project => (
  { ...p, markers: [...p.markers, marker].sort((a, b) => a.time - b.time) }
);
export const updateMarker = (p: Project, id: Id, change: Partial<Marker>): Project => (
  { ...p, markers: p.markers.map((m) => (m.id === id ? { ...m, ...change } : m)).sort((a, b) => a.time - b.time) }
);
export const removeMarker = (p: Project, id: Id): Project => ({ ...p, markers: p.markers.filter((m) => m.id !== id) });

export function setLoopRange(p: Project, a: number, b: number): Project {
  const [start, end] = [Math.max(0, Math.min(a, b)), Math.max(a, b)];
  return end - start < MIN_LENGTH ? p : { ...p, loop: { start, end, enabled: true } };
}

export function loopAround(p: Project, ids: ReadonlySet<Id>): Project {
  const chosen = allRegions(p).filter((r) => ids.has(r.id));
  return chosen.length ? setLoopRange(p, Math.min(...chosen.map((r) => r.start)), Math.max(...chosen.map(regionEnd))) : p;
}

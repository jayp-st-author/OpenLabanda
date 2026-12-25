/**
 * Edits. Every function takes a project and returns a new one, sharing whatever didn't change.
 * Nothing here knows about sound or the screen.
 */
import type {
  AudioRegion, AutomationPoint, Effect, ExactMix, Id, Mastering, MidiRegion, Note, Project, Region, Track, TrackKind,
} from './types.ts';
import { lane } from './types.ts';

export const newId = (): Id => crypto.randomUUID();

/** Shortest region or note an edit may leave behind. */
export const MIN_LENGTH = 0.005;

/** Shortest repeat of a looping clip. With shorter ones, drawing and playing would never be done. */
export const MIN_LOOP = 0.01;
const loopOf = (seconds: number): number => (seconds >= MIN_LOOP ? seconds : 0);

export const TRACK_COLORS = [
  '#ffb000', '#3fb8a9', '#e8734a', '#9db55c', '#d98cb3', '#6fa8dc', '#c9a27a', '#a65fd0',
] as const;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const beatLength = (p: Project): number => 60 / p.bpm;
/** Tempo counts quarter notes, so a bar of 6/8 lasts three beats. */
export const barLength = (p: Project): number => (p.timeSignature[0] * 4 / p.timeSignature[1]) * beatLength(p);
export const regionEnd = (r: Region): number => r.start + r.duration;
const rateOf = (r: Region): number => (r.type === 'audio' ? r.playbackRate : 1);

export function newProject(name = 'Untitled song'): Project {
  return {
    format: 'openlab-project', version: 1, id: newId(), name, bpm: 120, timeSignature: [4, 4], key: null,
    masterVolume: 1, mastering: null, tracks: [], groups: [], buses: [], markers: [],
    loop: { start: 0, end: 8, enabled: false }, notes: '', assets: {},
  };
}

export function newTrack(kind: TrackKind, name: string, color: string = TRACK_COLORS[0]): Track {
  return {
    id: newId(), name, kind, color, volume: 1, pan: 0, muted: false, solo: false, groupId: null, regions: [],
    instrument: null, autoPitch: null, effects: [], fxMix: 1, sends: [], automation: {}, playback: 'editable', exact: null,
  };
}

export const newMastering = (preset: string, intensity = 0.5): Mastering => (
  { preset, intensity, bypass: false, input: 1, low: 0, mid: 0, high: 0 }
);

const regionBase = (start: number, duration: number, name: string) => ({
  id: newId(), name, start, duration, offset: 0, loopLength: 0, gain: 1, fadeIn: 0, fadeOut: 0, muted: false,
});

export function newAudioRegion(assetId: Id, start: number, duration: number, name: string): AudioRegion {
  return { ...regionBase(start, duration, name), type: 'audio', assetId, playbackRate: 1, pitchShift: 0, preservePitch: true, reversed: false };
}

export function newMidiRegion(start: number, duration: number, notes: Note[] = [], name = 'Notes'): MidiRegion {
  return { ...regionBase(start, duration, name), type: 'midi', notes: sortNotes(notes) };
}

// --- Tracks ---------------------------------------------------------------------------------

export const findTrack = (p: Project, id: Id): Track | undefined => p.tracks.find((t) => t.id === id);

export function updateTrack(p: Project, id: Id, change: Partial<Track> | ((t: Track) => Track)): Project {
  return {
    ...p,
    tracks: p.tracks.map((t) => (t.id !== id ? t : typeof change === 'function' ? change(t) : { ...t, ...change })),
  };
}

export const isFrozen = (t: Track): boolean => t.playback === 'exact' && t.exact?.before !== undefined;

export const isOn = (e: Effect): boolean => !e.bypass;
/**
 * The effects that are in the original app's render of a track, and those turned on since, which play on top of it.
 * Null when nothing can: all of them were in it as far as anyone knows, or its own no longer come first, as after
 * another chain was chosen in Editable. The render then plays by itself.
 */
export function layers(t: Track): { inside: Effect[]; added: Effect[] } | null {
  const ids = t.playback === 'exact' && !isFrozen(t) ? t.exact?.fx : undefined;
  if (!ids) return null;
  const on = t.effects.filter(isOn);
  const [inside, added] = [t.effects.filter((e) => ids.includes(e.id)), t.effects.filter((e) => !ids.includes(e.id))];
  // One wet/dry mix for all of them would have to reach into the render.
  const fits = ids.every((id, i) => on[i]?.id === id) && !(ids.length && added.some(isOn) && (t.fxMix !== 1 || t.automation[lane.fxMix]?.length));
  return fits ? { inside, added } : null;
}
/** Those that play on top of the render. */
export const addedTo = (t: Track): Effect[] => layers(t)?.added ?? [];
/** Whether the wet/dry mix of its effects is that of the added ones, because the render has none. */
export const mixesAdded = (t: Track): boolean => addedTo(t).length > 0 && !t.exact!.fx!.length;

/** The original app's render, also while the track plays a frozen sound of ours. */
export const renderOf = ({ exact }: Track): Id | null => exact && (exact.before === undefined ? exact.assetId : exact.before);

const thaws = new WeakMap<Track, Track>();
/** The track as it was before it was frozen, or the very same one when it isn't. */
export function thawed(t: Track): Track {
  if (!isFrozen(t)) return t;
  let out = thaws.get(t);
  if (!out) {
    const { assetId: _frozen, of: _of, before, ...known } = t.exact!;
    thaws.set(t, out = { ...t, playback: 'editable', exact: before ? { ...known, assetId: before } : null });
  }
  return out;
}

/** Unfreeze tracks and let go of their frozen sounds, which are large. Undo brings them back. */
export function thaw(p: Project, which: (t: Track) => boolean = () => true): Project {
  const tracks = p.tracks.map((t) => (which(t) ? thawed(t) : t));
  const were = p.tracks.filter((t, i) => t !== tracks[i]).map((t) => t.exact!.assetId);
  if (!were.length) return p;
  // A copy of the track may still play the same sound.
  const gone = new Set(were.filter((id) => !tracks.some((t) => t.exact?.assetId === id)));
  return { ...p, tracks, assets: Object.fromEntries(Object.entries(p.assets).filter(([id]) => !gone.has(id))) };
}

/** Rough work of comparing clips, every repeat counted. */
export const clipWork = (regions: readonly Region[]): number => regions.reduce((n, r) => (
  n + (r.loopLength ? Math.ceil(r.duration / r.loopLength) : 1) * (4 + (r.type === 'midi' ? r.notes.length : r.pitchEdits?.length ?? 0))
), 0);
/** What a track remembers travels to others in one message, which has to stay below a megabyte, and is compared while clips are dragged. */
export const MOST_MADE = 8000;
/**
 * Every render with the clips and effects it was made from, so that it can go on beside edited clips and under new
 * effects. From the moment a song is opened, or undoing the first edit could forget them while someone else's edits stay.
 */
export function withOriginals(p: Project): Project {
  const tracks = p.tracks.map((t) => atTempo(remembering(p, t), p.bpm));
  return tracks.every((t, i) => t === p.tracks[i]) ? p : { ...p, tracks };
}
/** Whether nobody has edited an imported song. Its name doesn't count, nor does BandLab's sound, which is measured when it is opened. */
export function isAsImported(p: Project): boolean {
  const { exactMix } = p;
  if (!exactMix?.untouched) return false;
  const content = (song: Project) => {
    const { exactMix: _, name: __, assets, ...rest } = withOriginals({ ...song, exactMix });
    return JSON.stringify([rest, Object.keys(assets).filter((id) => id !== exactMix.rest?.assetId)]);
  };
  return content(p) === content(exactMix.untouched);
}
/** Notes whether the song has another tempo than the track's render. */
export function atTempo(t: Track, bpm: number): Track {
  if (!t.exact?.made) return t;
  const { tempo, ...exact } = t.exact;
  const next = bpm === t.exact.made.bpm ? undefined : bpm;
  return tempo === next ? t : { ...t, exact: next ? { ...exact, tempo: next } : exact };
}
function remembering(p: Project, t: Track): Track {
  const { untouched } = p.exactMix ?? {};
  if (!t.exact || (t.exact.made && t.exact.fx)) return t;
  const { exact } = t;
  const render = renderOf(t);
  const old = render === null ? undefined : untouched?.tracks.find((x) => x.id === t.id && x.exact?.assetId === render);
  const plays = t.playback === 'exact' && !isFrozen(t);
  const whose = plays ? t : old;
  // Until now, a track could only have other effects than its render when it had been set back to Exact. They weren't heard then, and still aren't.
  const next = exact.fx || !whose ? t : { ...t, exact: { ...exact, fx: whose.effects.filter(isOn).map((e) => e.id) } };
  if (exact.made) return next;
  // Before renders knew their clips, a track could be edited and set back to Exact. It then plays all of the render, and the next edit makes it editable.
  if (plays && old && JSON.stringify(old.regions) !== JSON.stringify(t.regions)) return next;
  return whose && clipWork(whose.regions) < MOST_MADE ? { ...next, exact: { ...next.exact!, made: { bpm: plays ? p.bpm : untouched!.bpm, regions: whose.regions } } } : next;
}
/** Effects whose timing follows the song unless they are told otherwise. */
const ON_BEATS = new Set(['pump', 'chopper', 'reverser', 'wide-delay', 'ping-pong-delay']);
/** Whether its timing follows the song. Effects with a choice name the setting that counts in one that ends in `UnitSelection`; seconds are numbers. */
export function onBeats({ type, params }: Effect): boolean {
  const choices = Object.entries(params).filter(([key]) => key.endsWith('UnitSelection'));
  return choices.length ? choices.some(([, value]) => typeof params[String(value)] !== 'number') : ON_BEATS.has(type);
}
/**
 * Whether the original app's render goes with a tempo. At another one its clips and notes are elsewhere, where they
 * play what the render has of them. That only works if nothing in it is in time with the song.
 */
export function fitsTempo(t: Track, bpm: number): boolean {
  const { made, fx } = t.exact ?? {};
  if (!made || made.bpm === bpm) return true;
  const inside = t.effects.filter((e) => (fx ? fx.includes(e.id) : isOn(e)));
  return !inside.some((e) => onBeats(e) || Object.entries(t.automation).some(([key, points]) => points.length && (key === lane.fxMix || key.startsWith(lane.effect(e.id, '')))));
}

/** Switch between the original app's render and our own sound of a track. */
export const setPlayback = (p: Project, id: Id, playback: Track['playback']): Project => (
  updateTrack(p, id, (t) => (t.playback === playback || (playback === 'exact' && !(t.exact && fitsTempo(t, p.bpm))) ? t : { ...t, playback }))
);

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Whether a render of the track as it was still has everything up to the effects added since, but for its clips. */
function fits(was: Track, now: Track): boolean {
  if (now.kind !== was.kind || now.instrument !== was.instrument || now.autoPitch !== was.autoPitch) return false;
  if (now.effects === was.effects && now.fxMix === was.fxMix && now.automation === was.automation) return true;
  const [before, after] = [layers(was), layers(now)];
  if (!before || !after) return false;
  const own = before.inside;
  return !own.length || (same(own, after.inside) && now.fxMix === was.fxMix && Object.keys({ ...was.automation, ...now.automation }).every((key) => (
    !(key === lane.fxMix || own.some((e) => key.startsWith(lane.effect(e.id, '')))) || same(was.automation[key] ?? [], now.automation[key] ?? [])
  )));
}

/**
 * For changes to what a track is made of. A finished render of it goes on beside changes to its regions and under
 * effects added after its own, as far as it still fits, and steps aside for all others.
 */
export function editTrack(p: Project, id: Id, change: (t: Track) => Track): Project {
  let changed = false;
  const next = updateTrack(p, id, (t) => {
    const to = change(t);
    changed = to !== t;
    if (t.exact?.left && changed && to.exact === t.exact && !fits({ ...t, playback: 'exact' }, { ...to, playback: 'exact' })) {
      const { left: _, ...exact } = t.exact;
      return { ...to, exact };
    }
    if (!changed || t.playback === 'editable' || to.playback === 'editable' || isFrozen(t)) return to;
    return fits(t, to) && (to.regions === t.regions || t.exact?.made) ? to : { ...to, playback: 'editable' };
  });
  return changed ? thaw(next, (t) => t.id === id) : next;
}

/** The track as it sounds before its fader, by itself. */
export function beforeFader(t: Track): Track {
  const mixing = (key: string) => key === lane.volume || key === lane.pan || key.startsWith(lane.send(''));
  return {
    ...t, volume: 1, pan: 0, sends: [], muted: false, solo: false,
    automation: Object.fromEntries(Object.entries(t.automation).filter(([key]) => !mixing(key))),
  };
}

/** Only this track, and only what reaches its fader. */
export const alone = (p: Project, t: Track): Project => (
  { ...p, tracks: [beforeFader(t)], groups: [], buses: [], exactMix: null, mastering: null, masterVolume: 1 }
);
/** Muted tracks are silent, soloed ones too. */
export const isAudible = (p: Project, t: Track): boolean => !t.muted && (t.solo || !p.tracks.some((x) => x.solo));
/** Stands for everything a frozen sound of this track is made from, the tempo too. */
export const fingerprint = (p: Project, t: Track): string => soundSignature(alone(p, t));

export function addTrack(p: Project, track: Track, index = p.tracks.length): Project {
  return { ...p, tracks: p.tracks.toSpliced(index, 0, track) };
}

export function removeTracks(p: Project, ids: ReadonlySet<Id>): Project {
  return { ...p, tracks: p.tracks.filter((t) => !ids.has(t.id)) };
}

export function moveTrack(p: Project, id: Id, index: number): Project {
  const track = findTrack(p, id);
  return track ? { ...p, tracks: p.tracks.filter((t) => t !== track).toSpliced(index, 0, track) } : p;
}

export function duplicateTrack(p: Project, id: Id): Project {
  const i = p.tracks.findIndex((t) => t.id === id);
  const t = p.tracks[i];
  if (!t) return p;
  const effects = t.effects.map((e) => ({ ...e, id: newId() }));
  const automation = Object.fromEntries(Object.entries(t.automation).map(([key, points]) => {
    const at = t.effects.findIndex((e) => key.startsWith(`fx:${e.id}:`));
    return [at < 0 ? key : key.replace(t.effects[at]!.id, effects[at]!.id), points];
  }));
  const copy: Track = {
    ...t, id: newId(), name: `${t.name} copy`, solo: false, effects, automation,
    regions: t.regions.map((r) => ({ ...r, id: newId() })),
  };
  const fx = t.exact?.fx?.map((id) => effects[t.effects.findIndex((e) => e.id === id)]?.id ?? id);
  if (fx) copy.exact = { ...t.exact!, fx };
  // Its frozen sound still fits, but the new ids count in the fingerprint.
  return addTrack(p, isFrozen(t) ? { ...copy, exact: { ...copy.exact!, of: fingerprint(p, copy) } } : copy, i + 1);
}

/**
 * Keep the original app's sound but make it editable as plain audio: the render becomes clips, cut
 * where the original clips began. Cuts are seamless, so nothing changes until a clip is moved.
 * Effects that were added to the render stay.
 */
export function renderToClips(p: Project, id: Id): Project {
  return updateTrack(p, id, (t) => {
    if (!t.exact) return t;
    const { assetId } = t.exact;
    const { exact: render } = thawed(t);
    const ends = t.regions.map(regionEnd);
    const length = p.assets[assetId]?.duration ?? Math.max(0, ...ends);
    const starts = t.regions.map((r) => r.start).filter((s) => s > 0 && s < length);
    const cuts = [...new Set([0, ...starts, length])].sort((a, b) => a - b);
    const nameAt = (s: number) => t.regions.find((r) => r.start === s)?.name ?? t.name;
    const regions = cuts.slice(0, -1).map((s, i): AudioRegion => (
      { ...newAudioRegion(assetId, s, cuts[i + 1]! - s, nameAt(s)), offset: s }
    ));
    const effects = addedTo(t);
    const mixed = mixesAdded(t);
    const automation = Object.fromEntries(Object.entries(t.automation).filter(([k]) => (
      k === lane.fxMix ? mixed : !k.startsWith('fx:') || effects.some((e) => k.startsWith(lane.effect(e.id, '')))
    )));
    return { ...t, kind: 'audio', instrument: null, autoPitch: null, effects, fxMix: mixed ? t.fxMix : 1, automation, regions, playback: 'editable', exact: render && { assetId: render.assetId, ...(render.fx && { fx: [] }) } };
  });
}

// --- Regions --------------------------------------------------------------------------------

/** Replace each chosen region with whatever `change` returns, wherever it is. */
export function mapRegions(p: Project, ids: ReadonlySet<Id>, change: (r: Region, t: Track) => Region | Region[]): Project {
  let next = p;
  for (const t of p.tracks) {
    if (!t.regions.some((r) => ids.has(r.id))) continue;
    next = editTrack(next, t.id, (x) => ({ ...x, regions: x.regions.flatMap((r) => (ids.has(r.id) ? change(r, x) : r)) }));
  }
  return next;
}

export function addRegion(p: Project, trackId: Id, region: Region): Project {
  return editTrack(p, trackId, (t) => ({ ...t, regions: [...t.regions, region] }));
}

export const removeRegions = (p: Project, ids: ReadonlySet<Id>): Project => mapRegions(p, ids, () => []);

/** The part of a region between two timeline positions, sounding exactly as it did inside the whole. */
export function sliceRegion(r: Region, from: number, to: number): Region[] {
  const a = Math.max(from, r.start);
  const b = Math.min(to, regionEnd(r));
  if (b - a < MIN_LENGTH) return [];
  const piece = (start: number, end: number, offset: number, loopLength: number): Region => ({
    ...r, id: newId(), start, duration: end - start, offset, loopLength, fadeIn: 0, fadeOut: 0,
  });
  let out: Region[];
  const into = a - r.start;
  if (r.loopLength > 0) {
    let repeat = Math.floor(into / r.loopLength + 1e-9);
    let phase = into - repeat * r.loopLength;
    if (phase < 1e-9) phase = 0;
    // Starting mid-repeat: that partial repeat becomes its own piece, the rest keeps looping.
    const partialEnd = phase ? Math.min(b, r.start + ++repeat * r.loopLength) : a;
    out = [];
    if (partialEnd - a >= MIN_LENGTH) out.push(piece(a, partialEnd, r.offset + phase * rateOf(r), 0));
    if (b - partialEnd >= MIN_LENGTH) out.push(piece(partialEnd, b, r.offset, r.loopLength));
  } else {
    out = [piece(a, b, r.offset + into * rateOf(r), 0)];
  }
  const first = out[0];
  const last = out.at(-1);
  if (first && a === r.start) first.fadeIn = Math.min(r.fadeIn, first.duration);
  if (last && b === regionEnd(r)) last.fadeOut = Math.min(r.fadeOut, last.duration);
  return out;
}

export function splitRegions(p: Project, ids: ReadonlySet<Id>, at: number): Project {
  const hit = new Set(p.tracks.flatMap((t) => t.regions)
    .filter((r) => ids.has(r.id) && at - r.start >= MIN_LENGTH && regionEnd(r) - at >= MIN_LENGTH).map((r) => r.id));
  return mapRegions(p, hit, (r) => {
    const left = sliceRegion(r, r.start, at);
    if (left[0]) left[0].id = r.id;
    return [...left, ...sliceRegion(r, at, regionEnd(r))];
  });
}

/** Move regions together in time and across tracks. Nothing goes before zero or onto the wrong kind of track. */
export function moveRegions(p: Project, ids: ReadonlySet<Id>, seconds: number, tracksDown = 0): Project {
  const chosen = p.tracks.flatMap((t, i) => t.regions.filter((r) => ids.has(r.id)).map((r) => ({ r, i })));
  if (!chosen.length) return p;
  const dt = Math.max(seconds, -Math.min(...chosen.map(({ r }) => r.start)));
  const fits = ({ r, i }: { r: Region; i: number }) => {
    const to = p.tracks[i + tracksDown];
    return !!to && (r.type === 'audio') === (to.kind === 'audio');
  };
  const dy = chosen.every(fits) ? tracksDown : 0;
  if (!dt && !dy) return p;
  if (!dy) return mapRegions(p, ids, (r) => ({ ...r, start: r.start + dt }));
  let next = removeRegions(p, ids);
  for (const { r, i } of chosen) next = addRegion(next, p.tracks[i + dy]!.id, { ...r, start: r.start + dt });
  return next;
}

/** Copy regions to a new position, keeping their spacing. Returns the new ids so they can be selected. */
export function duplicateRegions(p: Project, ids: ReadonlySet<Id>, seconds?: number): { project: Project; ids: Set<Id> } {
  const chosen = p.tracks.flatMap((t) => t.regions).filter((r) => ids.has(r.id));
  const made = new Set<Id>();
  if (!chosen.length) return { project: p, ids: made };
  const dt = seconds ?? Math.max(...chosen.map(regionEnd)) - Math.min(...chosen.map((r) => r.start));
  const project = mapRegions(p, ids, (r) => {
    const copy = { ...r, id: newId(), start: Math.max(0, r.start + dt) };
    made.add(copy.id);
    return [r, copy];
  });
  return { project, ids: made };
}

/** Drag a region's left edge. The sound stays where it is on the timeline. */
export function trimStart(r: Region, to: number): Region {
  const end = regionEnd(r);
  const start = clamp(to, 0, end - MIN_LENGTH);
  const offset = r.offset + (start - r.start) * rateOf(r);
  const duration = end - start;
  // A looped region begins its first repeat at the new edge.
  return { ...r, start, duration, offset: r.loopLength ? r.offset : offset, fadeIn: Math.min(r.fadeIn, duration), fadeOut: Math.min(r.fadeOut, duration) };
}

export function trimEnd(r: Region, to: number): Region {
  const duration = Math.max(MIN_LENGTH, to - r.start);
  return { ...r, duration, fadeIn: Math.min(r.fadeIn, duration), fadeOut: Math.min(r.fadeOut, duration) };
}

/** Drag the loop handle: repeat what the region holds now until `to`. */
export function loopTo(r: Region, to: number): Region {
  const loopLength = loopOf(r.loopLength || r.duration);
  const duration = Math.max(MIN_LENGTH, to - r.start);
  return { ...r, duration, loopLength: duration > loopLength + 1e-9 ? loopLength : 0 };
}

/** Change length by changing speed. */
export function stretchTo(r: Region, duration: number): Region {
  const length = Math.max(MIN_LENGTH, duration);
  const k = length / r.duration;
  const common = { duration: length, loopLength: loopOf(r.loopLength * k), fadeIn: r.fadeIn * k, fadeOut: r.fadeOut * k };
  return r.type === 'audio'
    ? { ...r, ...common, playbackRate: r.playbackRate / k }
    : { ...r, ...common, offset: r.offset * k, notes: scaleNotes(r.notes, k) };
}

// --- Notes ----------------------------------------------------------------------------------

export const sortNotes = (notes: readonly Note[]): Note[] => [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
const scaleNotes = (notes: Note[], k: number): Note[] => notes.map((n) => ({ ...n, start: n.start * k, duration: n.duration * k }));

export function setNotes(p: Project, regionId: Id, notes: Note[]): Project {
  return mapRegions(p, new Set([regionId]), (r) => (r.type === 'midi' ? { ...r, notes: sortNotes(notes) } : r));
}

/** Pull notes toward a grid. `strength` 0..1; `swing` 0..1 delays every second grid step by up to a third of it. */
export function quantize(notes: Note[], grid: number, strength = 1, swing = 0): Note[] {
  return notes.map((n) => {
    const step = Math.round(n.start / grid);
    const target = (step + (step % 2 ? swing / 3 : 0)) * grid;
    return { ...n, start: Math.max(0, n.start + (target - n.start) * strength) };
  });
}

export function humanize(notes: Note[], seconds: number, velocity: number, random: () => number = Math.random): Note[] {
  const wobble = () => random() * 2 - 1;
  return notes.map((n) => ({
    ...n, start: Math.max(0, n.start + wobble() * seconds), velocity: clamp(n.velocity + wobble() * velocity, 0.01, 1),
  }));
}

/** Stretch each note to meet the next one. Notes of a chord stay together. */
export function legato(notes: Note[]): Note[] {
  const starts = [...new Set(notes.map((n) => n.start))].sort((a, b) => a - b);
  return notes.map((n) => {
    const next = starts.find((s) => s > n.start + MIN_LENGTH);
    return next === undefined ? n : { ...n, duration: next - n.start };
  });
}

export const transpose = (notes: Note[], semitones: number): Note[] => (
  notes.map((n) => ({ ...n, pitch: clamp(n.pitch + semitones, 0, 127) }))
);

// --- Effects and automation -----------------------------------------------------------------

export const addEffect = (p: Project, trackId: Id, effect: Effect, index?: number): Project => (
  editTrack(p, trackId, (t) => ({ ...t, effects: t.effects.toSpliced(index ?? t.effects.length, 0, effect) }))
);

export const updateEffect = (p: Project, trackId: Id, effectId: Id, change: Partial<Effect>): Project => (
  editTrack(p, trackId, (t) => ({ ...t, effects: t.effects.map((e) => (e.id === effectId ? { ...e, ...change } : e)) }))
);

export const removeEffect = (p: Project, trackId: Id, effectId: Id): Project => (
  editTrack(p, trackId, (t) => ({
    ...t,
    effects: t.effects.filter((e) => e.id !== effectId),
    automation: Object.fromEntries(Object.entries(t.automation).filter(([k]) => !k.startsWith(`fx:${effectId}:`))),
  }))
);

export function moveEffect(p: Project, trackId: Id, effectId: Id, index: number): Project {
  return editTrack(p, trackId, (t) => {
    const e = t.effects.find((x) => x.id === effectId);
    return e ? { ...t, effects: t.effects.filter((x) => x !== e).toSpliced(index, 0, e) } : t;
  });
}

export function setAutomation(p: Project, trackId: Id, key: string, points: AutomationPoint[]): Project {
  const change = (t: Track): Track => {
    const { [key]: _old, ...rest } = t.automation;
    return { ...t, automation: points.length ? { ...rest, [key]: [...points].sort((a, b) => a.time - b.time) } : rest };
  };
  // Fader, pan and sends also shape the original render; settings of its own effects are baked into it.
  return key.startsWith('fx') ? editTrack(p, trackId, change) : updateTrack(p, trackId, change);
}

const curves = new WeakMap<readonly AutomationPoint[], AutomationPoint[]>();

/**
 * The points of a lane with a straight line from each to the next. Volume and sends don't move straight: like in
 * BandLab it is the fader that moves evenly, and its gain is its place squared. So those get points in between.
 */
export function straightPoints(key: string, points: AutomationPoint[]): AutomationPoint[] {
  if (key !== lane.volume && !key.startsWith(lane.send(''))) return points;
  let out = curves.get(points);
  if (!out) {
    out = points.flatMap((b, i) => {
      const a = points[i - 1];
      if (!a) return [b];
      const [from, to] = [Math.sqrt(a.value), Math.sqrt(b.value)];
      // Steps this small stay within 1e-5 of the curve; ones shorter than 0.1 ms make no difference.
      const n = Math.max(1, Math.ceil(Math.min(Math.abs(to - from) / 0.006, (b.time - a.time) * 10_000)));
      return Array.from({ length: n }, (_, k) => {
        const u = (k + 1) / n;
        return u === 1 ? b : { time: a.time + (b.time - a.time) * u, value: (from + (to - from) * u) ** 2 };
      });
    });
    curves.set(points, out);
  }
  return out;
}

/** Value of a lane at a time, from its straight points. The engine must agree with this. */
export function automationAt(points: readonly AutomationPoint[], time: number): number | undefined {
  const i = points.findIndex((pt) => pt.time > time);
  if (i === 0 || !points.length) return points[0]?.value;
  const a = points.at(i < 0 ? -1 : i - 1)!;
  const b = points[i];
  return i < 0 || !b ? a.value : a.value + (b.value - a.value) * ((time - a.time) / (b.time - a.time));
}

// --- Song -----------------------------------------------------------------------------------

/** With every number that is `old`'s but for its last digits replaced by it. */
function settled<T>(now: T, old: unknown): T {
  if (typeof now === 'number') return typeof old === 'number' && Math.abs(now - old) < 1e-6 ? old as T : now;
  if (typeof now !== 'object' || now === null || typeof old !== 'object' || old === null) return now;
  const from = old as Record<string, unknown>;
  if (Array.isArray(now)) return now.map((x, i) => settled(x, from[i])) as T;
  return Object.fromEntries(Object.entries(now).map(([key, x]) => [key, settled(x, from[key])])) as T;
}

/** The render steps aside where it doesn't fit a tempo, and is back when it does. */
function playbackAt(t: Track, bpm: number, stretchAudio: boolean): Partial<Track> {
  if (!t.exact || (t.playback === 'editable' && !t.exact.left)) return { playback: 'editable' };
  const { left: _, ...exact } = t.exact;
  const { made } = exact;
  const fits = !!made && fitsTempo(t, bpm) && (bpm === made.bpm || !stretchAudio || t.regions.every((r) => r.type === 'midi'));
  return fits ? { playback: 'exact', exact } : { playback: 'editable', exact: { ...exact, left: true } };
}

/**
 * Change the tempo and keep everything on its beat. Notes follow. Audio keeps its speed unless
 * `stretchAudio` is set. Tracks whose finished render doesn't fit are editable for as long as that is so.
 */
export function setTempo(p: Project, bpm: number, stretchAudio = false): Project {
  const k = p.bpm / bpm;
  if (k === 1) return p;
  p = thaw(p);
  const scaleRegion = (r: Region): Region => {
    const moved = { ...r, start: r.start * k };
    return r.type === 'midi' || stretchAudio ? stretchTo(moved, r.duration * k) : moved;
  };
  // Back at the tempo a song was imported at, its times are what they were to the last digit, and its finished mix fits again.
  const { untouched } = p.exactMix ?? {};
  const old = new Map(untouched?.bpm === bpm ? untouched.tracks.map((t) => [t.id, t]) : []);
  return {
    ...p,
    bpm,
    loop: { ...p.loop, start: p.loop.start * k, end: p.loop.end * k },
    markers: p.markers.map((m) => ({ ...m, time: m.time * k })),
    tracks: p.tracks.map((t) => atTempo({
      ...t,
      ...playbackAt(t, bpm, stretchAudio),
      regions: t.regions.map((r) => settled(scaleRegion(r), old.get(t.id)?.regions.find((x) => x.id === r.id))),
      ...(t.sparePatterns && { sparePatterns: t.sparePatterns.map((r) => ({ ...r, duration: r.duration * k, notes: scaleNotes(r.notes, k) })) }),
      automation: Object.fromEntries(Object.entries(t.automation).map(([key, pts]) => [key, settled(pts.map((pt) => ({ ...pt, time: pt.time * k })), old.get(t.id)?.automation[key])])),
    }, bpm)),
  };
}

/** What a render was made from only counts through the clips there are now. */
const SILENT = new Set(['name', 'color', 'groupId', 'importedName', 'importedParams', 'sparePatterns', 'made', 'fx', 'tempo', 'left']);
/** Settings of effects and instruments always count, whatever they are called. */
const describe = (part: unknown): string => JSON.stringify(part, (key, value: unknown) => (
  key === 'params' ? JSON.stringify(value) : SILENT.has(key) ? undefined : value
));
const trackSounds = new WeakMap<Track, string>();

/**
 * Changes whenever something audible changes, and returns to its old value when that is undone.
 * Saved songs hold the result, so another way of computing it would cut them off from their finished mix.
 * Names, colours, track order, markers, the master fader, whether a track is frozen, and tracks and buses without sound don't count.
 */
export function soundSignature(p: Project): string {
  const heard = (t: Track) => t.solo || (!t.muted && (t.regions.length > 0 || t.playback === 'exact'));
  const all = p.tracks.map(thawed);
  const tracks = all.filter(heard).map((t) => {
    // Edits replace a track instead of changing it, so an unchanged track is only described once.
    if (!trackSounds.has(t)) trackSounds.set(t, describe(t));
    return trackSounds.get(t)!;
  }).sort();
  const fed = (id: Id) => all.some((t) => heard(t) && t.sends.some((s) => s.busId === id && (s.level > 0 || t.automation[lane.send(id)])));
  return digest(describe([p.bpm, p.mastering, p.buses.filter((b) => fed(b.id))]) + tracks.join());
}

/** A short text that stands for a long one. */
export function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length.toString(36)}`;
}

/** The finished mix to play instead of the tracks, or null when the song has been changed since. */
export const usableMix = (p: Project): ExactMix | null => (
  p.exactMix && p.exactMix.signature === soundSignature(p) ? p.exactMix : null
);

/** Nearest grid line. `grid` in seconds; 0 turns snapping off. */
export const snap = (time: number, grid: number): number => (grid > 0 ? Math.round(time / grid) * grid : time);

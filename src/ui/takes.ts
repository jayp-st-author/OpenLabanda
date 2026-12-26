/**
 * Putting the best parts of several takes together. Pure: a song in, a new song out.
 *
 * A comp is nothing special in the song: ordinary clips next to each other that play different takes at the same
 * place in time, and overlap for a moment where they meet. The one fades out while the other fades in, along
 * straight lines that always add up to 1. For that, both need sound there, so a join sits where they have it.
 */
import type { Asset, AudioRegion, Id, Project, Region, Track } from '../model/types.ts';
import { clamp, editTrack, findTrack, newId, regionEnd, sliceRegion, withFades } from '../model/ops.ts';
import { usedAssets } from '../storage/validate.ts';
import { originalId, originalOf, soundsOf, takeNumber } from './edits.ts';

/** Seconds that two takes overlap where they meet, unless it is changed. */
export const JOIN = 0.01;
/** Seconds of sound that a recording keeps on both sides of what it is cut to, to fade with. */
export const SPARE = 0.01;
/** Shorter parts than this are not made; an edge this close to another one goes there. */
export const SHORTEST = 0.02;
/** Positions that should be equal but went through different sums. */
const SAME = 1e-3;
const EPS = 1e-6;

export interface Take {
  assetId: Id;
  number: number;
  /** The stretch of timeline it has sound for. */
  from: number;
  to: number;
}
export interface Comp {
  trackId: Id;
  family: Id;
  /** Timeline second at which the time that the takes share begins. */
  zero: number;
  /** In the order they were recorded. */
  takes: Take[];
  /** What its clips can play: the takes, and those of them without their noise, which are often shorter. */
  sounds: Take[];
  /** From left to right. */
  clips: AudioRegion[];
  start: number;
  end: number;
}
/** What finds a comp again after an edit. */
export type CompKey = Pick<Comp, 'trackId' | 'family' | 'zero'>;

function startOf(p: Project, assetId: Id): number {
  const original = originalOf(p, assetId);
  return (p.assets[original?.assetId ?? assetId]?.takeAt ?? 0) + (original?.at ?? 0);
}

/** Turned-around clips count from the end of their sound. */
function zeroOf(p: Project, r: AudioRegion): number {
  const from = startOf(p, r.assetId);
  if (r.reversed) return r.start + ((p.assets[r.assetId]?.duration ?? 0) - r.offset + from) / r.playbackRate;
  return r.start - (r.offset + from) / r.playbackRate;
}
/** The offset with which a clip of another take plays the same moment of the performance. */
function offsetAt(p: Project, assetId: Id, start: number, zero: number, like: AudioRegion): number {
  const time = (start - zero) * like.playbackRate;
  return like.reversed ? (p.assets[assetId]?.duration ?? 0) + startOf(p, assetId) + time : time - startOf(p, assetId);
}

/** A clip and the others on its track that play takes of the same recording in the same place, also when there is only one take yet. */
export function groupOf(p: Project, track: Track, r: AudioRegion): Comp | null {
  const family = takeNumber(p, r.assetId)?.family;
  if (!family || r.loopLength) return null;
  const zero = zeroOf(p, r);
  const clips = track.regions.filter((x): x is AudioRegion => (
    x.type === 'audio' && !x.loopLength && x.playbackRate === r.playbackRate && x.reversed === r.reversed
    && takeNumber(p, x.assetId)?.family === family && Math.abs(zeroOf(p, x) - zero) < SAME
  )).sort((a, b) => a.start - b.start);
  const sounds = soundsOf(p, family).map((t): Take => {
    const first = startOf(p, t.assetId);
    const [a, b] = [first, first + (p.assets[t.assetId]?.duration ?? 0)].map((s) => zero + (r.reversed ? -s : s) / r.playbackRate) as [number, number];
    return { ...t, from: Math.min(a, b), to: Math.max(a, b) };
  });
  const takes = sounds.filter((t) => !originalOf(p, t.assetId));
  return { trackId: track.id, family, zero, takes, sounds, clips, start: clips[0]!.start, end: Math.max(...clips.map(regionEnd)) };
}

/** All comps on a track, from left to right. */
export function compsOn(p: Project, trackId: Id): Comp[] {
  const track = findTrack(p, trackId);
  const seen = new Set<Id>();
  return (track?.regions ?? []).flatMap((r) => {
    if (r.type !== 'audio' || seen.has(r.id)) return [];
    const group = groupOf(p, track!, r);
    for (const c of group?.clips ?? []) seen.add(c.id);
    return group && group.takes.length > 1 ? [group] : [];
  }).sort((a, b) => a.start - b.start);
}
export const compOf = (p: Project, trackId: Id, regionId: Id): Comp | null => compsOn(p, trackId).find((c) => c.clips.some((r) => r.id === regionId)) ?? null;

/** The same comp in another version of the song, also after it has been moved. */
export function findComp(p: Project, { trackId, family, zero }: CompKey): Comp | null {
  const same = compsOn(p, trackId).filter((c) => c.family === family);
  return same.sort((a, b) => Math.abs(a.zero - zero) - Math.abs(b.zero - zero))[0] ?? null;
}

// --- Parts ----------------------------------------------------------------------------------

/** The stretch of timeline that a clip of this sound can play. */
const soundOf = (comp: Comp, assetId: Id): Pick<Take, 'from' | 'to'> => comp.sounds.find((t) => t.assetId === assetId) ?? { from: -Infinity, to: Infinity };
/** Where two takes meet and don't overlap, the one ends and the other begins with a fade as short as this. */
const softly = JOIN / 2;

/** One clip of a comp without the overlaps: parts touch, or have a gap between them. */
export interface Part {
  from: number;
  to: number;
  clip: AudioRegion;
  /** Fades at the outer edges and at gaps, which are someone's choice. Those of joins are made anew. */
  fadeIn: number;
  fadeOut: number;
  /** Seconds of them that a cut left outside of the part. */
  inCut: number;
  outCut: number;
  /** Seconds of overlap with the next part. */
  join: number;
}

export function partsOf({ clips }: Comp): Part[] {
  const parts = clips.map((clip): Part => ({
    from: clip.start, to: regionEnd(clip), clip, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, inCut: clip.fadeInCut ?? 0, outCut: clip.fadeOutCut ?? 0, join: 0,
  }));
  for (const [i, b] of parts.entries()) {
    const a = parts[i - 1];
    if (!a || a.to - b.from < -EPS) continue;
    if (a.to - b.from < EPS) {
      // Made by `build`, and not someone's choice.
      if (a.clip.assetId !== b.clip.assetId && a.fadeOut && b.fadeIn && Math.max(a.fadeOut, b.fadeIn) < softly + EPS) {
        a.join = JOIN;
        a.fadeOut = b.fadeIn = 0;
      }
      continue;
    }
    a.join = a.to - b.from;
    a.to = b.from = (a.to + b.from) / 2;
    a.fadeOut = b.fadeIn = 0;
  }
  return parts.filter((x) => x.to - x.from > EPS);
}

const touch = (a: Part | undefined, b: Part | undefined): boolean => !!a && !!b && Math.abs(a.to - b.from) < EPS;
/** Whether the fades of two parts that touch are those of one clip that was cut there, if they have any. */
const fadesOn = (a: Part, b: Part): boolean => (
  (b.fadeIn ? Math.abs(a.fadeIn - b.fadeIn) < EPS && Math.abs(a.inCut + b.from - a.from - b.inCut) < EPS : a.fadeIn - a.inCut < a.to - a.from + JOIN)
  && (a.fadeOut ? Math.abs(a.fadeOut - b.fadeOut) < EPS && Math.abs(b.outCut + b.to - a.to - a.outCut) < EPS : b.fadeOut - b.outCut < b.to - b.from + JOIN)
);
/** Nobody could hear where the one ends and the other begins. */
const goesOn = (a: Part, b: Part): boolean => (
  touch(a, b) && fadesOn(a, b) && a.clip.assetId === b.clip.assetId && a.clip.gain === b.clip.gain && a.clip.muted === b.clip.muted
  && a.clip.pitchShift === b.clip.pitchShift && a.clip.preservePitch === b.clip.preservePitch
  && JSON.stringify(a.clip.pitchEdits ?? []) === JSON.stringify(b.clip.pitchEdits ?? [])
);

/** Replace the clips of a comp by these parts, merged and overlapped again. */
function build(p: Project, comp: Comp, parts: readonly Part[]): Project {
  const joined: Part[] = [];
  for (const x of [...parts].sort((a, b) => a.from - b.from)) {
    const before = joined.at(-1);
    if (before && goesOn(before, x)) Object.assign(before, { to: x.to, fadeOut: x.fadeOut, outCut: x.outCut, join: x.join });
    else joined.push({ ...x });
  }
  /** Seconds that each part overlaps the next. */
  const widths = joined.map((a, i): number => {
    const b = joined[i + 1];
    if (!b || !touch(a, b) || a.join < EPS) return 0;
    const [first, last] = [soundOf(comp, b.clip.assetId).from, soundOf(comp, a.clip.assetId).to];
    const width = Math.min(a.join, a.to - a.from, b.to - b.from, last - first);
    // Where one of them has no sound yet or no more, they meet a little further on or earlier.
    const [lo, hi] = [Math.max(first + width / 2, a.from + width), Math.min(last - width / 2, b.to - width)];
    if (width < EPS || lo > hi + EPS) {
      a.to = Math.max(a.from, Math.min(a.to, last));
      b.from = Math.min(b.to, Math.max(b.from, first));
      a.fadeOut = b.fadeIn = softly;
      a.outCut = b.inCut = 0;
      return 0;
    }
    a.to = b.from = clamp(a.to, lo, Math.max(lo, hi));
    return width;
  });
  const clips = joined.map(({ from, to, clip, fadeIn, fadeOut, inCut, outCut }, i): AudioRegion => {
    const [before, after] = [widths[i - 1] ?? 0, widths[i]!];
    // Different sums may leave it a hair before the first sample.
    const start = Math.min(to, Math.max(from - before / 2, soundOf(comp, clip.assetId).from));
    const placed = { ...clip, start, duration: to + after / 2 - start, offset: offsetAt(p, clip.assetId, start, comp.zero, clip) };
    return withFades(placed, before || fadeIn, after || fadeOut, before ? 0 : inCut, after ? 0 : outCut);
  }).filter((r) => r.duration > EPS);
  const old = new Set(comp.clips.map((r) => r.id));
  return editTrack(p, comp.trackId, (t) => {
    const at = t.regions.findIndex((r) => old.has(r.id));
    return { ...t, regions: t.regions.filter((r) => !old.has(r.id)).toSpliced(Math.max(0, at), 0, ...clips) };
  });
}

const clipsOf = (p: Project, comp: Comp, take: Id): AudioRegion[] => comp.clips.filter((r) => originalId(p, r.assetId) === take);
/** What plays a take from one moment to another: as in the clips that do so already, without its noise where that sound reaches, and with the notes that were moved. */
function playing(p: Project, comp: Comp, take: Id, from: number, to: number): Pick<AudioRegion, 'assetId' | 'pitchEdits'> {
  const own = clipsOf(p, comp, take);
  const like = own.find((r) => { const has = soundOf(comp, r.assetId); return has.from < from + SAME && has.to > to - SAME; });
  const assetId = like?.assetId ?? take;
  const { assetId: source, pitchEdits } = like ?? own[0] ?? { assetId };
  const by = startOf(p, source) - startOf(p, assetId);
  return { assetId, ...(pitchEdits && { pitchEdits: by ? pitchEdits.map((e) => ({ ...e, start: e.start + by, end: e.end + by })) : pitchEdits }) };
}

/** Play a take from one moment to another, whatever was there. `as` is the clip to use for it, for a new recording. */
export function putTake(p: Project, comp: Comp, assetId: Id, from: number, to: number, as?: AudioRegion): Project {
  const parts = partsOf(comp);
  const edges = parts.flatMap((x) => [x.from, x.to]);
  const near = (t: number) => edges.find((e) => Math.abs(e - t) < SHORTEST) ?? t;
  [from, to] = [near(from), near(to)];
  if (to - from < SHORTEST) return p;
  const kept: Part[] = [];
  for (const x of parts) {
    const left = x.from < from - EPS;
    const right = x.to > to + EPS;
    if (left) kept.push(x.to > from - EPS ? { ...x, to: from, fadeOut: 0, join: x.to > from + EPS ? JOIN : x.join || JOIN } : x);
    if (right) kept.push(x.from < to + EPS ? { ...x, from: to, fadeIn: 0, clip: left ? { ...x.clip, id: newId() } : x.clip } : x);
  }
  const covered = parts.find((x) => x.from >= from - EPS && x.to <= to + EPS);
  const under = covered ?? parts.find((x) => x.to > from) ?? parts.at(-1)!;
  // Notes that were moved belong to the sound of one take.
  const { pitchEdits: _, ...bare } = under.clip;
  const clip = as ? { ...as, assetId } : { ...bare, id: covered?.clip.id ?? newId(), ...playing(p, comp, assetId, from, to) };
  const [first, last] = [parts.find((x) => Math.abs(x.from - from) < EPS), parts.find((x) => Math.abs(x.to - to) < EPS)];
  return build(p, comp, [...kept, {
    from, to, clip, join: last?.join || JOIN,
    fadeIn: first?.fadeIn ?? 0, inCut: first?.inCut ?? 0, fadeOut: last?.fadeOut ?? 0, outCut: last?.outCut ?? 0,
  }]);
}

/** Whether none of the clips there are is where the take has sound. */
export const isBeyond = ({ clips }: Comp, take: Take): boolean => (
  !clips.some((r) => Math.min(regionEnd(r), take.to - SPARE) - Math.max(r.start, take.from + SPARE) >= SHORTEST)
);

/** Choose a take for a stretch of the comp, by default all of it, or beyond its clips. Where the take has no sound, everything stays. */
export function chooseTake(p: Project, comp: Comp, assetId: Id, from?: number, to?: number): Project {
  const take = comp.takes.find((t) => t.assetId === assetId);
  if (!take) return p;
  const all = isBeyond(comp, take) ? take : { from: comp.start, to: comp.end };
  from ??= all.from;
  to ??= all.to;
  // What touches the comp stays inside its ends. Anywhere else, the take goes as far as it has sound.
  const [first, last] = Math.min(to, comp.end) - Math.max(from, comp.start) >= SHORTEST ? [comp.start, comp.end] : [0, Infinity];
  // Inside the comp, it needs a little sound left to fade with.
  let at = Math.max(from, first, take.from > first + SAME ? take.from + SPARE : first);
  const end = Math.min(to, last, take.to < last - SAME ? take.to - SPARE : last);
  let next = p;
  // Where the take plays already, its clips stay as they are, with the notes that were moved in each.
  for (const own of [...partsOf(comp).filter((x) => originalId(p, x.clip.assetId) === assetId), null]) {
    const stop = Math.min(end, own?.from ?? end);
    const now = stop - at >= SHORTEST && findComp(next, comp);
    if (now) next = putTake(next, now, assetId, at, stop);
    at = Math.max(at, own?.to ?? at);
  }
  return next;
}

/** The comp as if there were only this take. */
export function onlyTake(p: Project, comp: Comp, assetId: Id): Project {
  const take = comp.takes.find((t) => t.assetId === assetId);
  const beyond = take && isBeyond(comp, take);
  const [from, to] = [Math.max(beyond ? 0 : comp.start, take?.from ?? 0), Math.min(beyond ? Infinity : comp.end, take?.to ?? 0)];
  if (to - from < SHORTEST) return build(p, comp, []);
  const { pitchEdits: _, ...bare } = clipsOf(p, comp, assetId)[0] ?? comp.clips[0]!;
  return build(p, comp, [{ from, to, clip: { ...bare, ...playing(p, comp, assetId, from, to), muted: false }, fadeIn: 0, fadeOut: 0, inCut: 0, outCut: 0, join: 0 }]);
}

// --- Joins ----------------------------------------------------------------------------------

export interface Join { /** Which part it ends. */ index: number; at: number; width: number }

export function joinsOf(comp: Comp): Join[] {
  const parts = partsOf(comp);
  return parts.flatMap((x, index) => (touch(x, parts[index + 1]) ? [{ index, at: x.to, width: x.join }] : []));
}
/** The join closest to a moment within the comp. */
export function joinNear(comp: Comp, time: number): Join | null {
  if (time <= comp.start || time >= comp.end) return null;
  return joinsOf(comp).sort((a, b) => Math.abs(a.at - time) - Math.abs(b.at - time))[0] ?? null;
}
/** The join at one end of a clip, if it meets another take there. */
export function joinAt(comp: Comp | null, regionId: Id, side: 'left' | 'right'): Join | null {
  const i = comp ? partsOf(comp).findIndex((x) => x.clip.id === regionId) : -1;
  return i < 0 ? null : joinsOf(comp!).find((j) => j.index === (side === 'left' ? i - 1 : i)) ?? null;
}

/** Move the place where one take gives way to the next, as far as both have sound. */
export function moveJoin(p: Project, comp: Comp, index: number, to: number): Project {
  const parts = partsOf(comp);
  const [a, b] = [parts[index], parts[index + 1]];
  if (!a || !b) return p;
  const lo = Math.max(a.from + SHORTEST, soundOf(comp, b.clip.assetId).from);
  const hi = Math.min(b.to - SHORTEST, soundOf(comp, a.clip.assetId).to);
  if (lo > hi) return p;
  const at = clamp(to, lo, hi);
  // Between the parts of one clip that was cut inside a fade, the slope stays where it is.
  const by = at - a.to;
  return build(p, comp, parts.map((x) => (
    x === a ? { ...x, to: at, outCut: x.outCut && x.outCut - by } : x === b ? { ...x, from: at, inCut: x.inCut && x.inCut + by } : x
  )));
}

/** How long the one take fades into the other, in seconds. */
export function setJoin(p: Project, comp: Comp, index: number, seconds: number): Project {
  return build(p, comp, partsOf(comp).map((x, i) => (i === index ? { ...x, join: Math.max(0, seconds) } : x)));
}

// --- Fewer takes ----------------------------------------------------------------------------

/** Drop sounds from the song that nothing in it plays or can go back to any more. Undo brings them back; the files stay until the song is closed. */
export function dropUnused(p: Project, ids: readonly Id[]): Project {
  const used = new Set([...usedAssets(p)].flatMap((id) => [id, originalId(p, id)]));
  const gone = new Set(ids.filter((id) => !used.has(id)));
  return gone.size ? { ...p, assets: Object.fromEntries(Object.entries(p.assets).filter(([id]) => !gone.has(id))) } : p;
}

/**
 * Throw a take away. Where it was heard, the newest of the others that has sound there takes over. A clip
 * elsewhere in the song that plays it keeps it.
 */
export function deleteTake(p: Project, comp: Comp, assetId: Id): Project {
  const others = comp.takes.filter((t) => t.assetId !== assetId).reverse();
  if (!others.length) return p;
  let next = p;
  for (const part of partsOf(comp).filter((x) => originalId(p, x.clip.assetId) === assetId)) {
    let open = [[part.from, part.to] as const];
    for (const t of others) {
      open = open.flatMap(([a, b]) => {
        const [from, to] = [Math.max(a, t.from), Math.min(b, t.to)];
        const now = to - from >= SHORTEST && findComp(next, comp);
        if (!now) return [[a, b] as const];
        next = putTake(next, now, t.assetId, from, to);
        return ([[a, from], [to, b]] as const).filter(([x, y]) => y - x > EPS);
      });
    }
  }
  // What is left of it has nothing to take over from it.
  const left = findComp(next, comp);
  if (left) next = build(next, left, partsOf(left).filter((x) => originalId(p, x.clip.assetId) !== assetId));
  return dropUnused(next, comp.sounds.map((t) => t.assetId).filter((id) => originalId(p, id) === assetId));
}

/** Keep what is heard as one clip and drop the takes. */
export function flattenComp(p: Project, comp: Comp, region: AudioRegion, asset?: Asset): Project {
  const old = new Set(comp.clips.map((r) => r.id));
  const next = editTrack(asset ? { ...p, assets: { ...p.assets, [asset.id]: asset } } : p, comp.trackId, (t) => (
    { ...t, regions: [...t.regions.filter((r) => !old.has(r.id)), region] }
  ));
  return dropUnused(next, comp.sounds.map((t) => t.assetId));
}

// --- Recording over a recording -------------------------------------------------------------

/** Less is only a recording that was stopped a little late. */
const goesOver = (r: Region, from: number, to: number): boolean => Math.min(to, regionEnd(r)) - Math.max(from, r.start) >= 0.05;

/** Recordings on a track that a new one from `from` to `to` goes over, and the part of it that is a take of each. */
export function underneath(p: Project, trackId: Id, from: number, to: number): { from: number; to: number; comp: Comp }[] {
  const track = findTrack(p, trackId);
  const found = new Map<string, Comp>();
  for (const r of track?.regions ?? []) {
    // A new take of a clip with another speed would play at the wrong one.
    if (r.type !== 'audio' || r.playbackRate !== 1 || r.reversed || !goesOver(r, from, to)) continue;
    const group = groupOf(p, track!, r);
    if (group) found.set(group.clips[0]!.id, group);
  }
  const comps = [...found.values()].sort((a, b) => a.start - b.start);
  // Between two of them, the new recording belongs to the one on the left until the other begins.
  const cuts = comps.map((c, i) => (i ? clamp(c.start, from, to) : from));
  return comps.map((comp, i) => ({ comp, from: cuts[i]!, to: cuts[i + 1] ?? to })).filter((x) => x.to - x.from >= SHORTEST);
}

/** Make room in looped recordings for a new one. A repeat has no single place in time, so it can't be a take: the loop stops and goes on after it. */
export function clearLoops(p: Project, trackId: Id, from: number, to: number): Project {
  return editTrack(p, trackId, (t) => ({
    ...t,
    regions: t.regions.flatMap((r) => {
      if (r.type !== 'audio' || !r.loopLength || !takeNumber(p, r.assetId) || !goesOver(r, from, to)) return r;
      const left = sliceRegion(r, r.start, from).map((x) => ({ ...withFades(x, x.fadeIn, x.fadeOut || softly, x.fadeInCut, x.fadeOutCut), id: r.id }));
      return [...left, ...sliceRegion(r, to, regionEnd(r)).map((x) => withFades(x, x.fadeIn || softly, x.fadeOut, x.fadeInCut, x.fadeOutCut))];
    }),
  }));
}

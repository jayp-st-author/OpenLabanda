/**
 * The difference between two versions of a song as small changes, and putting such changes into another
 * version of it. Everyone applies the same changes in the same order, so `apply` has to give the same
 * result everywhere: a change whose target is gone does nothing, and nothing here looks at a clock or at chance.
 *
 * What is personal stays out: `loop`. Sounds never leave the list of `assets`, because someone else may
 * have used one in the meantime.
 */
import { atTempo, findTrack, fingerprint, fitsTempo, inTempo, isFrozen, setTempo, soundSignature, thawed, usableMix } from '../model/ops.ts';
import { lane, type AutomationPoint, type Id, type Note, type Project, type Region, type Track } from '../model/types.ts';

type Key = string | number;
type Timed = Note | AutomationPoint;
/** Right after one thing; if that is gone, right before another; if both are, at the end. Null is the very front. */
interface Place { after: Key | null; before?: Key }

/**
 * `at` leads to what changes, by field names and ids: `['tracks', id, 'effects', id]`. Clips are always
 * `['regions', id]`, whichever track they are on. After `'instrument'` comes the id of the instrument that is meant.
 */
export type Change = { at: Key[] } & (
  | { tempo: number; stretch: boolean }
  | { set: Record<string, unknown> }
  | { unset: string[] }
  /** Add one thing to a list, or replace the one with its id. */
  | ({ put: object } & Place)
  /** Clips can come from any track. */
  | ({ move: Key } & Place)
  | { drop: Key[] }
  /** Notes and automation points, which have no ids. `lane` is the one before, for when this one is new. */
  | { cut: Timed[]; add: Timed[]; lane?: string | null }
);

type Json = Record<string, any>;
const LISTS = new Set(['tracks', 'regions', 'effects', 'buses', 'groups', 'markers', 'sends', 'pads']);
const PARTS = new Set(['params', 'autoPitch', 'mastering']);

const keyOf = (x: Json): Key => x.id ?? x.busId ?? x.pitch;
const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

// --- Finding changes ------------------------------------------------------------------------

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
const scaled = new Set(['start', 'duration', 'fadeIn', 'fadeOut', 'fadeInCut', 'fadeOutCut', 'offset', 'loopLength', 'loopPhase', 'playbackRate']);

/** Speed distinguishes a tempo stretch from a trim. With no shared audio clips there is no evidence for stretching, and loops always do. */
export function stretches(before: Project, after: Project): boolean {
  const rates = new Map<Id, number>();
  for (const t of before.tracks) for (const r of t.regions) if (r.type === 'audio' && !inTempo(t, r)) rates.set(r.id, r.playbackRate);
  let votes = 0;
  for (const t of after.tracks) for (const r of t.regions) {
    const rate = rates.get(r.id);
    if (rate && r.type === 'audio') {
      if (near(rate, r.playbackRate)) votes--;
      else if (near(rate * after.bpm / before.bpm, r.playbackRate)) votes++;
    }
  }
  return votes > 0;
}

/** Quick when the two share what is equal, as edits do. A drag can end back at the same tempo. */
export function diff(before: Project, after: Project, rounded = false): Change[] {
  const out: Change[] = [];
  if (before === after) return out;
  if (before.bpm !== after.bpm) {
    const stretch = stretches(before, after);
    out.push({ at: [], tempo: after.bpm, stretch });
    before = setTempo(before, after.bpm, stretch);
    rounded = true;
  }
  const { tracks: a, loop: _a, assets: had, ...songA } = before;
  const { tracks: b, loop: _b, assets, ...songB } = after;
  if (had !== assets) {
    for (const [id, asset] of Object.entries(assets)) if (!same(had[id], asset)) out.push({ at: ['assets'], set: { [id]: asset } });
  }
  // Buses and groups come before the tracks that use them.
  diffFields([], songA, songB, out, rounded);
  if (a !== b) diffTracks(a, b, out, rounded);
  // A tempo undo can restore the original mix and frozen sounds with slightly different last bits in the times.
  const tempo = !!out[0] && 'tempo' in out[0];
  const mix = tempo && usableMix(after);
  const frozen = rounded ? b.filter((t) => isFrozen(t) && t.exact!.of === fingerprint(after, t)) : [];
  if (mix || frozen.length) {
    const there = out.slice(tempo ? 1 : 0).reduce(applyOne, before);
    const signature = mix && soundSignature(there);
    if (mix && signature !== mix.signature) out.push({ at: ['exactMix'], set: { signature } });
    for (const t of frozen) {
      const of = fingerprint(there, findTrack(there, t.id)!);
      if (of !== t.exact!.of) out.push({ at: ['tracks', t.id], set: { exact: { ...t.exact, of } } });
    }
  }
  return out;
}

function diffFields(at: Key[], a: Json, b: Json, out: Change[], rounded = false): void {
  const set: Json = {};
  const unset = Object.keys(a).filter((k) => a[k] !== undefined && b[k] === undefined);
  const inside: (() => void)[] = [];
  for (const [k, to] of Object.entries(b)) {
    const from = a[k];
    if (from === to || to === undefined) continue;
    if (rounded && ((at[0] === 'regions' && scaled.has(k)) || (at[0] === 'markers' && k === 'time')) && near(from, to)) continue;
    if (k === 'automation' && isObject(from) && isObject(to)) inside.push(() => diffLanes([...at, k], from, to, out, rounded));
    else if (Array.isArray(from) && Array.isArray(to) && k === 'notes') inside.push(() => diffTimed([...at, k], from, to, out, rounded));
    else if (Array.isArray(from) && Array.isArray(to) && LISTS.has(k) && distinct(from) && distinct(to)) {
      inside.push(() => diffList([...at, k], from, to, out, rounded));
    } else if (isObject(from) && isObject(to) && k === 'instrument' && from.id === to.id) inside.push(() => diffFields([...at, k, to.id], from, to, out));
    else if (isObject(from) && isObject(to) && PARTS.has(k) && keepsOrder(from, to)) inside.push(() => diffFields([...at, k], from, to, out));
    else if (!same(from, to)) set[k] = to;
  }
  if (unset.length) out.push({ at, unset });
  if (Object.keys(set).length) out.push({ at, set });
  for (const run of inside) run();
}

const distinct = (list: Json[]): boolean => new Set(list.map(keyOf)).size === list.length;

/**
 * Whether changing key by key ends in the same order of keys. `soundSignature` depends on that order, so
 * without it an undo would bring the original app's finished mix back for one person only.
 */
function keepsOrder(a: Json, b: Json): boolean {
  const keys = Object.keys(b);
  return [...Object.keys(a).filter((k) => k in b), ...keys.filter((k) => !(k in a))].every((k, i) => k === keys[i]);
}

function diffTracks(a: Track[], b: Track[], out: Change[], rounded: boolean): void {
  const old = new Map(a.map((t) => [t.id, t]));
  const now = new Map(b.map((t) => [t.id, t]));
  const changed = (list: Track[], other: Map<Id, Track>) => list.filter((t) => other.get(t.id)?.regions !== t.regions);
  const was = new Map(changed(a, now).flatMap((t) => t.regions.map((r) => [r.id, r])));
  const kept = new Set(changed(b, old).flatMap((t) => t.regions.map((r) => r.id)));
  // A new track that takes over clips starts empty, so those can move in.
  const start = (t: Track): Track => (t.regions.some((r) => was.has(r.id)) ? { ...t, regions: [] } : t);
  const left = place(a, b, (t, to) => {
    const from = old.get(t.id) ?? start(t);
    if (to) out.push({ at: ['tracks'], ...(old.has(t.id) ? { move: t.id } : { put: from }), ...to });
    if (from === t) return;
    const { regions: before, ...rest } = from;
    const { regions, ...fields } = t;
    diffFields(['tracks', t.id], rest, fields, out, rounded);
    if (before === regions) return;
    place(before, regions, (r, spot) => {
      const source = was.get(r.id);
      if (spot) out.push({ at: ['tracks', t.id, 'regions'], ...(source ? { move: r.id } : { put: r }), ...spot });
      if (source && source !== r) diffFields(['regions', r.id], source, r, out, rounded);
    });
  });
  const drop = a.filter((t) => now.has(t.id)).flatMap((t) => t.regions.filter((r) => was.has(r.id) && !kept.has(r.id)).map((r) => r.id));
  if (drop.length) out.push({ at: ['regions'], drop });
  if (left.length) out.push({ at: ['tracks'], drop: left });
}

function diffList(at: Key[], a: Json[], b: Json[], out: Change[], rounded: boolean): void {
  const old = new Map(a.map((x) => [keyOf(x), x]));
  const drop = place(a, b, (x, to) => {
    const from = old.get(keyOf(x));
    if (to) out.push({ at, ...(from ? { move: keyOf(x) } : { put: x }), ...to });
    if (from && from !== x) diffFields([...at, keyOf(x)], from, x, out, rounded);
  });
  if (drop.length) out.push({ at, drop });
}

/** Visit list `b` in order; `to` is given for whatever is new or has to move. Returns what `a` had and `b` hasn't. */
function place<T extends object>(a: readonly T[], b: readonly T[], visit: (x: T, to: Place | undefined) => void): Key[] {
  const index = new Map(a.map((x, i) => [keyOf(x), i]));
  const still = longestRise(b.map((x) => index.get(keyOf(x)) ?? -1));
  b.forEach((x, i) => {
    const next = b[i + 1];
    visit(x, still.has(i) ? undefined : { after: i ? keyOf(b[i - 1]!) : null, ...(next && { before: keyOf(next) }) });
    index.delete(keyOf(x));
  });
  return [...index.keys()];
}

/** Places of the longest rising run of numbers, skipping negative ones: the things that can stay where they are. Only slow when a long list is shuffled. */
function longestRise(values: number[]): Set<number> {
  const ends: number[] = [];
  const previous: number[] = [];
  values.forEach((v, i) => {
    if (v < 0) return;
    let n = ends.length;
    while (n > 0 && values[ends[n - 1]!]! >= v) n--;
    previous[i] = ends[n - 1] ?? -1;
    ends[n] = i;
  });
  const out = new Set<number>();
  for (let i = ends.at(-1) ?? -1; i >= 0; i = previous[i]!) out.add(i);
  return out;
}

function diffLanes(at: Key[], a: Track['automation'], b: Track['automation'], out: Change[], rounded: boolean): void {
  const keys = Object.keys(b);
  for (const k of Object.keys(a)) if (!b[k]) diffTimed([...at, k], a[k]!, [], out, rounded);
  keys.forEach((k, i) => { if (a[k] !== b[k]) diffTimed([...at, k], a[k] ?? [], b[k]!, out, rounded, a[k] ? undefined : keys[i - 1] ?? null); });
}

const timeOf = (x: Timed): number => ('time' in x ? x.time : x.start);
export const byTime = (a: Timed, b: Timed): number => timeOf(a) - timeOf(b) || ('pitch' in a && 'pitch' in b ? a.pitch - b.pitch : 0);
const text = (x: Timed): string => ('time' in x ? `${x.time} ${x.value}` : `${x.start} ${x.pitch} ${x.duration} ${x.velocity}`);

/** Things at the same time (and pitch) are taken together, because their order counts too. */
function diffTimed(at: Key[], a: Timed[], b: Timed[], out: Change[], rounded: boolean, previous?: string | null): void {
  let from = 0;
  let endA = a.length;
  let endB = b.length;
  while (from < endA && from < endB && a[from] === b[from]) from++;
  while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (from === endA && from === endB) return;
  const meets = (x: Timed | undefined, y: Timed | undefined) => !!x && !!y && (x === y || byTime(x, y) === 0 ||
    (rounded && near(timeOf(x), timeOf(y)) && (!('pitch' in x) || ('pitch' in y && x.pitch === y.pitch))));
  while (from > 0 && (meets(a[from - 1], a[from]) || meets(b[from - 1], b[from]))) from--;
  while (endA < a.length && (meets(a[endA - 1], a[endA]) || meets(b[endB - 1], b[endB]))) { endA++; endB++; }
  const cut: Timed[] = [];
  const add: Timed[] = [];
  for (let i = from, j = from; i < endA || j < endB;) {
    const first = j >= endB || (i < endA && byTime(a[i]!, b[j]!) <= 0) ? a[i]! : b[j]!;
    const [i0, j0] = [i, j];
    while (i < endA && meets(a[i], first)) i++;
    while (j < endB && meets(b[j], first)) j++;
    let equal = i - i0 === j - j0;
    for (let n = i0; equal && n < i; n++) {
      const x = a[n]!, y = b[n - i0 + j0]!;
      if (x === y) continue;
      if ('time' in x) equal = 'time' in y && x.value === y.value;
      else equal = 'pitch' in y && x.velocity === y.velocity && (x.duration === y.duration || (rounded && near(x.duration, y.duration)));
    }
    if (equal) continue;
    cut.push(...a.slice(i0, i));
    add.push(...b.slice(j0, j));
  }
  if (cut.length || add.length) out.push({ at, cut, add, ...(previous !== undefined && { lane: previous }) });
}

// --- Making changes -------------------------------------------------------------------------

/** Shares whatever didn't change, and returns the same song when nothing did. */
export const apply = (project: Project, changes: readonly Change[]): Project => settle(changes.reduce(applyOne, project), project);

/**
 * Unfreeze what a batch left with a frozen sound of something else, as when one person edits a track while another
 * freezes it. Only once the whole batch is in, because halfway through nothing fits yet.
 */
export function settle(p: Project, old: Project): Project {
  const tracks = p.tracks.map((x) => {
    const t = atTempo(x, p.bpm);
    // One person chose Exact while another changed the tempo.
    if (t.playback === 'exact' && !isFrozen(t) && !fitsTempo(t, p.bpm)) return { ...t, playback: 'editable' as const };
    if (t.exact?.before === undefined || old.tracks.includes(x)) return t;
    // Someone who only switched it to Editable didn't know it was frozen.
    return t.playback === 'exact' && t.exact.of === fingerprint(p, t) ? t : thawed({ ...t, playback: 'exact' });
  });
  // The sounds stay in the list: someone else may just have copied the track.
  return tracks.every((t, i) => t === p.tracks[i]) ? p : { ...p, tracks };
}

/** One change of a batch. `settle` comes after the last one. */
export function applyOne(p: Project, c: Change): Project {
  if ('tempo' in c) {
    const next = setTempo(p, c.tempo, c.stretch);
    // It drops the sounds of frozen tracks, which someone else may just have copied.
    return next === p ? p : { ...next, loop: p.loop, assets: p.assets };
  }
  let { at } = c;
  let start = p;
  let change = changing(c);
  if (at[0] === 'regions') {
    if ('drop' in c) return withoutClips(p, new Set(c.drop));
    const home = p.tracks.find((t) => t.regions.some((r) => r.id === at[1]));
    if (!home) return p;
    at = ['tracks', home.id, ...at];
  } else if (at[2] === 'regions' && ('put' in c || 'move' in c)) {
    const clip = 'put' in c ? c.put as Region : p.tracks.flatMap((t) => t.regions).find((r) => r.id === c.move);
    if (!clip || !p.tracks.some((t) => t.id === at[1])) return p;
    start = withoutClips(p, new Set([clip.id]), at[1]);
    change = (list) => put(list, clip, c);
  } else if (at[0] === 'tracks' && at.length === 1 && 'put' in c) {
    const track = c.put as Track;
    start = withoutClips(p, new Set(track.regions.map((r) => r.id)), track.id);
  } else if (at[2] === 'automation' && 'cut' in c) {
    const key = String(at[3]);
    at = at.slice(0, 3);
    change = (lanes) => (isObject(lanes) ? retimeLane(lanes, key, c) : lanes);
  }
  return tidy(inside(start, at, change), p);
}

/** A drop would also erase changes inside it. Clips are addressed across tracks. */
export function intact(base: Project, shared: Project, c: Change): boolean {
  if (!('drop' in c || ('cut' in c && c.cut.length) || 'unset' in c)) return true;
  const value = (p: Project) => {
    const root = c.at[0] === 'regions' ? { regions: p.tracks.flatMap((t) => t.regions) } : p;
    let found;
    inside(root, c.at, (x) => {
      found = 'drop' in c ? x.filter((v: Json) => c.drop.includes(keyOf(v)))
        : 'unset' in c ? c.unset.map((k) => x[k]) : x;
      return x;
    });
    return found;
  };
  return same(value(base), value(shared));
}

/** Live edits can miss a deleted target. A join must know when that happened, even after tidy removed a reference. */
export function reached(p: Project, c: Change): boolean {
  if ('tempo' in c || 'drop' in c) return true;
  let at = c.at;
  if (at[0] === 'regions') {
    const home = p.tracks.find((t) => t.regions.some((r) => r.id === at[1]));
    if (!home) return false;
    at = ['tracks', home.id, ...at];
  }
  let found = false;
  inside(p, at, (x) => {
    if ('move' in c || 'put' in c) {
      const key = 'move' in c ? c.move : keyOf(c.put);
      found = Array.isArray(x) && x.some((v) => keyOf(v) === key);
    } else found = changing(c)(x) === x;
    return x;
  });
  return found || ('cut' in c && !c.add.length && at[2] === 'automation');
}

/** Change what `path` leads to. The same thing comes back when the path ends nowhere. */
function inside(node: any, path: readonly Key[], change: (x: any) => any): any {
  const [step, ...rest] = path;
  if (step === undefined) return change(node);
  if (Array.isArray(node)) {
    const i = node.findIndex((x) => keyOf(x) === step);
    const next = i < 0 ? undefined : inside(node[i], rest, change);
    return i < 0 || next === node[i] ? node : node.with(i, next);
  }
  if (!isObject(node) || !Object.hasOwn(node, step)) return node;
  if (step === 'instrument' && node[step]?.id !== rest.shift()) return node;
  const next = inside(node[step], rest, change);
  return next === node[step] ? node : { ...node, [step]: next };
}

function changing(c: Exclude<Change, { tempo: number }>): (x: any) => any {
  if ('set' in c) return (x) => (isObject(x) && Object.entries(c.set).some(([k, v]) => !same(x[k], v)) ? { ...x, ...c.set } : x);
  if ('unset' in c) return (x) => (isObject(x) && c.unset.some((k) => k in x) ? without(x, (k) => c.unset.includes(k)) : x);
  return (list) => {
    if (!Array.isArray(list)) return list;
    if ('cut' in c) return retime(list, c);
    if ('drop' in c) return list.some((x) => c.drop.includes(keyOf(x))) ? list.filter((x) => !c.drop.includes(keyOf(x))) : list;
    const item = 'put' in c ? c.put : list.find((x) => keyOf(x) === c.move);
    return item ? put(list, item, c) : list;
  };
}

const without = (x: Json, gone: (key: string) => boolean): Json => Object.fromEntries(Object.entries(x).filter(([k]) => !gone(k)));

function put(list: Json[], item: Json, { after, before }: Place): Json[] {
  const key = keyOf(item);
  const old = list.find((x) => keyOf(x) === key);
  const rest = list.filter((x) => x !== old);
  const indexOf = (k: Key | null | undefined) => rest.findIndex((x) => keyOf(x) === k);
  let i = after === null ? 0 : indexOf(after) + 1;
  if (after !== null && !i) i = indexOf(before) < 0 ? rest.length : indexOf(before);
  const next = rest.toSpliced(i, 0, old && same(old, item) ? old : item);
  return next.length === list.length && next.every((x, n) => x === list[n]) ? list : next;
}

function retime(list: Timed[], { cut, add }: { cut: Timed[]; add: Timed[] }): Timed[] {
  const count = (items: Timed[]) => {
    const counts = new Map<string, number>();
    for (const x of items) counts.set(text(x), (counts.get(text(x)) ?? 0) + 1);
    return (x: Timed): boolean => {
      const n = counts.get(text(x)) ?? 0;
      if (n) counts.set(text(x), n - 1);
      return n > 0;
    };
  };
  // Looking at the time first keeps this quick in long clips.
  const times = new Set(cut.map(timeOf));
  const isCut = count(cut);
  const kept = list.filter((x) => !times.has(timeOf(x)) || !isCut(x));
  // The same note from two people, as when both quantize a clip, is one note.
  const added = new Set(add.map(timeOf));
  const isThere = count(kept.filter((x) => added.has(timeOf(x))));
  const fresh = add.filter((x) => !isThere(x));
  return fresh.length || kept.length < list.length ? [...kept, ...fresh].sort(byTime) : list;
}

/** The first point makes a lane, and the last one takes it along. */
function retimeLane(lanes: Json, key: string, c: { cut: Timed[]; add: Timed[]; lane?: string | null }): Json {
  const old: Timed[] = Object.hasOwn(lanes, key) ? lanes[key] : [];
  const points = retime(old, c);
  if (points === old) return lanes;
  if (!points.length) return without(lanes, (k) => k === key);
  if (old.length) return { ...lanes, [key]: points };
  const entries = Object.entries(lanes);
  const i = c.lane === null ? 0 : entries.findIndex(([k]) => k === c.lane) + 1 || entries.length;
  return Object.fromEntries(entries.toSpliced(i, 0, [key, points]));
}

function withoutClips(p: Project, ids: ReadonlySet<Key>, exceptOn?: Key): Project {
  const hit = (t: Track) => t.id !== exceptOn && t.regions.some((r) => ids.has(r.id));
  return p.tracks.some(hit) ? { ...p, tracks: p.tracks.map((t) => (hit(t) ? { ...t, regions: t.regions.filter((r) => !ids.has(r.id)) } : t)) } : p;
}

/** What belongs to a bus, effect or group goes with it, also when someone was just using it. */
function tidy(p: Project, old: Project): Project {
  const fewer = (a: { id: Id }[], b: { id: Id }[]) => a !== b && a.some((x) => !b.some((y) => y.id === x.id));
  const all = fewer(old.buses, p.buses) || fewer(old.groups, p.groups);
  if (p.tracks === old.tracks && !all) return p;
  const tracks = p.tracks.map((t) => {
    if (!all && old.tracks.includes(t)) return t;
    const clean = tidyTrack(p, t);
    const was = clean !== t && old.tracks.find((x) => x.id === t.id);
    return was && same(was, clean) ? was : clean;
  });
  const matches = (q: Project) => tracks.length === q.tracks.length && tracks.every((t, i) => t === q.tracks[i]);
  if (matches(p)) return p;
  return !all && matches(old) ? old : { ...p, tracks };
}

function tidyTrack(p: Project, t: Track): Track {
  const known = (key: string) => (key.startsWith('fx:')
    ? t.effects.some((e) => key.startsWith(lane.effect(e.id, '')))
    : !key.startsWith(lane.send('')) || p.buses.some((b) => key === lane.send(b.id)));
  const sends = t.sends.filter((s) => p.buses.some((b) => b.id === s.busId));
  const lanes = Object.keys(t.automation).every(known);
  const grouped = t.groupId === null || p.groups.some((g) => g.id === t.groupId);
  const plays = t.playback === 'editable' || t.exact !== null;
  if (sends.length === t.sends.length && lanes && grouped && plays) return t;
  return {
    ...t, sends: sends.length === t.sends.length ? t.sends : sends, automation: lanes ? t.automation : without(t.automation, (k) => !known(k)),
    groupId: grouped ? t.groupId : null, playback: plays ? t.playback : 'editable',
  };
}

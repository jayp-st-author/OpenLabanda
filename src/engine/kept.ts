/**
 * What an Exact track plays once its clips have been edited.
 *
 * The original app's own render of the track goes on wherever the clips are as they were, and moves along with a
 * clip that is moved or copied. Changed notes are looked up elsewhere in it; see borrow.ts. Only where something is
 * really different, our instrument and effects play, for as long as the change can be heard. `exact.made` has the
 * clips the render was made from.
 */
import type { AudioRegion, AutomationPoint, Effect, MidiRegion, Region, Track } from '../model/types.ts';
import { effectById } from '../effects/registry.ts';
import { addedTo, clipWork, digest, isFrozen, isGuided, isMoved, isOn, loopStart, MOST_MADE, playsClips, regionEnd } from '../model/ops.ts';
import { borrow, type Played } from './borrow.ts';
import { envelope, frameAt, regionNotes, repeats, silentAt, struckAt } from './regions.ts';

/** A stretch of the timeline. The original render plays `shift` seconds later than it was made for; null is our own sound. */
export interface Piece {
  from: number;
  to: number;
  shift: number | null;
  /** How much louder it plays, 1 if not given. Our own sound with 0 is silence. */
  gain?: number;
  /** Seconds in which the render fades out at the end, if not in FADE. */
  fade?: number;
  /** Seconds to let it ring out for after it. */
  tail?: number;
}

/** Seconds from one kind of sound to the other. The change is complete where a piece begins. */
export const FADE = 0.01;
/** Seconds that effects and instruments may go on sounding after what set them off. */
const RING = 3;
/** The same for a track that is only tuned, or has nothing but effects of these kinds. */
const SHORT = 0.1;
const BRIEF = new Set<string | undefined>(['eq', 'drive', 'modulation', 'utility']);
export const ringOf = (t: Track, effects: Effect[]): number => (
  // A character of the tuning may bring a hall or an echo.
  t.kind !== 'audio' || [...effects, ...(t.autoPitch?.bypass ? [] : t.autoPitch?.colour ?? [])].some((e) => !BRIEF.has(effectById(e.type)?.category)) ? RING : SHORT
);
/** With this much silence before it, a clip has little left in it of what rang before. */
const QUIET = 1;
/** How many seconds before and after a change to look for a better moment to switch. */
const SEARCH = 5;
/** Slack for positions that should be equal but went through different sums. */
const NEAR = 1e-4;
/** A drum hit has no length, but it does have a place. */
const HIT = 0.02;
/** Render and song have the same sample rate, and moving it by whole samples keeps every one of them. */
const RATE = 44100;
/** The part of its notes that a track may lack in the render at another tempo, before our instrument plays all of it. */
const MOST_MISSING = 0.25;
const whole = (seconds: number): number => frameAt(seconds, RATE) / RATE;

const near = (a: number, b: number): boolean => Math.abs(a - b) < NEAR;

/** A part of a clip that sounds the same as any other with the same `what`, counted from `anchor`. */
interface Sound { from: number; to: number; what: string; anchor: number; /** Where its fade begins or ends. */ edge: number }

/** Stretched and back again, a clip has its old numbers, but for the last digits. */
const even = (x: number): string => x.toFixed(6);
const contentOf = (r: AudioRegion): string => {
  const edits = r.pitchEdits?.length ? digest(JSON.stringify(r.pitchEdits)) : '';
  const rate = even(r.playbackRate);
  return [r.assetId, r.gain, rate, rate !== even(1) && r.preservePitch, r.pitchShift, r.reversed, edits].join();
};
/** Timeline position of the first moment of its content, which may lie outside the clip. */
const anchorOf = (r: AudioRegion): number => r.start - r.offset / r.playbackRate;

export function audioSounds(r: AudioRegion): Sound[] {
  const { start, fadeIn, fadeOut } = r;
  const end = regionEnd(r);
  const content = contentOf(r);
  // Each fade is told by its whole slope, so the parts of a clip that was cut in one are what they were.
  const [first, last] = silentAt(r);
  let [open, close] = [first + fadeIn, last - fadeOut];
  // They meet before it is fully open, and from there on the other one counts.
  if (open > close) open = close = (first * fadeOut + last * fadeIn) / (fadeIn + fadeOut);
  const parts = [
    { a: start, b: open, what: `${content}/${even(fadeIn)}`, edge: first },
    { a: open, b: close, what: content, edge: 0 },
    { a: close, b: end, what: `${content}\\${even(fadeOut)}`, edge: last },
  ];
  const out: Sound[] = [];
  for (const repeat of repeats(r, start, end)) {
    const anchor = repeat.zero - r.offset / r.playbackRate;
    for (const { a, b, what, edge } of parts) {
      const from = Math.max(a, repeat.start), to = Math.min(b, repeat.end);
      if (to > from) out.push({ from, to, what, anchor, edge });
    }
  }
  return out;
}

type NoteSound = Sound & Played;
const noted = { true: new WeakMap<Region, NoteSound[]>(), false: new WeakMap<Region, NoteSound[]>() };
export function noteSounds(r: MidiRegion, drums: boolean): NoteSound[] {
  const known = noted[`${drums}`];
  // While clips are dragged, the ones they are compared with stay the same.
  let sounds = known.get(r);
  if (!sounds) {
    const level = envelope(r);
    const end = regionEnd(r);
    const begins: number[] = [];
    known.set(r, sounds = regionNotes(r, { drums }, (begin) => begins.push(begin)).map((n, i) => {
      const loud = n.velocity * (level?.(struckAt(r, n.start, begins[i]!)) ?? 1);
      return {
        // How long a drum hit is written makes no difference.
        from: n.start, to: Math.min(end, n.start + Math.max(HIT, drums ? 0 : n.duration)), pitch: n.pitch, level: loud, edge: 0,
        // Cut in two, it is still the same note.
        anchor: begins[i]!, what: `${n.pitch}:${loud.toFixed(4)}`,
      };
    }).filter((n) => n.level > 0));
  }
  return sounds;
}

type Span = { from: number; to: number };

/** The stretches of time in which two lists of sounds don't play the same. Where cuts are makes no difference. */
export function changes(was: readonly (Span & { what: string })[], now: readonly (Span & { what: string })[]): Span[] {
  const edges = [...was.map((s) => [s, 1] as const), ...now.map((s) => [s, -1] as const)]
    .flatMap(([s, n]) => [{ at: s.from, what: s.what, n: n as number }, { at: s.to, what: s.what, n: -n }]).sort((a, b) => a.at - b.at);
  /** What only one of the two plays at the moment. */
  const odd = new Map<string, number>();
  const out: Span[] = [];
  edges.forEach(({ at: to, what, n }, i) => {
    const from = edges[i - 1]?.at ?? to;
    // Times are rounded a little differently before and after a cut.
    if (odd.size && to - from > NEAR) out.push({ from, to });
    const count = (odd.get(what) ?? 0) + n;
    if (count) odd.set(what, count);
    else odd.delete(what);
  });
  return out;
}

/** Gives sounds that are the same one name, although their positions went through different sums. */
function namer(): (s: Sound) => Sound {
  const known = new Map<string, { anchor: number; edge: number; name: string }[]>();
  let count = 0;
  return (s) => {
    const cell = Math.round(s.anchor * 1000);
    for (const c of [cell, cell - 1, cell + 1]) {
      const twin = known.get(`${s.what}@${c}`)?.find((k) => near(k.anchor, s.anchor) && near(k.edge, s.edge));
      if (twin) return { ...s, what: twin.name };
    }
    const key = `${s.what}@${cell}`;
    const name = String(count++);
    known.set(key, [...known.get(key) ?? [], { anchor: s.anchor, edge: s.edge, name }]);
    return { ...s, what: name };
  };
}

/** In order, with those that are less than `gap` apart as one. */
function join(spans: Span[], gap: number): Span[] {
  const out: Span[] = [];
  for (const { from, to } of spans.sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && from < last.to + gap) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}
const overlap = (a: Span, b: Span): boolean => a.from < b.to - NEAR && b.from < a.to - NEAR;
const spanOf = (r: Region): Span => ({ from: r.start, to: regionEnd(r) });
const byTime = (regions: readonly Region[]): Region[] => regions.filter((r) => !r.muted).sort((a, b) => a.start - b.start);

/** How far `r` is from where `old`, which plays the same recording, has the same sound. Null when `old` doesn't have all of it. */
function distance(r: AudioRegion, old: AudioRegion): number | null {
  if (!near(r.loopLength, old.loopLength) || (r.loopLength && !near(r.offset, old.offset))) return null;
  let d = r.loopLength ? loopStart(r) - loopStart(old) : anchorOf(r) - anchorOf(old);
  if (r.loopLength) {
    // Every repeat sounds the same. Best is the one in its own place; the first may lack what this clip begins with.
    const there = near(d, Math.round(d / r.loopLength) * r.loopLength) && r.start > old.start - NEAR && regionEnd(r) < regionEnd(old) + NEAR;
    if (there) d = 0;
    else if (r.start - d < old.start - NEAR) d -= r.loopLength;
  }
  const start = r.start - d, end = regionEnd(r) - d;
  if (start < old.start - NEAR || end > regionEnd(old) + NEAR) return null;
  // A fade that isn't in the render, or one in it that the clip no longer has.
  const [[first, last], [oldFirst, oldLast]] = [silentAt(r), silentAt(old)];
  const begins = r.fadeIn ? near(first - d, oldFirst) && near(r.fadeIn, old.fadeIn) : !old.fadeIn || start > oldFirst + old.fadeIn - NEAR;
  const ends = r.fadeOut ? near(last - d, oldLast) && near(r.fadeOut, old.fadeOut) : !old.fadeOut || end < oldLast - old.fadeOut + NEAR;
  return begins && ends ? d : null;
}

/** Recordings that can take the original sound with them, or go on with it although something before them changed. */
function moves(was: AudioRegion[], now: AudioRegion[], changed: Span[], ring: number): (Span & { shift: number })[] {
  const out: (Span & { shift: number })[] = [];
  const kinds = new Map<string, AudioRegion[]>();
  for (const r of was) kinds.set(contentOf(r), [...kinds.get(contentOf(r)) ?? [], r]);
  let last: { to: number; d: number } | null = null;
  /** End of all clips so far. They are in order, so only that and the next one can overlap. */
  let busy = -Infinity;
  now.forEach((r, i) => {
    const before = last;
    last = null;
    const span = spanOf(r);
    const alone = busy < span.from + NEAR && (now[i + 1]?.start ?? Infinity) > span.to - NEAR;
    busy = Math.max(busy, span.to);
    if (!alone || !changed.some((c) => overlap(c, span))) return;
    const found = (kinds.get(contentOf(r)) ?? []).flatMap((old) => { const d = distance(r, old); return d === null ? [] : [{ old, d }]; });
    for (const { old, d } of found.sort((a, b) => Math.abs(a.d) - Math.abs(b.d))) {
      const there = { from: span.from - d, to: span.to - d };
      if (was.some((x) => x !== old && overlap(spanOf(x), there))) continue;
      // Up to where the render has something else, before and after.
      const quietFrom = there.from > old.start + NEAR ? there.from : was.reduce((e, x) => (regionEnd(x) < there.from + NEAR ? Math.max(e, regionEnd(x)) : e), -Infinity);
      const quietTo = there.to < regionEnd(old) - NEAR ? there.to : was.reduce((s, x) => (x.start > there.to - NEAR ? Math.min(s, x.start) : s), Infinity);
      const follows = before && near(before.d, d) && near(before.to - d, quietFrom);
      if (ring > SHORT && there.from - quietFrom < QUIET && !follows) continue;
      const next = now[i + 1]?.start ?? Infinity;
      out.push({ from: span.from, to: Math.min(next, span.to + Math.max(0, quietTo - there.to)), shift: whole(d) });
      last = { to: span.to, d };
      return;
    }
  });
  return out;
}

const isSilent = (p: Piece): boolean => p.shift === null && p.gain === 0;

/** The render fades in before a piece. Where it has another sound there, the piece begins a little later, after ours has. */
function clean(pieces: Piece[], old: readonly Span[]): Piece[] {
  const isOurs = (p?: Piece) => p?.shift === null && !isSilent(p);
  return pieces.flatMap((p, i) => {
    const { shift } = p;
    const other = (x: Piece) => x.shift !== null && x.from > 0 && old.some((s) => overlap(s, { from: x.from - x.shift! - FADE, to: x.from - x.shift! }));
    const next = pieces[i + 1];
    const to = isOurs(p) && next && other(next) ? p.to + FADE : p.to;
    if (!other(p)) return [{ ...p, to }];
    const after = isOurs(pieces[i - 1]);
    const from = p.from + (after ? FADE : 3 * FADE);
    return [{ from: p.from, to: from, shift: null }, { from, to, shift }].slice(after ? 1 : 0);
  });
}

/** Leaves out what is too short to fade in and out, unless it is silent, and joins what goes on. */
function tidy(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (isSilent(p) || (last && isSilent(last))) { out.push({ ...p }); continue; }
    if (last && last.to - last.from < 2 * FADE) last.shift = p.shift;
    if (last && (last.shift === p.shift || p.to - p.from < 2 * FADE)) last.to = p.to;
    else out.push({ ...p });
  }
  return out;
}

function plan(t: Track): Piece[] {
  const ours: Piece[] = [{ from: 0, to: Infinity, shift: null }];
  if (t.playback !== 'exact' || !t.exact) return ours;
  const original: Piece[] = [{ from: 0, to: Infinity, shift: 0 }];
  const { made } = t.exact;
  if (!made || isFrozen(t) || made.regions === t.regions) return original;
  if (clipWork(t.regions) > 4 * MOST_MADE) return ours;

  const drums = t.kind === 'drums';
  const [was, now] = [byTime(made.regions), byTime(t.regions)];
  const name = namer();
  const notesOf = (regions: Region[]) => regions.flatMap((r) => (r.type === 'midi' ? noteSounds(r, drums) : [])).sort((a, b) => a.from - b.from);
  const soundsOf = (regions: Region[]) => regions.flatMap((r) => (r.type === 'audio' ? audioSounds(r) : noteSounds(r, drums))).map(name);
  const [old, mine] = [soundsOf(was), soundsOf(now)];
  const spans = changes(old, mine);
  if (!spans.length) return original;

  const inside = t.effects.filter((e) => isOn(e) && !addedTo(t).includes(e));
  // As they are in the render, which is what goes on or moves along.
  const { effects, automation } = t.exact.was ?? { effects: inside, automation: t.automation };
  const ring = ringOf(t, [...inside, ...effects.filter(isOn)]);
  const all = [...old, ...mine];
  const starts = all.map((s) => s.from).sort((a, b) => a - b);
  /** Another instrument shouldn't take over in the middle of a note, if there is a moment close by where none is held. */
  const calm = (time: number, after: boolean): number => {
    if (t.kind === 'audio') return time;
    const near = starts.filter((s) => (after ? s >= time && s < time + SEARCH : s <= time + NEAR && s > time - SEARCH));
    return (after ? near : near.reverse()).find((x) => !all.some((s) => s.from < x - NEAR && s.to > x + NEAR)) ?? time;
  };
  // What rings on goes with the sound before it, up to the track's next one.
  const changed = join(join(spans, ring).map(({ from, to }) => (
    { from: calm(from, false), to: Math.max(calm(to + ring, true), starts.find((s) => s > to - 1e-3) ?? Infinity) }
  )), ring);

  // Automation of effects stays where it is in the song, so a clip or note sounds different anywhere else.
  const still = effects.some((e) => isOn(e) && isMoved(e, automation));
  const audio = (regions: Region[]) => regions.filter((r) => r.type === 'audio');
  const moved = still ? [] : moves(audio(was), audio(now), changed, ring);
  const pieces: Piece[] = [];
  let at = 0;
  const go = (to: number, shift: number | null) => {
    if (!(to > at)) return;
    // Ours is too short to fade in and out here. If there is nothing to hear, the old sound must still go: a clip moved by a hair would begin twice.
    const silent = shift === null && to - at < 2 * FADE && !mine.some((s) => overlap(s, { from: at, to }));
    pieces.push({ from: at, to: at = to, shift, ...(silent && { gain: 0 }) });
  };
  for (const c of changed) {
    go(c.from, 0);
    for (const m of moved) {
      if (m.to <= at || m.from >= c.to) continue;
      go(Math.min(c.to, m.from), null);
      go(Math.min(c.to, m.to), m.shift);
    }
    go(c.to, null);
  }
  go(Infinity, 0);
  if (t.kind !== 'audio' && !audio(was).length && !audio(now).length) {
    const { tempo = made.bpm } = t.exact;
    const notes = notesOf(now);
    const found = borrow(tidy(pieces), notes, notesOf(was), { drums, still, slower: made.bpm / tempo, round: whole });
    // At another tempo every note is elsewhere. With many of them missing, two instruments would take turns all through the song.
    const missing = found.filter((p) => p.shift === null && !isSilent(p)).reduce((n, p) => n + notes.filter((x) => x.from > p.from - NEAR && x.from < p.to - NEAR).length, 0);
    return tempo !== made.bpm && missing > notes.length * MOST_MISSING ? ours : found;
  }
  return tidy(clean(tidy(pieces), old)).map((p, i, all) => {
    const next = all[i + 1];
    if (p.shift === null || !next || next.shift === null) return p;
    // Two places of the render meet, and our effects don't play. What still rings of the first fades until something else comes up there.
    const end = p.to - p.shift;
    const room = old.reduce((n, s) => (s.to > end + NEAR ? Math.min(n, s.from - end) : n), Infinity);
    return room > FADE ? { ...p, tail: Math.min(ring, room) } : p;
  });
}

const plans = new WeakMap<Track, Piece[]>();
/** What the render still has of a track, from 0 to the end of time without a gap. */
export function stillOf(t: Track): Piece[] {
  let known = plans.get(t);
  if (!known) plans.set(t, known = plan(t));
  return known;
}
const CLIPS: Piece[] = [{ from: 0, to: Infinity, shift: null }];
/** What plays when: the same, but for a track that plays its clips by themselves. */
export const piecesOf = (t: Track): Piece[] => (playsClips(t) ? CLIPS : stillOf(t));

/** Whether the original app's render, or a frozen one, plays from beginning to end. */
export function isUncut(t: Track): boolean {
  if (t.playback !== 'exact' || !t.exact) return false;
  const [first, ...others] = piecesOf(t);
  return !others.length && first!.shift === 0 && first!.gain === undefined;
}
/** Whether it does, and nothing of ours is needed for it but effects added since. */
export const isWhole = (t: Track): boolean => isUncut(t) && !isGuided(t);
/** The piece that plays a recording from the render, but for a fade where it begins, if there is one. */
export const pieceOf = (t: Track, r: AudioRegion): Piece | undefined => (
  piecesOf(t).find((p) => p.shift !== null && p.from < r.start + 3 * FADE + NEAR && p.to > regionEnd(r) - NEAR)
);
const oursOf = (t: Track): Piece[] => piecesOf(t).filter((p) => p.shift === null && p.gain !== 0);
/** Whether a clip, or any of its notes, plays our own sound. */
export function isOurs(t: Track, r: Region): boolean {
  if (r.type === 'audio') return !pieceOf(t, r);
  const ours = isWhole(t) ? [] : oursOf(t);
  return ours.length > 0 && noteSounds(r, t.kind === 'drums').some((n) => ours.some((p) => n.from > p.from - NEAR && n.from < p.to - NEAR));
}
export const playsOurs = (t: Track): boolean => !isWhole(t) && t.regions.some((r) => !r.muted && isOurs(t, r));
/** When our instrument holds a note of a track with pieces. The render plays it at all other times. */
export function oursOfNote(t: Track, from: number, to: number): Span[] {
  const ours = oursOf(t);
  if (t.kind === 'drums') return ours.some((p) => from > p.from - HIT && from < p.to - NEAR) ? [{ from, to }] : [];
  return ours.flatMap((p, i) => {
    if (p.from > to - NEAR || p.to < from + NEAR) return [];
    // One that is taken over begins where it always did, so that it is in full swing, or as soon as nobody hears that, because ours still rang from before.
    const free = ours.slice(0, i).reduce((time, x) => Math.max(time, endOf(x)), from);
    return [{ from: Math.max(from, Math.min(free, p.from)), to: Math.min(to, p.to) }];
  });
}
/** Whether anything of our own sound of a track is heard, or needed to tell what a changed effect does to the render. */
export function needsOurs(t: Track): boolean {
  const ours = oursOf(t);
  return isGuided(t) || (ours.length > 0 && t.regions.some((r) => !r.muted && (r.type === 'audio'
    // It may still ring when ours takes over.
    ? ours.some((p) => r.start < p.to && regionEnd(r) + RING > p.from)
    : noteSounds(r, t.kind === 'drums').some((n) => oursOfNote(t, n.from, n.to).length))));
}
/** Whether our own sound of the clips runs along: to be heard in some places, or to tell what a changed effect does to the render. */
export const isPieced = (t: Track): boolean => t.playback === 'exact' && !!t.exact && !isWhole(t);

/** How open our own sound of the track is, as a lane. */
export function ownLevel(t: Track): AutomationPoint[] {
  const open = join(oursOf(t).map((p) => ({ from: p.from, to: endOf(p) })), 2 * FADE);
  return [...(open[0]?.from === 0 ? [] : [{ time: 0, value: 0 }]), ...open.flatMap(({ from, to }) => [
    ...(from > 0 ? [{ time: Math.max(0, from - FADE), value: 0 }] : []), { time: from, value: 1 },
    ...(Number.isFinite(to) ? [{ time: to - FADE, value: 1 }, { time: to, value: 0 }] : []),
  ])];
}

/** When nothing of a piece is heard any more. */
export const endOf = ({ to, tail = 0 }: Piece): number => to + tail;
/** How loud a piece of the render is at a moment. */
export const levelAt = ({ from, to, tail, gain = 1, fade = FADE }: Piece, time: number): number => gain * Math.max(0, Math.min(
  1, from > 0 ? (time - from) / FADE + 1 : 1, tail ? (to + tail - time) / tail : Number.isFinite(to) ? (to - time) / fade : 1,
));

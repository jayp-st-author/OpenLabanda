/**
 * Notes that the original app's render of a track doesn't have where they are now, but has somewhere else.
 *
 * A drum part or a melody plays the same few sounds again and again. When it is edited, each note is looked up in
 * what the render was made from. Where the same notes begin together there, and go on long enough, that stretch of
 * the render is played in their place. So an edited part keeps the original instrument with its effects, and only
 * what the render has nowhere at all is played by an instrument of ours.
 */
import type { Piece } from './kept.ts';

/** A note, in seconds of the song. A drum hit has no end. */
export interface Played { from: number; to: number; pitch: number; level: number }

/** Notes that begin together, or almost. */
interface Moment {
  at: number;
  notes: Played[];
  /** What was already held. */
  held: Played[];
  before: Moment | null;
  /** How loud what was let go before still is, as the sum of levels. */
  rings: number;
  /** When the next one begins. */
  next: number;
}

/** Seconds in which notes count as beginning together, and by which they may be apart to be the same. */
const TOGETHER = 0.02;
const SLACK = 0.03;
/** Most notes that count as held at a time. */
const HANDS = 32;
/** Seconds after which hardly anything still rings. */
const RING = 3;
/** A place in the render may be this many times louder or quieter than what it stands in for. */
const LOUDER = 2;
/** How unlike in level the notes of a chord may be on average, as a part of their level. */
const UNEVEN = 0.35;
/** Differences in level below this are left alone. */
const SAME = 0.02;
/** What it costs to go on somewhere else in the render. */
const JUMP = 0.1;
/** Most places to look at for each moment, the closest ones. */
const LOOK = 200;
/** Seconds of a drum that are enough to know it by. */
const HIT = 0.12;
/** Shorter silences, in seconds, are left out. */
const SHORTEST = 0.02;
/** Most seconds by which a note may end early at a slower tempo. */
const EARLY = 0.15;
/** Seconds in which a sound fades out that can't go on, because something else begins there in the render. */
const SOFT = 0.2;
/** Seconds after which a note that ended is hardly missed. */
const LET = 1;
/** Seconds in which a note is let go. */
const RELEASE = 0.05;

/** How much is left of a note some seconds after its end, about 35 dB less each second. */
const fall = (seconds: number): number => Math.exp(-4 * Math.max(0, seconds));

function moments(notes: readonly Played[], drums: boolean): Moment[] {
  const out: Moment[] = [];
  for (const n of notes.toSorted((a, b) => a.from - b.from || a.pitch - b.pitch)) {
    const last = out.at(-1);
    if (last && n.from < last.at + TOGETHER) {
      last.notes.push(n);
      continue;
    }
    if (last) last.next = n.from;
    const were = drums || !last ? [] : [...last.held, ...last.notes];
    const held = were.filter((x) => x.to > n.from + SLACK).slice(-HANDS);
    const rings = were.filter((x) => !(x.to > n.from + SLACK)).reduce((sum, x) => sum + x.level * fall(n.from - x.to), last ? last.rings * fall(n.from - last.at) : 0);
    out.push({ at: n.from, notes: [n], held, before: last ?? null, rings, next: Infinity });
  }
  for (const m of out) for (const list of [m.notes, m.held]) list.sort((a, b) => a.pitch - b.pitch);
  return out;
}

const pitches = (notes: Played[]): string => notes.map((n) => n.pitch).join();
const keyOf = (m: Moment): string => `${pitches(m.notes)}/${pitches(m.held)}`;

/** Whether what still rings when they begin is the same. */
function sameBefore(a: Moment, b: Moment): boolean {
  const [x, y] = [a.before, b.before];
  const [p, q] = [x ? a.at - x.at : Infinity, y ? b.at - y.at : Infinity];
  return (p > RING && q > RING) || (!!x && !!y && Math.abs(p - q) < SLACK && pitches(x.notes) === pitches(y.notes));
}

/** Whether something that goes on for `has` seconds will do for a note of `wants`. At a tempo `slower` times slower, it may last as long as it did before. */
const lasts = (has: number, wants: number, slower: number): boolean => has > wants - SLACK || (has > wants / slower - SLACK && has > wants - EARLY);

/** How well the render at `there` stands in for `here`, for how many seconds, and how loud it has to be. The lower the cost, the better. */
function fit(here: Moment, there: Moment, drums: boolean, slower: number): { room: number; gain: number; cost: number } | null {
  const need = here.next - here.at;
  let room = there.next - there.at;
  let [mine, theirs, early] = [0, 0, 0];
  for (const [ours, others] of [[here.notes, there.notes], [here.held, there.held]] as const) {
    for (const [i, a] of ours.entries()) {
      const b = others[i]!;
      if (ours === here.notes && Math.abs(a.from - here.at - (b.from - there.at)) > TOGETHER / 2) return null;
      mine += a.level;
      theirs += b.level;
      if (drums) continue;
      const [end, stop] = [a.to - here.at, b.to - there.at];
      if (Math.abs(end - stop) < SLACK || (end > need && stop > need)) continue;
      if (!lasts(stop, end, slower)) return null;
      // Held for longer there, it can be let go here.
      if (stop > end) room = Math.min(room, end);
      else early = Math.max(early, 1 - stop / end);
    }
  }
  if (drums && room < Math.min(need, HIT)) return null;
  if (!drums && room < need && [...here.notes, ...here.held].some((n) => !lasts(room, n.to - here.at, slower))) return null;
  // Louder than the notes themselves, what rings on there would be heard as other notes.
  if (there.rings - here.rings > theirs) return null;
  const gain = theirs > 0 ? mine / theirs : 1;
  if (!(gain <= LOUDER && gain >= 1 / LOUDER)) return null;
  const others = [...there.notes, ...there.held];
  const uneven = [...here.notes, ...here.held].reduce((sum, a, i) => sum + Math.abs(a.level - others[i]!.level * gain), 0) / mine;
  if (!(uneven < UNEVEN)) return null;
  const since = (m: Moment) => (m.before ? Math.exp((m.before.at - m.at) * 2) : 0);
  const whole = Math.min(need, RING);
  return {
    room, gain: Math.abs(gain - 1) < SAME ? 1 : Math.round(gain * 1e4) / 1e4,
    cost: Math.abs(Math.log2(gain)) / 2 + uneven + early + (sameBefore(here, there) ? 0 : 0.3 * since(there) + 0.2 * since(here)) + 0.4 * (1 - Math.min(whole, room) / whole),
  };
}

interface Place { here: Moment; there: Moment; d: number; room: number; gain: number; /** Of the best way up to here, and the place before it on that way. */ cost: number; from: Place | null }

/** The places for a row of moments that together cost least. Going on in the same place needs no fade; anything else costs a little. */
function choose(
  row: Moment[], places: Map<string, Moment[]>, before: number, after: number | null | undefined, { drums, still, slower, round }: Required<Options>,
): Place[] {
  /** The best way to each shift, in milliseconds, and the best of all. */
  let ways = new Map<number, Place | null>([[Math.round(before * 1000), null]]);
  let best: Place | null = null;
  const costOf = (p: Place | null | undefined) => p?.cost ?? 0;
  for (const here of row) {
    const list = places.get(keyOf(here)) ?? [];
    // Around where the last one was found, because what goes on there most likely goes on here.
    const middle = list.length > LOOK ? list.findIndex((m) => m.at >= here.at - (best?.d ?? before)) : 0;
    const start = Math.max(0, (middle < 0 ? list.length : middle) - LOOK / 2);
    const next: Place[] = [];
    for (const there of list.slice(start, start + LOOK)) {
      let d = round(here.at - there.at);
      const found = still && Math.abs(d) > TOGETHER ? null : fit(here, there, drums, slower);
      if (!found) continue;
      const key = Math.round(d * 1000);
      const same = [key, key - 1, key + 1].find((k) => ways.has(k));
      const from = same === undefined ? null : ways.get(same)!;
      const on = same !== undefined && costOf(from) <= costOf(best) + JUMP;
      // To the sample, or it would still be a jump.
      if (on) d = from?.d ?? before;
      next.push({ here, there, d, room: found.room, gain: found.gain, cost: found.cost + (on ? costOf(from) : costOf(best) + JUMP), from: on ? from : best });
    }
    // What isn't anywhere in the render is ours, and changes nothing about the way.
    if (!next.length) continue;
    ways = new Map(next.sort((a, b) => b.cost - a.cost).map((p) => [Math.round(p.d * 1000), p]));
    best = next.at(-1)!;
  }
  if (typeof after === 'number') {
    const there = ways.get(Math.round(after * 1000));
    if (there && there.cost <= costOf(best) + JUMP) best = there;
  }
  const out: Place[] = [];
  for (let p = best; p; p = p.from) out.unshift(p);
  return out;
}

interface Options {
  drums?: boolean;
  /** Notes only fit where they are. */
  still?: boolean;
  /** How many times slower the song is than the render. */
  slower?: number;
  /** Makes whole samples of a shift. */
  round?: (d: number) => number;
}

/**
 * Fills the pieces that would be our own sound with places in the render. `now` is what the track plays and `old`
 * what the render was made from, both in order. Where the render has notes only one by one that now begin together,
 * a piece for each of them plays at the same time.
 */
export function borrow(pieces: Piece[], now: readonly Played[], old: readonly Played[], { drums = false, still = false, slower = 1, round = (d) => d }: Options = {}): Piece[] {
  const options = { drums, still, slower, round };
  if (!pieces.some((p) => p.shift === null)) return pieces;
  const places = new Map<string, Moment[]>();
  for (const m of moments(old, drums)) {
    const key = keyOf(m);
    const list = places.get(key);
    if (list) list.push(m);
    else places.set(key, [m]);
  }
  const all = moments(now, drums);
  const out: Piece[] = [];
  /** Pieces that already have what still rang before them. */
  const whole = new Set<Piece>();
  const add = (p: Piece, goesOn = false) => {
    const last = out.at(-1);
    // Too short for a silence.
    if (!(p.to - p.from > (p.gain === 0 && last ? SHORTEST : 1e-6))) return;
    if (last && last.shift === p.shift && last.gain === p.gain && p.from - last.to < SHORTEST) last.to = Math.max(last.to, p.to);
    else {
      out.push(p = { ...p });
      if (goesOn) whole.add(p);
    }
  };
  pieces.forEach((p, i) => {
    if (p.shift !== null) return add(p, true);
    const inside = all.filter((m) => m.at >= p.from - TOGETHER && m.at < p.to - TOGETHER);
    const found = new Map(choose(inside, places, pieces[i - 1]?.shift ?? 0, pieces[i + 1]?.shift, options).map((x) => [x.here, x]));
    let at = p.from;
    // Between them there is silence, unless a note goes on that began before all this.
    const goesOn = !drums && now.some((n) => n.from < at - TOGETHER && n.to > at + SLACK);
    const silence = (to: number) => add({ from: at, to, shift: null, ...(at === p.from && goesOn ? { tail: RING } : { gain: 0 }) });
    for (const here of inside) {
      const x = found.get(here);
      const start = Math.max(p.from, here.at), next = Math.min(p.to, here.next);
      silence(start);
      if (x) add({ from: start, to: at = Math.min(next, here.at + x.room), shift: x.d, ...(x.gain !== 1 && { gain: x.gain }) }, sameBefore(here, x.there));
      else {
        const alone = here.held.length || here.notes.length < 2 ? [] : here.notes.map((n) => choose([{ ...here, at: n.from, notes: [n] }], places, 0, 0, options)[0]);
        if (alone.length && alone.every((y) => y !== undefined)) {
          const ends = alone.map((y) => Math.min(next, y.here.at + y.room));
          alone.forEach((y, n) => add({ from: start, to: ends[n]!, shift: y.d, ...(y.gain !== 1 && { gain: y.gain }) }));
          at = Math.max(...ends);
        } else add({ from: start, to: at = next, shift: null, tail: RING });
      }
    }
    silence(p.to);
  });
  // What rings on goes on ringing, unless the next piece has that already.
  out.forEach((p, i) => {
    const after = out.slice(i + 1, i + 9).find((x) => x.from > p.from);
    // The render goes on with all that our instrument still holds. Ringing out as well, it would be heard twice.
    if (p.tail && !drums && after && after.shift !== null) {
      const held = now.filter((n) => n.from < p.to - 1e-3 && n.to > Math.max(p.from, p.to - LET));
      if (held.length && held.every((n) => n.to > p.to + SLACK)) p.tail = RELEASE;
    }
    // A note that ours plays again from its middle has to begin unheard, so what rang before is over by then. Otherwise it would be struck a second time.
    const again = drums || !p.tail || p.shift !== null ? undefined : out.slice(i + 1).find((x) => x.shift === null && x.gain !== 0);
    if (again && again.from < p.to + p.tail!) {
      const first = now.reduce((t, n) => (n.from < again.from - 1e-3 && n.to > again.from + SLACK ? Math.min(t, n.from) : t), Infinity);
      p.tail = Math.max(RELEASE, Math.min(p.tail!, first - p.to));
    }
    if (p.shift === null || !after || whole.has(after)) return;
    const end = p.to - p.shift;
    const left = (old.find((n) => n.from > end - 1e-3)?.from ?? Infinity) - end;
    // One that is still held there is let go here.
    const held = !drums && old.some((n) => n.from < end - 1e-3 && n.to > end + SLACK);
    const tail = Math.min(held ? RELEASE : LET, left);
    if (tail > SLACK) p.tail = tail;
    else if (after.gain === 0) p.fade = Math.min(held ? RELEASE : SOFT, (p.to - p.from) / 2);
  });
  return out;
}

import type { Note } from '../model/types.ts';
import { fft } from '../engine/fft.ts';
import { hann, powerOfTwo, table } from './signal.ts';

/** The pads of a drum track that a recording can turn into. */
const KICK = 36, SNARE = 38, CLOSED = 42, OPEN = 46, CRASH = 49, TOMS = [41, 45, 48] as const;

/** Edges of the bands in Hz: skins, their body, then wires and metal from dull to bright. */
const EDGES = [30, 120, 300, 2000, 6000, 9000, 16000];
const [LOW, BODY, , WIRE, , AIR] = [0, 1, 2, 3, 4, 5] as const;
const BANDS = EDGES.length - 1;
/** Seconds between measurements. */
const HOP = 0.0058;
/** Hits closer together than this in seconds are one. */
const TOGETHER = 0.035;

const dB = (power: number): number => 10 * Math.log10(power + 1e-12);
const frames = (seconds: number): number => Math.round(seconds / HOP);

function mono(channels: Float32Array[]): Float32Array {
  const out = new Float32Array(channels.reduce((n, c) => Math.max(n, c.length), 0));
  for (const c of channels) for (let i = 0; i < c.length; i++) if (Number.isFinite(c[i]!)) out[i]! += c[i]! / channels.length;
  return out;
}

/** Measures the power of a sound in every band around one of its samples. */
function ears(x: Float32Array, rate: number): (middle: number) => Float64Array {
  const size = powerOfTwo(rate * 0.02);
  const { cos, sin } = table(size);
  const window = hann(size);
  const bandOf = Array.from({ length: size / 2 }, (_, k) => EDGES.findLastIndex((hz) => (k * rate) / size >= hz));
  const re = new Float64Array(size), im = new Float64Array(size);
  return (middle) => {
    for (let i = 0; i < size; i++) { re[i] = window[i]! * (x[middle - size / 2 + i] ?? 0); im[i] = 0; }
    fft(re, im, cos, sin);
    const out = new Float64Array(BANDS);
    for (let k = 1; k < size / 2; k++) if (bandOf[k]! >= 0 && bandOf[k]! < BANDS) out[bandOf[k]!]! += (re[k]! ** 2 + im[k]! ** 2) / size ** 2;
    return out;
  };
}

/** Frames where the power of some bands together jumps up, by how many dB. */
function jumps(bands: Float64Array[], least: number): { at: number; by: number }[] {
  const count = bands[0]!.length;
  const sum = Float64Array.from({ length: count }, (_, f) => bands.reduce((a, b) => a + b[f]!, 0));
  // What is 50 dB below the loudest is not a drum.
  const floor = sum.reduce((a, b) => Math.max(a, b), 0) * 1e-5 + 1e-12;
  const rise = sum.map((_, f) => dB(Math.max(sum[f]!, sum[f + 1] ?? 0) + floor) - dB(Math.min(sum[f - 2] ?? 0, sum[f - 3] ?? 0) + floor));
  const out: { at: number; by: number }[] = [];
  const reach = frames(0.03);
  for (let f = 0; f < count; f++) {
    const by = rise[f]!;
    if (by < least) continue;
    let top = true;
    for (let k = Math.max(0, f - reach); top && k <= Math.min(count - 1, f + reach); k++) top = rise[k]! < by || (rise[k] === by && k >= f);
    if (top) out.push({ at: f, by });
  }
  return out;
}

interface Hit {
  /** Frame. */
  at: number;
  /** dB that came in with the hit in every band, without what still rang. */
  fresh: number[];
  /** The same 50 ms later. */
  after: number[];
  /** The same 20 ms later, when the click of a beater is over. */
  soon: number[];
  /** dB per second that wires and metal lose. */
  fall: number;
  /** The least dB they still have within 350 ms, compared to the hit. */
  rest: number;
  low: boolean;
  bright: boolean;
}

function measure(bands: Float64Array[], at: number, next: number, low: boolean, bright: boolean, soon: Float64Array): Hit {
  const top = (b: Float64Array, from: number, to: number) => { let m = 0; for (let f = Math.max(0, from); f < Math.min(b.length, to); f++) m = Math.max(m, b[f]!); return m; };
  const mean = (b: Float64Array, from: number, to: number) => { let m = 0; for (let f = from; f < to; f++) m += b[f] ?? 0; return m / (to - from); };
  // Frames before the sound began count as silence, so a hit right at its start is new too.
  const before = bands.map((b) => mean(b, at - 5, at - 2));
  const peak = bands.map((b) => top(b, at - 1, at + 5));
  // What rang before has faded a little by then.
  const added = (power: number, i: number) => dB(Math.max(0, power - 0.7 * before[i]!));
  const later = Math.min(at + frames(0.055), Math.max(at + 6, next - 4));
  const rang = before[WIRE]! + before[AIR - 1]! + before[AIR]!;
  const shine = (f: number) => mean(bands[WIRE]!, f - 1, f + 2) + mean(bands[AIR - 1]!, f - 1, f + 2) + mean(bands[AIR]!, f - 1, f + 2);
  const start = dB(top(bands[WIRE]!, at - 1, at + 5) + top(bands[AIR - 1]!, at - 1, at + 5) + top(bands[AIR]!, at - 1, at + 5));
  const end = Math.min(at + frames(0.12), Math.max(at + 7, next - 4));
  let least = Infinity;
  for (let f = at + frames(0.06); f < Math.min(bands[0]!.length, at + frames(0.35)); f++) least = Math.min(least, shine(f));
  return {
    at, low, bright, after: bands.map((b, i) => added(mean(b, later - 1, later + 2), i)), soon: Array.from(soon, added),
    fresh: peak.map((p, i) => dB(Math.max(0, p - 1.5 * before[i]!))),
    fall: (start - dB(Math.max(0, shine(end) - 0.7 * rang))) / ((end - at) * HOP),
    rest: start - dB(least),
  };
}

/** Hz of the loudest thing below 250 Hz from 30 ms after a hit on. */
function pitchOf(x: Float32Array, rate: number, seconds: number): number {
  const step = Math.max(1, Math.floor(rate / 2000));
  const size = 1024;
  const { cos, sin } = table(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const window = hann(200);
  const from = Math.round((seconds + 0.03) * rate);
  for (let i = 0; i < 200; i++) {
    for (let k = 0; k < step; k++) re[i]! += (x[from + i * step + k] ?? 0) * window[i]!;
  }
  fft(re, im, cos, sin);
  const bin = rate / step / size;
  let best = 0, power = 0;
  for (let k = Math.ceil(30 / bin); k * bin < 250; k++) {
    const p = re[k]! ** 2 + im[k]! ** 2;
    if (p > power) { power = p; best = k; }
  }
  return best * bin;
}

/** The sample where a sound that shows up around `at` begins. */
function startOf(x: Float32Array, at: number, rate: number): number {
  const block = Math.max(1, Math.round(rate * 0.001));
  const from = at - Math.round(rate * 0.02);
  const energy = Array.from({ length: 35 }, (_, b) => {
    let sum = 0;
    // Differences, so a ringing kick doesn't hide the hat after it.
    for (let i = from + b * block; i < from + (b + 1) * block; i++) sum += ((x[i] ?? 0) - (x[i - 1] ?? 0)) ** 2;
    return sum;
  });
  const quiet = energy.slice(0, 6).reduce((a, b) => a + b, 0) / 6;
  const loud = Math.max(...energy);
  const first = energy.findIndex((e, b) => b > 0 && e > quiet * 2 + (loud - quiet) * 0.1);
  return Math.max(0, first < 0 ? at : from + first * block);
}

/**
 * What the hats with no other drum under them are like: below how many dB per second one counts as open, how fast the
 * closed ones usually fade, and how loud those still are 50 ms after the stroke. Hats differ more from one recording
 * to the next than closed from open within one, so where there are two kinds, the line goes between them.
 */
function hatsAlone(hits: Hit[]): { ringing: number; least: number; usual: number; loudest: number } {
  const hats = hits.filter((h) => h.bright && !h.low && h.fresh[BODY]! < Math.max(h.fresh[WIRE]!, h.fresh[AIR]!) - 10);
  const falls = hats.map((h) => h.fall).filter((f) => f > 40).sort((a, b) => a - b);
  let [ringing, widest] = [200, 1.5];
  for (let i = 1; i < falls.length; i++) {
    const [slow, fast] = [falls[i - 1]!, falls[i]!];
    if (slow < 200 && fast > 150 && fast / slow > widest) [ringing, widest] = [Math.sqrt(slow * fast), fast / slow];
  }
  const closed = hats.filter((h) => h.fall >= ringing);
  const speeds = closed.map((h) => h.fall).sort((a, b) => a - b);
  const open = falls.filter((f) => f < ringing);
  return { ringing, least: Math.min(155, 1.6 * (open[open.length >> 1] ?? Infinity)), usual: speeds[Math.floor(speeds.length / 4)] ?? Infinity, loudest: closed.reduce((m, h) => Math.max(m, h.after[WIRE]!), -Infinity) };
}

type Drum = 'kick' | 'snare' | 'closed' | 'open' | 'crash' | 'tom';
interface Found { at: number; drum: Drum; /** dB */ level: number; hz?: number }

/**
 * The hits in a recording of drums alone, as notes for a drum track in seconds. A hat struck together with a snare can't be
 * heard, so there it is only assumed where it would complete a steady row of hats.
 */
export function soundToDrums(channels: Float32Array[], rate: number): Note[] {
  const x = mono(channels);
  if (!x.some((v) => Math.abs(v) > 1e-4)) return [];
  const listen = ears(x, rate);
  const count = Math.ceil(x.length / rate / HOP);
  const bands = Array.from({ length: BANDS }, () => new Float64Array(count));
  for (let f = 0; f < count; f++) listen(Math.round(f * HOP * rate)).forEach((power, i) => { bands[i]![f] = power; });
  const lows = jumps([bands[LOW]!, bands[BODY]!], 5);
  const brights = jumps([bands[WIRE]!, bands[AIR - 1]!, bands[AIR]!], 4.5);
  const near = (list: { at: number }[], at: number) => list.some((j) => Math.abs(j.at - at) * HOP <= TOGETHER);
  const times = [...brights.map((j) => j.at), ...lows.filter((j) => j.by > 8 && !near(brights, j.at)).map((j) => j.at)].sort((a, b) => a - b);
  const sample = (at: number) => startOf(x, Math.round(at * HOP * rate), rate);
  const hits = times.map((at, i) => (
    measure(bands, at, times[i + 1] ?? Infinity, near(lows, at), near(brights, at), listen(sample(at) + Math.round(0.02 * rate)))));

  const loudest = (value: (h: Hit) => number) => hits.reduce((m, h) => Math.max(m, value(h)), -Infinity);
  const lowTop = loudest((h) => Math.max(h.fresh[LOW]!, h.fresh[BODY]!));
  const brightTop = loudest((h) => Math.max(h.fresh[WIRE]!, h.fresh[AIR]!));
  const { ringing, least, usual, loudest: loudestHat } = hatsAlone(hits);
  const found: Found[] = [];
  for (const h of hits) {
    const { fresh, after, soon } = h;
    const deep = Math.max(fresh[LOW]!, fresh[BODY]!);
    const shine = Math.max(fresh[WIRE]!, fresh[AIR]!);
    const skin = h.low && deep > lowTop - 24;
    const kick = skin && after[LOW]! > Math.max(after[BODY]! + 4, lowTop - 30);
    const tom = skin && !kick && after[BODY]! > Math.max(after[WIRE]! + 20, lowTop - 30);
    if (kick || tom) found.push({ at: h.at, drum: kick ? 'kick' : 'tom', level: deep, hz: pitchOf(x, rate, h.at * HOP) });
    if (!h.bright || shine < brightTop - 34) continue;
    // The click of a beater is duller, and gone at once.
    if ((kick || tom) && (soon[AIR]! < brightTop - 44 || (soon[AIR]! < soon[WIRE]! - 12 && soon[WIRE]! < fresh[WIRE]! - 12))) continue;
    // A snare has a body too, but not one that can be told from a kick's. Then its wires tell: they fade faster than a cymbal and slower than a closed hat.
    // A long closed hat under a kick is nearly like that. It fades as fast as the closed hats alone, or a little slower but no louder.
    const hat = h.fall > usual * 0.85 || (h.fall > usual * 0.6 && after[WIRE]! < loudestHat + 5);
    const wires = kick || tom ? h.fall >= least && after[WIRE]! > fresh[WIRE]! - 22 && !hat : fresh[BODY]! > shine - 10;
    const rings = h.fall < ringing;
    if (wires) found.push({ at: h.at, drum: 'snare', level: fresh[WIRE]! });
    else if (rings) found.push({ at: h.at, drum: h.rest < 18 ? 'crash' : 'open', level: fresh[AIR]! });
    else found.push({ at: h.at, drum: 'closed', level: fresh[AIR]! });
  }
  const cuts = found.flatMap((f) => (f.drum === 'open' ? cutShort(f.at, brights.find((j) => j.at > f.at + 6)?.at ?? count, bands) : []));
  return toNotes(withHiddenHats(sortToms([...found, ...cuts].sort((a, b) => a.at - b.at))), (at) => sample(at) / rate);
}

/** A closed hat that ends an open one is often no louder than what it ends, so listen for the ringing being cut off. */
function cutShort(open: number, next: number, bands: Float64Array[]): Found[] {
  const shine = (f: number) => dB((bands[WIRE]![f] ?? 0) + (bands[AIR - 1]![f] ?? 0) + (bands[AIR]![f] ?? 0));
  const reach = frames(0.045);
  for (let f = open + frames(0.06); f + reach < next - 3; f++) {
    // What the open one would have lost by itself in that time.
    const drop = shine(f) - shine(f + reach), alone = ((shine(open + 2) - shine(f)) * reach) / (f - open - 2);
    if (drop > 14 || drop > Math.max(9, 2.5 * alone)) return shine(f) > shine(open + 2) - 25 ? [{ at: f + frames(0.012), drum: 'closed', level: dB(bands[AIR]![f]!) }] : [];
  }
  return [];
}

/** A low tom sounds like a kick with a higher pitch than the others. */
function sortToms(found: Found[]): Found[] {
  const kicks = found.filter((f) => f.drum === 'kick').map((f) => f.hz!).sort((a, b) => a - b);
  const usual = kicks[Math.floor(kicks.length / 2)] ?? 0;
  return found.map((f) => (f.drum === 'kick' && f.hz! > usual * 1.3 && f.hz! > 60 ? { ...f, drum: 'tom' } : f));
}

/** Put a hat under a snare where hats go on evenly to both sides of it. */
function withHiddenHats(found: Found[]): Found[] {
  const hats = found.filter((f) => f.drum === 'closed' || f.drum === 'open');
  const at = (frame: number) => hats.find((h) => Math.abs(h.at - frame) * HOP < 0.025);
  const extra = found.filter((f) => f.drum === 'snare' && !at(f.at)).flatMap((s): Found[] => {
    for (const next of hats) {
      const step = next.at - s.at;
      if (step * HOP < 0.08) continue;
      if (step * HOP > 0.5) break;
      const before = at(s.at - step);
      const row = [before, next, at(s.at - 2 * step), at(s.at + 2 * step)].filter(Boolean).length;
      if (before && row >= 3) return [{ at: s.at, drum: 'closed', level: (before.level + next.level) / 2 }];
    }
    return [];
  });
  return [...found, ...extra];
}

function toNotes(found: Found[], secondsAt: (frame: number) => number): Note[] {
  const tops = new Map<Drum, number>();
  for (const { drum, level } of found) tops.set(drum, Math.max(tops.get(drum) ?? -Infinity, level));
  const heights = found.flatMap((f) => (f.drum === 'tom' ? [f.hz!] : []));
  const [lowest, highest] = [Math.min(...heights), Math.max(...heights)];
  const pads: Record<Exclude<Drum, 'tom'>, number> = { kick: KICK, snare: SNARE, closed: CLOSED, open: OPEN, crash: CRASH };
  // One tom alone is the one in the middle; several share out the pads by pitch.
  const tomPad = (hz: number) => (highest < lowest * 1.15 ? TOMS[1] : TOMS[Math.min(2, Math.floor((3 * Math.log(hz / lowest)) / Math.log(highest / lowest + 1e-9)))]!);
  return found.map(({ at, drum, level, hz }) => ({
    start: secondsAt(at),
    duration: 0.1,
    pitch: drum === 'tom' ? tomPad(hz!) : pads[drum],
    velocity: Math.min(1, Math.max(0.1, 0.95 * 10 ** ((level - tops.get(drum)!) / 20))),
  })).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/**
 * A quick guess whether a recording is of drums alone. Every sudden sound in the highs is looked at again 70 ms later:
 * a drum has faded by then and left no tone behind, while after an s or a plucked string a voice or a string goes on.
 * ponytail: takes at most 24 half seconds, spread over what isn't silent; long 808 kicks with hardly a hat can pass for notes, and hard muted strings for drums.
 */
export function soundsLikeDrums(channels: Float32Array[], rate: number): boolean {
  const length = channels[0]?.length ?? 0;
  const at = (i: number) => { let v = 0; for (const c of channels) v += c[i] ?? 0; return v / channels.length; };
  // Tenths of a second that sound, so that a quiet intro doesn't decide.
  const block = Math.round(rate * 0.005), tenth = 20 * block;
  const levels = Array.from({ length: Math.ceil(length / tenth) }, (_, t) => { let sum = 0; for (let i = 0; i < tenth; i += 16) sum += at(t * tenth + i) ** 2; return sum; });
  const loudest = levels.reduce((a, b) => Math.max(a, b), 0);
  if (loudest < 1e-6) return false;
  const sounding = levels.flatMap((l, t) => (l > loudest * 1e-3 ? [t] : []));
  const stretches: number[] = [];
  for (let p = 0, step = Math.max(1, sounding.length / 24); p < sounding.length; p += step) if (sounding[Math.floor(p)]! >= (stretches.at(-1) ?? -5) + 5) stretches.push(sounding[Math.floor(p)]!);

  // How loud the highs are every 5 ms, from 50 ms before each stretch to 50 ms after it.
  const highs = stretches.map((t) => Float64Array.from({ length: 120 }, (_, b) => {
    let sum = 0;
    for (let i = t * tenth + (b - 10) * block, end = i + block, a = at(i - 2), m = at(i - 1); i < end; i++) { const v = at(i); sum += (v - 2 * m + a) ** 2; a = m; m = v; }
    return sum;
  }));
  const floor = highs.reduce((top, h) => h.reduce((a, b) => Math.max(a, b), top), 0) * 5e-4;

  const size = powerOfTwo(rate * 0.02);
  const { cos, sin } = table(size);
  const window = hann(size);
  /** Power from 300 to 5000 Hz and below 140 Hz, and how much of the first is one tone with its overtones, 0..1. */
  const look = (from: number, listen: boolean): { power: number; low: number; tone: number } => {
    const re = Float64Array.from(window, (w, i) => w * at(from + i)), im = new Float64Array(size);
    fft(re, im, cos, sin);
    const spectrum = new Float64Array(size);
    let power = 1e-12, low = 0, tone = 0;
    for (let k = 1; (k * rate) / size < 140; k++) low += re[k]! ** 2 + im[k]! ** 2;
    for (let k = Math.ceil((300 * size) / rate); (k * rate) / size < 5000; k++) power += spectrum[k] = spectrum[size - k] = re[k]! ** 2 + im[k]! ** 2;
    if (listen) {
      // What repeats itself shows up again in the spectrum of the spectrum.
      fft(spectrum, im.fill(0), cos, sin);
      let dipped = false;
      for (let lag = 1; lag < rate / 90; lag++) {
        const same = spectrum[lag]! / (spectrum[0]! + 1e-12) / (1 - lag / size);
        dipped ||= same < 0.2;
        if (dipped && lag > rate / 1000) tone = Math.min(1, Math.max(tone, same));
      }
    }
    return { power, low, tone };
  };

  const lows: number[] = [];
  let score = 0;
  let [near, all] = [0, 0];
  highs.forEach((high, s) => {
    const rise = Float64Array.from(high, (_, b) => (b < 3 ? 0 : dB((high[b]! + (high[b + 1] ?? 0)) / 2 + floor) - dB((high[b - 3]! + high[b - 2]!) / 2 + floor)));
    let hit = -99;
    // From a little earlier than the stretch: the hit it was chosen for often lies just before it.
    for (let b = 6; b < 110; b++) {
      if (rise[b]! >= 8 && rise.subarray(b - 6, b).every((r) => r < rise[b]!) && rise.subarray(b + 1, b + 7).every((r) => r <= rise[b]!)) {
        hit = b;
        const from = stretches[s]! * tenth + (b - 10) * block;
        const now = look(from, false), later = look(from + 14 * block, true);
        lows.push(dB(now.low) - dB(now.power));
        score += Math.min(15, dB(now.power) - dB(later.power)) - 20 * later.tone;
      }
      all += high[b]!;
      if (b < hit + 16) near += high[b]!;
    }
  });
  // Hiss, breath and swells are highs without hits.
  if (lows.length < 4 || near < all / 2) return false;
  // Open hats ring like notes, but no voice has kicks under its highs. Measured on real songs without kicks: voices reach -5.8, drums start at -2.7.
  const kicks = lows.sort((a, b) => a - b)[Math.floor(lows.length * 0.7)]! > 9;
  return score / lows.length > (kicks ? -9 : -4.3);
}

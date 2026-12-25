/**
 * AutoMix: what each track of a song is, and the level, side, equaliser, compressor and room that balance them.
 * Works on measurements only, so nothing here knows about the song, the browser or the screen.
 */
import { fft } from '../engine/fft.ts';
import { soundsLikeDrums } from './drums.ts';
import { hann, table } from './signal.ts';

export const ROLES = {
  lead: 'Lead voice', backing: 'Backing voice', kick: 'Kick', drums: 'Drums', bass: 'Bass', chords: 'Chords', melody: 'Melody', pads: 'Pads', effects: 'Sound effects',
} as const;
export type Role = keyof typeof ROLES;
export const STYLES = { balanced: 'Balanced', voice: 'Voice in front', punchy: 'Punchy', warm: 'Warm' } as const;
export type Style = keyof typeof STYLES;

// --- Listening ------------------------------------------------------------------------------

/** Frames a spectrum is taken of, and from one to the next. */
const SIZE = 4096;
export const HOP = SIZE / 2;
/** Middles of the bands, a third of an octave apart. */
export const BANDS = Array.from({ length: 30 }, (_, i) => 25 * 2 ** (i / 3));

/** What a track sounds like before its fader. */
export interface Sound {
  /** LUFS while it sounds, -Infinity for silence. */
  loudness: number;
  /** Highest sample, and how many dB it is above the average while the track sounds. */
  peak: number;
  crest: number;
  /** Average power in each of BANDS while it sounds. */
  bands: number[];
  /** 0 for the same on both sides, 1 for nothing in common. */
  width: number;
  /** Comes and goes like drums do. */
  hits: boolean;
  /** For every HOP frames: power as loud as ears find it, and the highest sample. */
  power: Float32Array;
  peaks: Float32Array;
}

const dB = (power: number): number => 10 * Math.log10(power);
const gainOf = (db: number): number => 10 ** (db / 20);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const sum = (all: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < all.length; i++) s += all[i]!; return s; };
const lufs = (power: number): number => dB(power) - 0.691;

/** How much louder or softer ears find a frequency, as power: the two filters of ITU-R BS.1770. */
function weight(hz: number): number {
  const x = (hz / 38.135) ** 2, y = (hz / 1681.97) ** 2, A = 10 ** (4 / 40), q = A * y * 2;
  return (x * x) / ((1 - x) ** 2 + x / 0.5003 ** 2) * A * A * ((1 - A * y) ** 2 + q) / ((A - y) ** 2 + q);
}
const WEIGHTS = BANDS.map(weight);

export function measureSound(channels: Float32Array[], rate: number): Sound {
  const [left, right = left] = channels as [Float32Array, Float32Array?];
  const frames = Math.ceil(left.length / HOP);
  const { cos, sin } = table(SIZE);
  const window = hann(SIZE);
  const scale = 1 / (SIZE * window.reduce((s, w) => s + w * w, 0));
  const bins = Array.from({ length: SIZE / 2 }, (_, k) => ({ band: clamp(Math.round(3 * Math.log2((k * rate) / SIZE / 25)), -1, BANDS.length - 1), weight: weight((k * rate) / SIZE) }));
  const power = new Float32Array(frames), plain = new Float32Array(frames), peaks = new Float32Array(frames);
  const spectra = new Float32Array(frames * BANDS.length);
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  let [mid, side, peak] = [0, 0, 0];
  for (let f = 0; f < frames; f++) {
    const from = f * HOP;
    let top = 0;
    for (let i = from; i < Math.min(from + HOP, left.length); i++) {
      const a = left[i]!, b = right[i]!;
      top = Math.max(top, Math.abs(a), Math.abs(b));
      mid += (a + b) ** 2;
      side += (a - b) ** 2;
    }
    peaks[f] = top;
    peak = Math.max(peak, top);
    if (!top && !peaks[f - 1]) continue;
    // One transform for both sides: the power at k and at -k together is that of left and right.
    for (let i = 0; i < SIZE; i++) {
      re[i] = window[i]! * (left[from + i] ?? 0);
      im[i] = window[i]! * (right[from + i] ?? 0);
    }
    fft(re, im, cos, sin);
    for (let k = 1; k < SIZE / 2; k++) {
      const p = scale * (re[k]! ** 2 + im[k]! ** 2 + re[SIZE - k]! ** 2 + im[SIZE - k]! ** 2);
      const bin = bins[k]!;
      power[f]! += p * bin.weight;
      plain[f]! += p;
      if (bin.band >= 0) spectra[f * BANDS.length + bin.band]! += p;
    }
  }
  // Loudness of 0.4 seconds at a time, leaving out what is silent, and then what is far below the rest.
  const blocks: number[] = [];
  for (let f = 0; f < frames; f += 2) blocks.push(sum(power.subarray(f, f + 8)) / 8);
  const loud = blocks.filter((b) => lufs(b) > -70);
  const gate = sum(loud) / loud.length / 10;
  const kept = loud.filter((b) => b > gate);
  const loudness = kept.length ? lufs(sum(kept) / kept.length) : -Infinity;

  const bands = BANDS.map(() => 0);
  let [count, all] = [0, 0];
  for (let f = 0; f < frames; f++) {
    if (!sounds(power[f]!, loudness)) continue;
    count++;
    all += plain[f]!;
    for (let b = 0; b < bands.length; b++) bands[b]! += spectra[f * BANDS.length + b]!;
  }
  return {
    loudness, peak, crest: count ? 20 * Math.log10(peak) - dB(all / count / 2) : 0, bands: bands.map((b) => (count ? b / count : 0)),
    width: mid + side ? Math.min(1, (2 * side) / (mid + side)) : 0, hits: soundsLikeDrums(channels, rate), power, peaks,
  };
}
/** Whether a moment counts as sounding, and not as a pause. */
const sounds = (power: number, loudness: number): boolean => power > 0 && lufs(power) > loudness - 20;

// --- What each track is ---------------------------------------------------------------------

export interface MixTrack {
  id: string;
  name: string;
  kind: 'audio' | 'instrument' | 'drums';
  /** Name and kind of what plays its notes. */
  instrument: string;
  sound: Sound;
  /** The fader as it is, on average where it moves, and the highest it can go. */
  gain: number;
  most: number;
  /** Chosen by hand. */
  role?: Role;
  /** Stays as it is, and only takes its part of the room. */
  out?: boolean;
  /** Nothing can be put behind its effects. */
  fixed?: boolean;
  /** Has a reverb or an echo already. */
  wet?: boolean;
}

/** English and Spanish. The first line that fits decides. */
const WORDS: [Role, RegExp][] = [
  ['effects', /\b(fx|sfx|effects?|efectos?|risers?|impacts?|sweeps?|noise|ruidos?|foley|transition|transicion)\b/],
  ['backing', /\b(back(ing|ground|up)?|bgvs?|bvs?|coros?|choir|harmon(y|ies)|armonias?|ad ?libs?|doubles?|dobles?|doblaje|segundas?|respuestas?)\b/],
  ['kick', /\b(kicks?|bass ?drum|bombos?)\b/],
  ['bass', /\b(bass(es|line)?|bajos?|contrabajo|808s?|sub)\b/],
  ['drums', /\b(drums?|baterias?|percussion|percusion(es)?|perc|kit|snares?|cajas?|tarolas?|hats?|hi ?hats?|claps?|palmas|cymbals?|platillos?|toms?|shakers?|maracas?|congas?|bongos?|cajon|tambor(es)?|beats?|overheads?)\b/],
  ['pads', /\b(pads?|strings?|cuerdas|ambien(t|ce|te)|atmos(phere|fera)?|colchon(es)?|drone|orquesta|orchestra)\b/],
  ['melody', /\b(solos?|melod(y|ies|ia|ias)|flutes?|flautas?|trumpets?|trompetas?|sax(ophone|ofon)?|violin(es|s)?|brass|metales|horns?|clarinet|clarinete|plucks?|bells?|campanas?|arp(eggio|egio)?|harmonica|winds?|lead (guitar|synth|keys)|(guitarra|guitar|synth|saw|square) (principal|lead))\b/],
  ['chords', /\b(chords?|acordes?|guitars?|guitarras?|gtrs?|pianos?|keys|keyboards?|teclados?|rhodes|organs?|organos?|ukuleles?|acoustic|acustica|rhythm|ritmica|synths?|sintes?|sintetizador|requinto|cuatro|charango)\b/],
  ['lead', /\b(voices?|voz|voces|vocals?|vox|vocales|lead|principal|sing(er|ing)?|cantantes?|canto|rap|verses?|versos?|estrofas?|hooks?|chorus|estribillo|letra|lyrics)\b/],
];
const plainWords = (text: string): string => (
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
);
const byWords = (text: string): Role | undefined => {
  const words = plainWords(text);
  return WORDS.find(([, w]) => w.test(words))?.[0];
};

/** The part of a sound's power below a frequency. */
const below = (s: Sound, hz: number): number => sum(s.bands.filter((_, b) => BANDS[b]! < hz)) / (sum(s.bands) || 1);
const lengthOf = (s: Sound): number => s.power.reduce((n, p) => n + (sounds(p, s.loudness) ? 1 : 0), 0);
/** How much of the time that the shorter one sounds the other does too. */
function together(a: Sound, b: Sound): number {
  let both = 0;
  for (let f = 0; f < Math.min(a.power.length, b.power.length); f++) if (sounds(a.power[f]!, a.loudness) && sounds(b.power[f]!, b.loudness)) both++;
  return both / (Math.min(lengthOf(a), lengthOf(b)) || 1);
}

export function findRoles(tracks: readonly MixTrack[]): Role[] {
  /** Whether nothing but its sound says what it is. */
  const unsure = new Set<number>();
  const roles = tracks.map((t, i): Role => {
    if (t.role) return t.role;
    const word = byWords(t.name);
    if (t.kind === 'drums') return word === 'kick' || word === 'bass' || word === 'effects' ? word : 'drums';
    if (t.kind === 'instrument') return (word === 'lead' ? /pad|choir/i.test(t.instrument) ? 'pads' : 'melody' : word) ?? byInstrument(t.instrument);
    if (word) return word;
    if (below(t.sound, 160) > 0.7) return t.sound.hits || t.sound.crest > 18 ? 'kick' : 'bass';
    if (t.sound.hits) return 'drums';
    unsure.add(i);
    return 'chords';
  });
  // A voice sits in the middle, and comes and goes more than a guitar or a synth does.
  if (!roles.includes('lead')) {
    const like = (i: number) => {
      const { sound: s } = tracks[i]!;
      return s.crest - 12 * s.width - 15 * (lengthOf(s) / Math.max(...tracks.map((t) => t.sound.power.length)));
    };
    const best = [...unsure].filter((i) => tracks[i]!.sound.width < 0.3 && tracks[i]!.sound.crest > 9).sort((a, b) => like(b) - like(a))[0];
    if (best !== undefined) roles[best] = 'lead';
  }
  // Two lead voices take turns. One that sings along with a longer one stands behind it.
  const leads = roles.flatMap((r, i) => (r === 'lead' ? [i] : [])).sort((a, b) => Number(!!tracks[b]!.role) - Number(!!tracks[a]!.role) || lengthOf(tracks[b]!.sound) - lengthOf(tracks[a]!.sound) || a - b);
  leads.forEach((i, n) => {
    if (!tracks[i]!.role && leads.slice(0, n).some((k) => roles[k] === 'lead' && together(tracks[i]!.sound, tracks[k]!.sound) > 0.5)) roles[i] = 'backing';
  });
  return roles;
}
const byInstrument = (text: string): Role => {
  if (/choir|pad/i.test(text)) return 'pads';
  const role = byWords(text);
  return !role || role === 'lead' || role === 'backing' ? /lead|wind|brass/i.test(text) ? 'melody' : 'chords' : role;
};

// --- The mix --------------------------------------------------------------------------------

export interface Settings {
  /** Hz below which the equaliser cuts, and one bell, 0 dB for none. */
  lowCut: number;
  bell: { hz: number; db: number; q: number };
  /** For the smooth compressor. `lift` is what the fader has no room for, in dB. Null when it has nothing to do. */
  comp: { threshold: number; ratio: number; attack: number; release: number; lift: number } | null;
  /** Percent of the common room. */
  room: number;
}
export interface MixedTrack extends Settings {
  id: string;
  role: Role;
  /** Loudness that the track should have, in LUFS. One that is too quiet for it gets as near as it can. */
  target: number;
  volume: number;
  pan: number;
  why: string;
}
export interface Plan {
  tracks: MixedTrack[];
  /** Tracks that stay as they are, and why. */
  kept: { id: string; role: Role; why: string }[];
}

/** dB against the lead voice. */
const LEVELS: Record<Role, number> = { lead: 0, backing: -7, kick: -3, drums: -2, bass: -4, chords: -8, melody: -6, pads: -11, effects: -12 };
const behind = Object.fromEntries((Object.keys(ROLES) as Role[]).filter((r) => r !== 'lead').map((r) => [r, -2]));
const TASTE: Record<Style, Partial<Record<Role, number>>> = {
  balanced: {}, voice: behind, punchy: { kick: 2, drums: 2, bass: 1, chords: -1, pads: -2 }, warm: { bass: 1.5, chords: 1, pads: 2, drums: -1, kick: -1 },
};
const ROOMY: Record<Style, number> = { balanced: 1, voice: 0.8, punchy: 0.6, warm: 1.4 };
const ROOM: Partial<Record<Role, number>> = { lead: 9, backing: 14, chords: 9, melody: 9 };
/** Hz below which a role has nothing to say while something else plays the bass. */
const LOW_CUT: Record<Role, number> = { lead: 80, backing: 110, kick: 25, drums: 30, bass: 30, chords: 100, melody: 100, pads: 120, effects: 80 };
/** Most dB that the compressor takes off loud moments, and how fast it does. */
const SQUEEZE: Record<Role, [depth: number, attack: number, release: number]> = {
  lead: [5, 0.03, 0.25], backing: [5, 0.03, 0.25], kick: [2, 0.2, 0.12], drums: [2.5, 0.2, 0.15], bass: [4, 0.1, 0.25], chords: [2, 0.1, 0.3], melody: [3, 0.05, 0.3], pads: [0, 0.1, 0.3], effects: [0, 0.1, 0.3],
};
/** Who keeps its place when two want the same one. */
const FIRST: Role[] = ['lead', 'kick', 'drums', 'bass', 'melody', 'chords', 'backing', 'pads', 'effects'];
const SPREAD = new Set<Role>(['backing', 'chords', 'melody', 'pads']);

/** Quieter than this is the noise of an empty recording. */
const NOISE = -50;
/** Where the peaks of the mix should end up, in dBFS. */
const PEAK = -6;
/** How peaks add up: 1 if all came at once, 2 if none ever did. */
const TOGETHER = 1.3;
/** dB the compressor may add when the fader is all the way up. */
const LIFT = 12;

/** Power that the equaliser lets through at a frequency. */
function through({ lowCut, bell }: Pick<Settings, 'lowCut' | 'bell'>, hz: number): number {
  const x = (hz / lowCut) ** 2, y = (hz / bell.hz) ** 2, A = 10 ** (bell.db / 40);
  // The low cut of the effect has a resonance of 1 dB.
  const low = (x * x) / ((1 - x) ** 2 + x / 10 ** 0.1);
  return low * ((1 - y) ** 2 + (A * A * y) / bell.q ** 2) / ((1 - y) ** 2 + y / (A * A * bell.q ** 2));
}
/** dB by which it changes the loudness. */
function afterEq(s: Sound, eq: Pick<Settings, 'lowCut' | 'bell'>): number {
  const heard = s.bands.map((p, b) => p * WEIGHTS[b]!);
  return dB(sum(heard.map((p, b) => p * through(eq, BANDS[b]!))) / sum(heard));
}

/** Softness of the compressor's bend, and the level from which it works at a setting. See `easy` in src/effects/dynamics.ts. */
const KNEE = 27;
const startOf = (threshold: number): number => -2.3 - 2 * threshold;
/** A wave is only at its peak now and then, so the compressor hears it this many dB softer. Measured on made-up tracks. */
const SOFTER = 3;
/** dB it takes off in every moment. It listens to its own output, so what it takes off is worked out from what is left. */
function squeezed(peaks: Float32Array, change: number, threshold: number, ratio: number, release: number): Float32Array {
  const from = startOf(threshold) - KNEE / 2, slope = 1 - 1 / ratio;
  const back = 1 - Math.exp(-HOP / 44100 / release);
  let now = 0;
  return peaks.map((peak) => {
    const level = 20 * Math.log10(peak + 1e-9) + change - SOFTER - from;
    let cut = 0;
    if (level > 0) for (let i = 0; i < 12; i++) {
      const over = Math.max(0, level - cut);
      cut = slope * (over >= KNEE ? over - KNEE / 2 : (over * over) / (2 * KNEE));
    }
    now = cut > now ? cut : now + (cut - now) * back;
    return now;
  });
}

/** Gentle compression: the wilder the sound, the more, up to what its role bears. */
function compression(t: MixTrack, role: Role, change: number): { comp: Settings['comp']; cuts: Float32Array; change: number } {
  const { sound: s } = t;
  const [most, attack, release] = SQUEEZE[role];
  const depth = Math.min(most, (s.crest - 9) / 2);
  const none = { comp: null, cuts: new Float32Array(s.peaks.length), change: 0 };
  if (t.fixed || depth < 1) return none;
  const ratio = role === 'lead' || role === 'bass' ? 3 : 2;
  const loud = (cuts: Float32Array) => {
    const all = cuts.filter((_, f) => sounds(s.power[f]!, s.loudness)).sort();
    return all[Math.floor(all.length * 0.9)] ?? 0;
  };
  let [lo, hi] = [0, 30];
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    if (loud(squeezed(s.peaks, change, mid, ratio, release)) < depth) lo = mid; else hi = mid;
  }
  const threshold = Math.round(lo * 10) / 10;
  const cuts = squeezed(s.peaks, change, threshold, ratio, release);
  let [before, after] = [0, 0];
  s.power.forEach((p, f) => { if (sounds(p, s.loudness)) { before += p; after += p * gainOf(-cuts[f]!) ** 2; } });
  return { comp: { threshold, ratio, attack, release, lift: 0 }, cuts, change: dB(after / before) };
}

/** Where the loudness of a sound lies: the parts of all bands add up to 1. */
const shapeOf = (s: Sound): number[] => {
  const heard = s.bands.map((p, b) => p * WEIGHTS[b]!);
  const all = sum(heard) || 1;
  return heard.map((p) => p / all);
};
const shared = (a: number[], b: number[]): number[] => a.map((p, i) => Math.min(p, b[i]!));

/** The tracks that share most go to opposite sides, equally far. The one that is left over stays in the middle. */
function panning(tracks: { index: number; role: Role; shape: number[]; width: number }[]): Map<number, number> {
  const pairs = tracks.flatMap((a, i) => tracks.slice(i + 1).map((b) => ({ a, b, same: sum(shared(a.shape, b.shape)) }))).sort((x, y) => y.same - x.same);
  const pans = new Map<number, number>();
  let side = -1;
  for (const { a, b, same } of pairs) {
    if (pans.has(a.index) || pans.has(b.index)) continue;
    const far = 0.25 + 0.45 * same;
    // Turning a wide sound to one side loses what is on the other.
    for (const [t, to] of [[a, side], [b, -side]] as const) pans.set(t.index, Math.round(to * far * (1 - 0.7 * t.width) * 100) / 100);
    side = -side;
  }
  return pans;
}

export function planMix(tracks: readonly MixTrack[], style: Style): Plan {
  const roles = findRoles(tracks);
  const kept: Plan['kept'] = [];
  const mixed: { t: MixTrack; role: Role; index: number; shape: number[] }[] = [];
  tracks.forEach((t, index) => {
    const role = roles[index]!;
    const why = t.out ? 'Left out, so it stays as it was' : !(t.sound.loudness > NOISE) ? 'Hardly makes a sound, so it stays as it was' : t.gain < 0.001 ? 'Its volume is all the way down, so it stays as it was' : '';
    if (why) kept.push({ id: t.id, role, why }); else mixed.push({ t, role, index, shape: shapeOf(t.sound) });
  });
  const heard = [...mixed, ...tracks.flatMap((t, index) => (t.out && t.gain >= 0.001 && t.sound.loudness > NOISE ? [{ t, role: roles[index]!, index, shape: shapeOf(t.sound) }] : []))];
  const has = (role: Role) => heard.some((x) => x.role === role);
  const levelOf = ({ t, role }: { t: MixTrack; role: Role }): number => {
    const many = role === 'lead' ? 1 : heard.filter((x) => x.role === role).length;
    // Shakers and hi-hats alone are far quieter than a whole kit.
    const thin = role === 'drums' && below(t.sound, 250) < 0.1 ? -5 : 0;
    return LEVELS[role] + (TASTE[style][role] ?? 0) + thin - 5 * Math.log10(many);
  };
  const spread = mixed.filter((x) => SPREAD.has(x.role));
  const pans = panning(spread.map((x) => ({ ...x, width: x.t.sound.width })));

  const made = mixed.map((x) => {
    const { t, role, index, shape } = x;
    const lows = role === 'kick' || role === 'bass' || has('kick') || has('bass') || has('drums');
    const eq: Pick<Settings, 'lowCut' | 'bell'> = { lowCut: lows ? LOW_CUT[role] : Math.min(40, LOW_CUT[role]), bell: { hz: 1000, db: 0, q: 1.2 } };
    if (role === 'drums' && below(t.sound, 250) < 0.1) eq.lowCut = 120;
    // Room for the one it covers most, of those that come first.
    const rank = (y: { role: Role; index: number }) => FIRST.indexOf(y.role) * 1000 + y.index;
    const over = heard.filter((y) => rank(y) < rank(x)).map((y) => {
      const both = shared(shape, y.shape);
      return { y, both, much: sum(both) * together(t.sound, y.t.sound) };
    }).sort((a, b) => b.much - a.much)[0];
    let room: string | null = null;
    if (over && over.much > 0.15) {
      const at = over.both.indexOf(Math.max(...over.both));
      eq.bell = { hz: Math.round(BANDS[at]!), db: -Math.round((2 + 2 * Math.min(1, over.much / 0.6)) * 10) / 10, q: 1.2 };
      room = over.y.t.name;
    }
    if (t.fixed) { eq.lowCut = 20; eq.bell = { ...eq.bell, db: 0 }; }
    const change = t.fixed ? 0 : afterEq(t.sound, eq);
    const squeeze = compression(t, role, change);
    const wet = t.fixed || t.wet ? 0 : Math.round((ROOM[role] ?? 0) * ROOMY[style]);
    const roomy = dB((1 - wet / 300) ** 2 + (wet * 0.008) ** 2);
    // dB its fader needs for the target, before the whole mix is moved.
    const need = levelOf(x) - (t.sound.loudness + change + squeeze.change + roomy);
    return { ...x, eq, comp: squeeze.comp, cuts: squeeze.cuts, change, wet, need, makesRoom: t.fixed ? null : room, pan: pans.get(index) ?? 0 };
  });

  // Peaks of different tracks seldom meet, but they do add up to more than their power. The beginnings of sounds get past a compressor.
  const most = made.map((m) => 20 * Math.log10(m.t.most) + (m.t.fixed ? 0 : LIFT));
  /** dB on the fader of a track. One that can't get as loud as it should stays below that, and holds nobody back. */
  const level = (i: number, shift: number) => Math.min(made[i]!.need + shift, most[i]!);
  const peaks = made.map((m) => m.t.sound.peaks.map((peak, f) => (peak * gainOf(m.change - m.cuts[f]! / 2)) ** TOGETHER));
  // What stays as it is takes its part of the room.
  const still = heard.filter((x) => x.t.out).map((x) => x.t.sound.peaks.map((peak) => (peak * x.t.gain) ** TOGETHER));
  const topOf = (all: Float32Array[], gains: number[]): number => {
    let top = 0;
    for (let f = 0, end = Math.max(0, ...all.map((p) => p.length)); f < end; f++) {
      let together = 0;
      for (let i = 0; i < all.length; i++) together += (all[i]![f] ?? 0) * gains[i]!;
      top = Math.max(top, together);
    }
    return 20 * Math.log10(top ** (1 / TOGETHER) || 1);
  };
  const top = (shift: number) => topOf([...peaks, ...still], [...made.map((_, i) => gainOf(level(i, shift)) ** TOGETHER), ...still.map(() => 1)]);
  // Only the room for all of them together decides how loud the mix is. Beside something loud that stays as it is, they give way by 6 dB at most.
  let high = Math.max(...made.map((m, i) => most[i]! - m.need));
  let shift = Math.min(high, PEAK - topOf(peaks, made.map((m) => gainOf(m.need) ** TOGETHER)) - (still.length ? 6 : 0));
  for (let i = 0; i < 14 && high - shift > 0.01; i++) {
    const middle = (shift + high) / 2;
    if (top(middle) > PEAK) high = middle; else shift = middle;
  }

  const moves = made.map((m, i) => level(i, shift) - 20 * Math.log10(m.t.gain));
  const middle = moves.toSorted((a, b) => a - b)[Math.floor(moves.length / 2)] ?? 0;
  return {
    kept,
    tracks: made.map((m, i) => {
      const db = level(i, shift);
      const volume = Math.min(m.t.most, gainOf(db));
      const lift = db - 20 * Math.log10(volume);
      const comp = m.comp ?? (lift > 0.05 ? { threshold: 0, ratio: 1, attack: 0.02, release: 0.3, lift } : null);
      return {
        id: m.t.id, role: m.role, target: levelOf(m) + shift, volume, pan: m.pan, ...m.eq, comp: comp && { ...comp, lift: Math.max(0, lift) }, room: m.wet,
        why: reason(m.role, moves[i]! - middle, m.pan, m.makesRoom, has('lead')),
      };
    }),
  };
}

/** The change that is heard most, in one sentence. `move` is dB against what happened to the whole mix. */
function reason(role: Role, move: number, pan: number, over: string | null, voice: boolean): string {
  if (role === 'lead' && Math.abs(move) > 1.5) return move > 0 ? 'Turned up so the voice is in front' : 'Turned down, because it was far above the rest';
  if (move < -1.5) return voice ? 'Turned down so the voice stays in front' : 'Turned down so it doesn\'t cover the rest';
  if (move > 1.5) return 'Turned up, because it was hard to hear';
  if (pan) return `Moved to the ${pan < 0 ? 'left' : 'right'} so it has a place of its own`;
  if (over) return `Makes room for ${over}`;
  return 'Was already in its place, so it hardly changes';
}
